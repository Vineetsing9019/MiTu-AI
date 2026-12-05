package com.mitu.ai.rag;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.mitu.ai.store.Blobs;
import com.mitu.ai.store.DiskBlobs;
import com.mitu.ai.store.StorageException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.regex.Pattern;

/**
 * A small in-memory vector database, saved to a JSON file so documents survive a restart.
 *
 * <p>Search is <b>hybrid</b>: passages are ranked by meaning (cosine similarity of embeddings) and by
 * keywords (BM25), and the two rankings are merged with <b>Reciprocal Rank Fusion</b>. Meaning search finds
 * "time off" for "leave"; keyword search finds exact names, codes and numbers that embeddings blur. Then
 * <b>MMR</b> (maximal marginal relevance) picks passages that are relevant <i>and</i> different from each
 * other, so the AI doesn't get five copies of the same paragraph. Without embeddings it is BM25 alone.
 *
 * <p>Every document belongs to an owner (a visitor's private workspace); searches only see that owner's files.
 */
public class VectorStore {

    private static final Logger log = LoggerFactory.getLogger(VectorStore.class);
    private static final Pattern WORD = Pattern.compile("[^\\p{L}\\p{N}]+");
    private static final Set<String> STOP = Set.of("the", "a", "an", "is", "are", "was", "of", "to", "in", "on", "and",
            "or", "for", "what", "which", "who", "how", "does", "do", "it", "this", "that", "with", "as", "by", "be",
            "at", "from", "about", "me", "tell", "my", "can", "you", "please", "there");

    /** BM25 settings: how fast repeated words stop adding score (k1), and how much long passages are discounted (b). */
    static final double BM25_K1 = 1.2;
    static final double BM25_B = 0.75;
    /** Reciprocal Rank Fusion constant (60 is the value from the original paper). */
    static final int RRF_K = 60;
    /** MMR balance: 1.0 = only relevance, 0.0 = only variety. */
    static final double MMR_LAMBDA = 0.7;

    /** A chunk with its score for one search (cosine similarity when embeddings exist, else the BM25 score). */
    public record Hit(Chunk chunk, double score) {}

    record Saved(List<DocumentInfo> docs, List<Chunk> chunks) {}

    private final List<Chunk> chunks = new CopyOnWriteArrayList<>();
    private final Map<String, DocumentInfo> docs = Collections.synchronizedMap(new LinkedHashMap<>());
    private final Blobs blobs;
    private final String key;
    private final ObjectMapper json;
    /**
     * The saved index couldn't be read at start (the database was down): nothing is saved until it can be,
     * so the saved copy is never overwritten by an empty one. Each save tries to read it again first.
     */
    private volatile boolean unread;

    /** file may be null for a store that is never saved (tests). */
    public VectorStore(Path file, ObjectMapper json) {
        this(file == null ? null : new DiskBlobs(file.toAbsolutePath().getParent()),
                file == null ? null : file.getFileName().toString(), json);
    }

    /** The index is saved under {@code key} in {@code blobs} (null blobs: never saved). */
    public VectorStore(Blobs blobs, String key, ObjectMapper json) {
        this.blobs = blobs;
        this.key = key;
        this.json = json.copy().configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);
        load();
    }

    /** False while the saved index couldn't be read (changes are kept in memory only). */
    public boolean saving() {
        return blobs != null && !unread;
    }

    public synchronized void add(DocumentInfo doc, List<Chunk> newChunks) {
        docs.put(doc.id(), doc);
        chunks.addAll(newChunks);
        save();
    }

    public synchronized boolean remove(String docId) {
        boolean had = docs.remove(docId) != null;
        chunks.removeIf(c -> c.docId().equals(docId));
        save();
        return had;
    }

    /** Replaces a document's details (its summary, its flags). False when it was deleted meanwhile. */
    public synchronized boolean update(DocumentInfo doc) {
        if (!docs.containsKey(doc.id())) return false;
        docs.put(doc.id(), doc);
        save();
        return true;
    }

    /**
     * Gives a document's passages their embeddings (in the order the passages were added) and replaces its
     * details, in one step: a search sees either all the old passages or all the new ones.
     * False when the document was deleted meanwhile.
     */
    public synchronized boolean update(DocumentInfo doc, List<float[]> vectors) {
        if (!docs.containsKey(doc.id())) return false;
        int[] next = {0};
        chunks.replaceAll(c -> c.docId().equals(doc.id()) && next[0] < vectors.size()
                ? new Chunk(c.docId(), c.docName(), c.page(), c.text(), vectors.get(next[0]++))
                : c);
        docs.put(doc.id(), doc);
        save();
        return true;
    }

    /** One document's passages, in reading order. */
    public List<Chunk> chunksOf(String docId) {
        return chunks.stream().filter(c -> c.docId().equals(docId)).toList();
    }

    /** Every document (all owners). */
    public List<DocumentInfo> documents() {
        synchronized (docs) {
            return new ArrayList<>(docs.values());
        }
    }

    /** One owner's documents, oldest first. A null owner means all documents. */
    public List<DocumentInfo> documents(String owner) {
        return documents().stream().filter(d -> owner == null || owner.equals(d.owner())).toList();
    }

    public Optional<DocumentInfo> find(String id) {
        return Optional.ofNullable(docs.get(id));
    }

    /** The owner's document with exactly these bytes (same SHA-256), if they uploaded it before. */
    public Optional<DocumentInfo> findBySha(String owner, String sha256) {
        if (sha256 == null) return Optional.empty();
        return documents(owner).stream().filter(d -> sha256.equals(d.sha256())).findFirst();
    }

    /**
     * The owner's most recently uploaded document's chunks, in reading order (at most {@code max}).
     * Used when a question is about "it" ("summarise it", "score it") and matches no passage.
     */
    public List<Hit> latestDocumentChunks(int max, String owner) {
        List<DocumentInfo> all = documents(owner);
        if (all.isEmpty()) return new ArrayList<>();
        String latest = all.get(all.size() - 1).id();
        return chunks.stream().filter(c -> c.docId().equals(latest)).limit(max).map(c -> new Hit(c, 0)).toList();
    }

    public List<Hit> latestDocumentChunks(int max) {
        return latestDocumentChunks(max, null);
    }

    public boolean isEmpty() {
        return chunks.isEmpty();
    }

    public boolean isEmpty(String owner) {
        return documents(owner).isEmpty();
    }

    /** Top {@code k} chunks across all documents (no owner filter, no similarity floor). */
    public List<Hit> search(String question, float[] queryVector, int k) {
        return search(question, queryVector, k, null, 0);
    }

    /**
     * Top {@code k} chunks of one owner's documents for a question.
     *
     * @param queryVector   the question's embedding, or null for keyword search only
     * @param minSimilarity passages whose meaning is further than this from the question are dropped, unless
     *                      they are one of the very best keyword matches (an exact name or code)
     */
    public List<Hit> search(String question, float[] queryVector, int k, String owner, double minSimilarity) {
        Set<String> allowed = new HashSet<>();
        documents(owner).forEach(d -> allowed.add(d.id()));
        List<Chunk> pool = chunks.stream().filter(c -> owner == null || allowed.contains(c.docId())).toList();
        return rank(question, queryVector, k, pool, minSimilarity);
    }

    /**
     * The best passages of one document (for comparing documents): the same hybrid ranking, no relevance
     * floor, and its first passages when nothing matches, so every compared document is represented.
     */
    public List<Hit> searchIn(String question, float[] queryVector, int k, String docId) {
        List<Chunk> pool = chunks.stream().filter(c -> c.docId().equals(docId)).toList();
        List<Hit> hits = rank(question, queryVector, k, pool, 0);
        if (!hits.isEmpty()) return hits;
        return pool.stream().limit(k).map(c -> new Hit(c, 0)).toList();
    }

    private List<Hit> rank(String question, float[] queryVector, int k, List<Chunk> pool, double minSimilarity) {
        if (pool.isEmpty()) return List.of();

        List<Hit> keyword = bm25(question, pool);
        boolean vectors = queryVector != null
                && pool.stream().anyMatch(c -> c.vector() != null && c.vector().length == queryVector.length);
        if (!vectors) return keyword.stream().limit(k).toList();

        // 1. Rank by meaning.
        Map<Chunk, Double> cosine = new IdentityHashMap<>();
        List<Chunk> byMeaning = new ArrayList<>();
        for (Chunk c : pool) {
            if (c.vector() != null && c.vector().length == queryVector.length) {
                cosine.put(c, cosine(queryVector, c.vector()));
                byMeaning.add(c);
            }
        }
        byMeaning.sort(Comparator.comparingDouble((Chunk c) -> cosine.get(c)).reversed());

        // 2. Merge with the keyword ranking: Reciprocal Rank Fusion, score = sum of 1 / (60 + rank).
        Map<Chunk, Double> fused = new IdentityHashMap<>();
        for (int r = 0; r < Math.min(50, byMeaning.size()); r++) fused.merge(byMeaning.get(r), 1.0 / (RRF_K + r + 1), Double::sum);
        Map<Chunk, Integer> keywordRank = new IdentityHashMap<>();
        for (int r = 0; r < Math.min(50, keyword.size()); r++) {
            fused.merge(keyword.get(r).chunk(), 1.0 / (RRF_K + r + 1), Double::sum);
            keywordRank.put(keyword.get(r).chunk(), r);
        }

        // 3. Keep only passages that are really about the question: close in meaning, or one of the best
        //    keyword matches that is nearly as close, or the only passage containing a rare question word
        //    (a code like "E4012" or a name): exactly what embeddings blur and keywords catch.
        Set<Chunk> rare = rareWordMatches(question, pool);
        List<Chunk> candidates = fused.keySet().stream()
                .filter(c -> {
                    double cos = cosine.getOrDefault(c, 0.0);
                    boolean topKeyword = keywordRank.getOrDefault(c, 99) < 3;
                    return rare.contains(c)
                            || (cos > 0 && (cos >= minSimilarity || (topKeyword && cos >= minSimilarity - 0.1)));
                })
                .sorted(Comparator.comparingDouble((Chunk c) -> fused.get(c)).reversed())
                .limit(Math.max(k * 3L, 10))
                .toList();

        // 4. MMR: relevant and varied.
        return mmr(candidates, fused, k).stream().map(c -> new Hit(c, cosine.getOrDefault(c, 0.0))).toList();
    }

    /**
     * Passages that are the only one to contain a distinctive question word: at least 4 characters with a
     * digit in it (codes, IDs, years like "E4012", "INV-2291") or at least 6 letters (names, terms).
     */
    static Set<Chunk> rareWordMatches(String question, List<Chunk> pool) {
        Set<Chunk> out = java.util.Collections.newSetFromMap(new IdentityHashMap<>());
        if (pool.size() < 2) return out;
        for (String t : new HashSet<>(words(question))) {
            boolean distinctive = !STOP.contains(t) && (t.length() >= 6 || (t.length() >= 4 && t.matches(".*\\d.*")));
            if (!distinctive) continue;
            Chunk only = null;
            int count = 0;
            for (Chunk c : pool) {
                if (words(c.text()).contains(t)) {
                    only = c;
                    if (++count > 1) break;
                }
            }
            if (count == 1) out.add(only);
        }
        return out;
    }

    /** Maximal marginal relevance: each pick balances its relevance against how much it repeats earlier picks. */
    static List<Chunk> mmr(List<Chunk> candidates, Map<Chunk, Double> relevance, int k) {
        if (candidates.isEmpty()) return List.of();
        double top = candidates.stream().mapToDouble(relevance::get).max().orElse(1);
        List<Chunk> left = new ArrayList<>(candidates);
        List<Chunk> picked = new ArrayList<>();
        while (picked.size() < k && !left.isEmpty()) {
            Chunk best = left.get(0);
            double bestScore = Double.NEGATIVE_INFINITY;
            for (Chunk c : left) {
                double rel = relevance.get(c) / top;
                double repeat = 0;
                for (Chunk p : picked) {
                    if (c.vector() != null && p.vector() != null) repeat = Math.max(repeat, cosine(c.vector(), p.vector()));
                }
                double score = MMR_LAMBDA * rel - (1 - MMR_LAMBDA) * repeat;
                if (score > bestScore) {
                    bestScore = score;
                    best = c;
                }
            }
            picked.add(best);
            left.remove(best);
        }
        return picked;
    }

    /** BM25 keyword ranking (best first, only passages that contain at least one question word). */
    static List<Hit> bm25(String question, List<Chunk> pool) {
        List<String> terms = words(question).stream().filter(w -> !STOP.contains(w)).distinct().toList();
        if (terms.isEmpty() || pool.isEmpty()) return List.of();
        Map<String, Integer> df = new HashMap<>();
        List<Map<String, Integer>> tfs = new ArrayList<>();
        List<Integer> lengths = new ArrayList<>();
        long totalLength = 0;
        for (Chunk c : pool) {
            Map<String, Integer> tf = new HashMap<>();
            List<String> w = words(c.text());
            totalLength += w.size();
            lengths.add(w.size());
            w.forEach(t -> tf.merge(t, 1, Integer::sum));
            tfs.add(tf);
            tf.keySet().forEach(t -> df.merge(t, 1, Integer::sum));
        }
        int n = pool.size();
        double avgLength = Math.max(1, (double) totalLength / n);
        List<Hit> hits = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            Map<String, Integer> tf = tfs.get(i);
            int length = lengths.get(i);
            double score = 0;
            for (String t : terms) {
                int f = tf.getOrDefault(t, 0);
                if (f == 0) continue;
                int d = df.get(t);
                double idf = Math.log(1 + (n - d + 0.5) / (d + 0.5));
                score += idf * f * (BM25_K1 + 1) / (f + BM25_K1 * (1 - BM25_B + BM25_B * length / avgLength));
            }
            if (score > 0) hits.add(new Hit(pool.get(i), score));
        }
        hits.sort(Comparator.comparingDouble(Hit::score).reversed());
        return hits;
    }

    static List<String> words(String text) {
        return Arrays.stream(WORD.split(text.toLowerCase(Locale.ROOT))).filter(s -> s.length() > 1).toList();
    }

    static double cosine(float[] a, float[] b) {
        double dot = 0;
        double na = 0;
        double nb = 0;
        for (int i = 0; i < a.length; i++) {
            dot += a[i] * b[i];
            na += a[i] * a[i];
            nb += b[i] * b[i];
        }
        return na == 0 || nb == 0 ? 0 : dot / (Math.sqrt(na) * Math.sqrt(nb));
    }

    private void load() {
        if (blobs == null) return;
        if (!read()) log.error("Could not read the saved documents; changes stay in memory until the store can be read");
        else log.info("Loaded {} documents ({} chunks) from {}", docs.size(), chunks.size(), blobs.kind());
    }

    /**
     * Reads the saved index and adds the documents that aren't here yet. False when the store can't be
     * reached; an unreadable (corrupt) index counts as read, and is replaced at the next save.
     */
    private synchronized boolean read() {
        byte[] bytes;
        try {
            bytes = blobs.get(key).orElse(null);
        } catch (StorageException e) {
            unread = true;
            log.warn("Could not reach the saved documents: {}", e.getMessage());
            return false;
        }
        unread = false;
        if (bytes == null) return true;
        try {
            Saved s = json.readValue(bytes, new TypeReference<Saved>() {});
            Set<String> added = new HashSet<>();
            for (DocumentInfo d : s.docs()) {
                if (d != null && docs.putIfAbsent(d.id(), d) == null) added.add(d.id());
            }
            s.chunks().stream().filter(c -> added.contains(c.docId())).forEach(chunks::add);
        } catch (IOException e) {
            log.warn("Could not read {}; starting empty", key, e);
        }
        return true;
    }

    private void save() {
        if (blobs == null) return;
        if (unread && !read()) return; // never overwrite the saved copy with less than it has
        try {
            blobs.put(key, json.writeValueAsBytes(new Saved(documents(), new ArrayList<>(chunks))));
        } catch (IOException | StorageException e) {
            log.warn("Could not save the documents: {}", e.getMessage());
        }
    }
}
