package com.mitu.ai.ai;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.micrometer.core.instrument.Metrics;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ThreadLocalRandom;
import java.util.function.Consumer;
import java.util.function.LongSupplier;

/**
 * Talks to Google's Gemini REST API: text answers (optionally grounded with Google Search, optionally
 * streamed word by word), embeddings (for document search), photo descriptions, OCR and image editing.
 * Every call needs an API key; without one MiTu falls back to its offline modes.
 *
 * <p>Resilience, in three layers:
 * <ol>
 *   <li><b>Retry with exponential backoff and jitter</b> when the service hiccups (5xx, network).</li>
 *   <li><b>Model fallback chain</b>: a retired (404), rate-limited (429) or busy (503) model hands over to the next.</li>
 *   <li><b>Circuit breaker</b>: after several failures in a row, calls fail fast for 30 s instead of making every
 *       user wait for timeouts. MiTu answers offline meanwhile, then tries the AI again.</li>
 * </ol>
 */
@Component
public class GeminiClient {

    private static final Logger log = LoggerFactory.getLogger(GeminiClient.class);
    static final String BASE = "https://generativelanguage.googleapis.com/v1beta/models/";

    static final int MAX_RETRIES = 2;
    static final int BREAKER_THRESHOLD = 5;
    static final long BREAKER_OPEN_MS = 30_000;
    /** Gemini accepts up to 100 texts in one batch embedding call. */
    static final int EMBED_BATCH = 100;
    private static final int QUERY_CACHE_SIZE = 500;

    /** One turn of a conversation: role is "user" or "model". */
    public record Turn(String role, String text) {}

    /** A generated picture. */
    public record Image(String mimeType, byte[] bytes) {}

    /** A web page an answer was based on. */
    public record WebSource(String title, String url) {}

    /** The model's answer, plus the web pages Google Search used for it (if any). */
    public record Answer(String text, List<WebSource> web) {}

    private final GeminiProperties props;
    private final ObjectMapper json;
    private final RestClient http;
    /** For streamed chat answers: Google must start answering within 25 s, or the next model gets a turn. */
    private final RestClient streamHttp;
    private final String base;

    // circuit breaker state
    private int failuresInARow = 0;
    private long openUntil = 0;
    LongSupplier clock = System::currentTimeMillis;

    /** Question embeddings, least recently used dropped first: the same question costs no AI call twice. */
    private final Map<String, float[]> queryCache = Collections.synchronizedMap(new LinkedHashMap<>(64, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, float[]> eldest) {
            return size() > QUERY_CACHE_SIZE;
        }
    });

    public GeminiClient(GeminiProperties props, ObjectMapper json) {
        this(props, json, BASE);
    }

    /** baseUrl: Gemini's address (a fake server in tests). */
    @org.springframework.beans.factory.annotation.Autowired
    public GeminiClient(GeminiProperties props, ObjectMapper json,
                        @org.springframework.beans.factory.annotation.Value("${mitu.gemini.base-url:" + BASE + "}") String baseUrl) {
        this.base = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
        this.props = props;
        this.json = json;
        // One shared HTTP/2 client: questions reuse an open connection instead of a new TLS handshake each time.
        this.http = RestClient.builder().requestFactory(Http.factory(java.time.Duration.ofSeconds(120))).build();
        this.streamHttp = RestClient.builder().requestFactory(Http.factory(java.time.Duration.ofSeconds(25))).build();
    }

    public boolean isConfigured() {
        return props.hasKey();
    }

    /** Asks the chat model, with a system instruction and the conversation so far. */
    public String generate(String system, List<Turn> turns) {
        return generate(system, turns, false).text();
    }

    public Answer generate(String system, List<Turn> turns, boolean googleSearch) {
        return generate(system, turns, googleSearch, null);
    }

    /**
     * Asks the chat model. With {@code googleSearch}, the model may search Google itself when the question
     * needs fresh facts, and the pages it used come back. With {@code onToken}, the answer is streamed
     * (Server-Sent Events from Gemini) and each new piece of text is handed over as it arrives.
     */
    public Answer generate(String system, List<Turn> turns, boolean googleSearch, Consumer<String> onToken) {
        ObjectNode body = json.createObjectNode();
        body.putObject("systemInstruction").putArray("parts").addObject().put("text", system);
        ArrayNode contents = body.putArray("contents");
        for (Turn t : turns) {
            ObjectNode c = contents.addObject();
            c.put("role", t.role());
            c.putArray("parts").addObject().put("text", t.text());
        }
        if (googleSearch) body.putArray("tools").addObject().putObject("google_search");
        body.putObject("generationConfig").put("temperature", 0.3);
        if (onToken != null) return streamWithFallback(props.chatModel(), body, onToken);
        JsonNode candidate = postWithFallback(props.chatModel(), ":generateContent", body).path("candidates").path(0);
        String text = partsText(candidate);
        if (text.isEmpty()) throw new AiException("The AI gave an empty answer. Please try again.");
        return new Answer(text.trim(), webSources(candidate.path("groundingMetadata")));
    }

    /** Asks for a JSON answer (Gemini's JSON mode) and returns it parsed. */
    public JsonNode generateJson(String instruction) {
        ObjectNode body = json.createObjectNode();
        body.putArray("contents").addObject().putArray("parts").addObject().put("text", instruction);
        body.putObject("generationConfig").put("temperature", 0.2).put("responseMimeType", "application/json");
        String text = partsText(postWithFallback(props.chatModel(), ":generateContent", body).path("candidates").path(0));
        try {
            return json.readTree(text.replaceAll("^```(?:json)?|```$", "").trim());
        } catch (Exception e) {
            throw new AiException("The AI did not return valid JSON.");
        }
    }

    private static String partsText(JsonNode candidate) {
        StringBuilder out = new StringBuilder();
        for (JsonNode part : candidate.path("content").path("parts")) {
            if (!part.path("thought").asBoolean(false)) out.append(part.path("text").asText(""));
        }
        return out.toString();
    }

    /** The distinct web pages listed in a Google Search grounding block. */
    static List<WebSource> webSources(JsonNode grounding) {
        Map<String, WebSource> byTitle = new LinkedHashMap<>();
        for (JsonNode chunk : grounding.path("groundingChunks")) {
            JsonNode web = chunk.path("web");
            String url = web.path("uri").asText("");
            if (url.isBlank()) continue;
            String title = web.path("title").asText(url);
            byTitle.putIfAbsent(title, new WebSource(title, url));
        }
        return new ArrayList<>(byTitle.values()).subList(0, Math.min(5, byTitle.size()));
    }

    /** Embeds a question (cached). Questions and documents are embedded with matching task types. */
    public float[] embedQuery(String text) {
        String key = text.trim().toLowerCase();
        float[] cached = queryCache.get(key);
        if (cached != null) {
            Metrics.counter("mitu.embed.cache", "result", "hit").increment();
            return cached;
        }
        Metrics.counter("mitu.embed.cache", "result", "miss").increment();
        float[] v = embed(text, "RETRIEVAL_QUERY");
        queryCache.put(key, v);
        return v;
    }

    /** Turns text into a vector of numbers that captures its meaning. */
    public float[] embed(String text) {
        return embed(text, null);
    }

    private float[] embed(String text, String taskType) {
        ObjectNode body = json.createObjectNode();
        body.putObject("content").putArray("parts").addObject().put("text", text);
        if (taskType != null) body.put("taskType", taskType);
        body.put("outputDimensionality", 768);
        float[] v = vector(post(model(props.embedModel()) + ":embedContent", body).path("embedding").path("values"));
        if (v.length == 0) throw new AiException("No embedding returned.");
        return v;
    }

    /**
     * Embeds many document passages with as few calls as possible: up to 100 per batch request.
     * A 300-chunk book takes 3 calls instead of 300.
     */
    public List<float[]> embedDocuments(List<String> texts) {
        List<float[]> out = new ArrayList<>();
        String model = model(props.embedModel());
        for (int from = 0; from < texts.size(); from += EMBED_BATCH) {
            ObjectNode body = json.createObjectNode();
            ArrayNode requests = body.putArray("requests");
            for (String t : texts.subList(from, Math.min(texts.size(), from + EMBED_BATCH))) {
                ObjectNode r = requests.addObject();
                r.put("model", "models/" + model);
                r.putObject("content").putArray("parts").addObject().put("text", t);
                r.put("taskType", "RETRIEVAL_DOCUMENT");
                r.put("outputDimensionality", 768);
            }
            JsonNode embeddings = post(model + ":batchEmbedContents", body).path("embeddings");
            if (embeddings.size() != requests.size()) throw new AiException("The AI returned the wrong number of embeddings.");
            for (JsonNode e : embeddings) out.add(vector(e.path("values")));
        }
        return out;
    }

    private static float[] vector(JsonNode values) {
        float[] v = new float[values.size()];
        for (int i = 0; i < v.length; i++) v[i] = (float) values.get(i).asDouble();
        return v;
    }

    private static String model(String models) {
        return primary(models);
    }

    /** Looks at a picture and answers an instruction about it in text (works on the free plan). Used for OCR too. */
    public String describeImage(byte[] photo, String mimeType, String instruction) {
        ObjectNode body = json.createObjectNode();
        ArrayNode parts = body.putArray("contents").addObject().putArray("parts");
        ObjectNode inline = parts.addObject().putObject("inlineData");
        inline.put("mimeType", mimeType);
        inline.put("data", Base64.getEncoder().encodeToString(photo));
        parts.addObject().put("text", instruction);
        String text = partsText(postWithFallback(props.chatModel(), ":generateContent", body).path("candidates").path(0));
        if (text.isEmpty()) throw new AiException("The AI could not read the picture.");
        return text.trim();
    }

    /** Sends a photo with an instruction and returns the redrawn picture (needs a paid plan). */
    public Image editImage(byte[] photo, String mimeType, String instruction) {
        ObjectNode body = json.createObjectNode();
        ArrayNode parts = body.putArray("contents").addObject().putArray("parts");
        ObjectNode inline = parts.addObject().putObject("inlineData");
        inline.put("mimeType", mimeType);
        inline.put("data", Base64.getEncoder().encodeToString(photo));
        parts.addObject().put("text", instruction);
        ArrayNode modalities = body.putObject("generationConfig").putArray("responseModalities");
        modalities.add("TEXT");
        modalities.add("IMAGE");
        JsonNode res;
        try {
            res = postWithFallback(props.imageModel(), ":generateContent", body);
        } catch (AiException e) {
            if (e.status == 429) throw new AiException("AI image editing needs billing turned on for your Gemini key (it is not in the free plan).", 429);
            throw e;
        }
        for (JsonNode part : res.path("candidates").path(0).path("content").path("parts")) {
            JsonNode data = part.has("inlineData") ? part.get("inlineData") : part.path("inline_data");
            if (data.has("data")) {
                String mime = data.has("mimeType") ? data.get("mimeType").asText() : data.path("mime_type").asText("image/png");
                return new Image(mime, Base64.getDecoder().decode(data.get("data").asText()));
            }
        }
        throw new AiException("The image model did not return a picture.");
    }

    /** True when a status means "try the next model". */
    private static boolean fallThrough(int status) {
        return status == 404 || status == 429 || status == 503;
    }

    /**
     * Tries each model in a comma-separated list ("primary,backup") until one answers.
     * Google retires and rate-limits models often, so a busy (503), limited (429) or
     * retired (404) model falls through to the next one instead of failing the user.
     */
    JsonNode postWithFallback(String models, String method, ObjectNode body) {
        AiException last = null;
        String lane = lane(body);
        for (String model : usable(models, lane)) {
            try {
                return withThinkingRetry(model, body, b -> post(model + method, b));
            } catch (AiException e) {
                last = e;
                coolDown(model + lane, e);
                if (!fallThrough(e.status)) throw e;
            }
        }
        throw last != null ? last : new AiException("No AI model is configured.");
    }

    private Answer streamWithFallback(String models, ObjectNode body, Consumer<String> onToken) {
        AiException last = null;
        String lane = lane(body);
        for (String model : usable(models, lane)) {
            boolean[] started = {false};
            try {
                Answer a = withThinkingRetry(model, body, b -> stream(model, b, t -> {
                    if (!started[0]) Trace.mark("streaming from " + model);
                    started[0] = true;
                    onToken.accept(t);
                }));
                return a;
            } catch (AiException e) {
                last = e;
                coolDown(model + lane, e);
                Trace.mark(model + " failed (" + e.status + ")");
                if (started[0] || !fallThrough(e.status)) throw e; // half an answer was shown: don't restart on another model
            }
        }
        throw last != null ? last : new AiException("No AI model is configured.");
    }

    // ---- speed: little thinking, and no waiting on models that just failed ----

    /**
     * Newer Gemini models "think" before they write, which can hold back the first word for many seconds.
     * A chat answer needs little of that, so each request asks for the least thinking the model allows:
     * thinkingLevel "minimal" on Gemini 3 and later, thinkingBudget 0 on 2.5 Flash. A model that refuses the
     * setting is asked again without it, and remembered.
     */
    static ObjectNode withThinking(ObjectNode body, String model) {
        ObjectNode copy = body.deepCopy();
        ObjectNode config = copy.has("generationConfig") ? (ObjectNode) copy.get("generationConfig") : copy.putObject("generationConfig");
        if (config.has("thinkingConfig") || config.has("responseModalities")) return copy; // pictures: leave as asked
        String m = model.toLowerCase(java.util.Locale.ROOT);
        if (m.contains("2.5-flash")) config.putObject("thinkingConfig").put("thinkingBudget", 0);
        else if (m.contains("2.5") || m.contains("2.0") || m.contains("1.5") || m.contains("embedding")) return copy;
        else config.putObject("thinkingConfig").put("thinkingLevel", "minimal");
        return copy;
    }

    /** Models that answered 400 to a thinking setting: they get none from then on. */
    private final java.util.Set<String> noThinking = java.util.concurrent.ConcurrentHashMap.newKeySet();

    private <T> T withThinkingRetry(String model, ObjectNode body, java.util.function.Function<ObjectNode, T> send) {
        if (noThinking.contains(model)) return send.apply(body);
        try {
            return send.apply(withThinking(body, model));
        } catch (AiException e) {
            if (e.status != 400 || !e.detail.toLowerCase(java.util.Locale.ROOT).contains("thinking")) throw e;
            log.info("{} refused the thinking setting; asking without it from now on", model);
            noThinking.add(model);
            return send.apply(body);
        }
    }

    /**
     * A model that is rate-limited (429), busy (503) or gone (404) is skipped for a while. Each model has
     * separate "lanes": plain answers, answers with Google Search, and pictures. On a free key Google Search
     * is often refused with 429 while plain answers still work, so a refused search must not block the model.
     */
    private final Map<String, Long> coolingUntil = new java.util.concurrent.ConcurrentHashMap<>();

    /** Which quota a request uses: "+search" with Google Search, "+image" for pictures, "" for plain answers. */
    static String lane(ObjectNode body) {
        if (body.has("tools")) return "+search";
        if (body.path("generationConfig").has("responseModalities")) return "+image";
        return "";
    }

    private void coolDown(String key, AiException e) {
        long ms = switch (e.status) {
            case 429 -> limitWaitMs(e.detail);
            case 503 -> 20_000;
            case 404 -> 3_600_000;
            default -> 0;
        };
        if (ms > 0) {
            coolingUntil.put(key, clock.getAsLong() + ms);
            log.info("{} skipped for {} s ({})", key, ms / 1000, e.status);
        }
    }

    private static final java.util.regex.Pattern RETRY_DELAY = java.util.regex.Pattern.compile("\"retryDelay\"\\s*:\\s*\"(\\d+)(?:\\.\\d+)?s\"");

    /**
     * How long a rate-limited model is skipped: an hour when its daily quota is used up ("PerDay" in the
     * quota name), else the wait Google itself asks for ("retryDelay": "37s"), else a minute.
     */
    static long limitWaitMs(String detail) {
        if (detail.contains("PerDay")) return 3_600_000;
        java.util.regex.Matcher m = RETRY_DELAY.matcher(detail);
        if (m.find()) return Math.min(3_600_000, Math.max(5_000, (Long.parseLong(m.group(1)) + 1) * 1000));
        return 60_000;
    }

    List<String> usable(String models) {
        return usable(models, "");
    }

    /** The models to try in a lane, in order, without the ones cooling down. */
    List<String> usable(String models, String lane) {
        List<String> all = new java.util.ArrayList<>();
        for (String m : models.split(",")) if (!m.isBlank()) all.add(m.trim());
        long now = clock.getAsLong();
        List<String> ready = all.stream().filter(m -> coolingUntil.getOrDefault(m + lane, 0L) <= now).toList();
        if (ready.size() < all.size()) Trace.mark("skipped cooling models " + all.stream().filter(m -> !ready.contains(m)).toList() + lane);
        // Every model just said "limit reached": answer at once instead of waiting on Google (it held one
        // request for 100 s). They are tried again when their cooldown ends.
        if (ready.isEmpty() && !all.isEmpty()) throw new AiException("MiTu's free AI limit is reached for a moment. Please ask again in about a minute.", 429);
        return ready;
    }

    /** One streamed answer: reads Gemini's "data: {...}" lines and passes each new text piece on. */
    private Answer stream(String model, ObjectNode body, Consumer<String> onToken) {
        return call(() -> {
            String payload = json.writeValueAsString(body);
            return streamHttp.post()
                    .uri(URI.create(base + model + ":streamGenerateContent?alt=sse"))
                    .header("x-goog-api-key", props.apiKey())
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(payload)
                    .exchange((req, res) -> {
                        int status = res.getStatusCode().value();
                        if (status >= 400) {
                            String err = new String(res.getBody().readAllBytes(), StandardCharsets.UTF_8);
                            throw failure(model + ":stream", status, err);
                        }
                        StringBuilder text = new StringBuilder();
                        List<WebSource> web = List.of();
                        BufferedReader reader = new BufferedReader(new InputStreamReader(res.getBody(), StandardCharsets.UTF_8));
                        String line;
                        while ((line = reader.readLine()) != null) {
                            if (!line.startsWith("data:")) continue;
                            JsonNode candidate = json.readTree(line.substring(5).trim()).path("candidates").path(0);
                            String piece = partsText(candidate);
                            if (!piece.isEmpty()) {
                                text.append(piece);
                                onToken.accept(piece);
                            }
                            List<WebSource> found = webSources(candidate.path("groundingMetadata"));
                            if (!found.isEmpty()) web = found;
                        }
                        if (text.isEmpty()) throw new AiException("The AI gave an empty answer. Please try again.");
                        return new Answer(text.toString().trim(), web);
                    });
        }, model + ":stream", false);
    }

    /** The first model of a comma-separated list, for display. */
    public static String primary(String models) {
        return models == null ? "" : models.split(",")[0].trim();
    }

    private JsonNode post(String path, ObjectNode body) {
        return call(() -> {
            String raw = http.post()
                    // Full URL: a bare "model:method" would be read as a URL scheme.
                    .uri(URI.create(base + path))
                    .header("x-goog-api-key", props.apiKey())
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(json.writeValueAsString(body))
                    .retrieve()
                    .body(String.class);
            return json.readTree(raw);
        }, path, true);
    }

    @FunctionalInterface
    private interface Call<T> {
        T run() throws Exception;
    }

    /** Runs one AI request through the circuit breaker, with retries for temporary failures. */
    private <T> T call(Call<T> request, String what, boolean retry) {
        if (!isConfigured()) throw new AiException("No Gemini API key is set.");
        checkBreaker();
        for (int attempt = 0; ; attempt++) {
            try {
                T result = request.run();
                recordSuccess();
                return result;
            } catch (RestClientResponseException e) {
                AiException ai = failure(what, e.getStatusCode().value(), e.getResponseBodyAsString());
                if (!retryable(ai.status) || !retry || attempt >= MAX_RETRIES) {
                    recordFailure(ai.status);
                    throw ai;
                }
            } catch (AiException e) {
                if (!retryable(e.status) || !retry || attempt >= MAX_RETRIES) {
                    recordFailure(e.status);
                    throw e;
                }
            } catch (Exception e) {
                log.warn("Gemini {} failed: {}", what, e.toString());
                if (!retry || attempt >= MAX_RETRIES) {
                    recordFailure(0);
                    throw new AiException("Could not reach the AI service.");
                }
            }
            sleep(backoffMs(attempt));
        }
    }

    /** 300 ms, 600 ms, 1200 ms… plus up to 200 ms of random jitter, so many clients don't retry in lockstep. */
    static long backoffMs(int attempt) {
        return (300L << attempt) + ThreadLocalRandom.current().nextLong(200);
    }

    /** Server-side or network trouble is worth a retry; 4xx answers (bad request, quota) are not. */
    static boolean retryable(int status) {
        return status == 0 || status == 500 || status == 502 || status == 504;
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private AiException failure(String what, int status, String body) {
        log.warn("Gemini {} failed: {} {}", what, status, body == null ? "" : body.substring(0, Math.min(300, body.length())));
        String why = switch (status) {
            case 400 -> "The AI could not read that request.";
            case 401, 403 -> "The Gemini API key was refused. Check GEMINI_API_KEY.";
            case 404 -> "This AI model is not available for your key.";
            case 429 -> "Free AI limit reached. Wait a minute and try again.";
            default -> "The AI service is busy. Please try again.";
        };
        // The whole error (up to 4000 characters): Google names the quota and the wait near the end.
        return new AiException(why, status, body == null ? "" : body.substring(0, Math.min(4000, body.length())));
    }

    // ---- circuit breaker ----

    synchronized void checkBreaker() {
        if (clock.getAsLong() < openUntil) {
            throw new AiException("The AI service is having trouble, so MiTu is answering offline for a few seconds.", 503);
        }
    }

    synchronized void recordSuccess() {
        failuresInARow = 0;
    }

    /** Only outages count (network, 5xx). A 4xx means the service is up and said no. */
    synchronized void recordFailure(int status) {
        if (status != 0 && status < 500) return;
        if (++failuresInARow >= BREAKER_THRESHOLD) {
            openUntil = clock.getAsLong() + BREAKER_OPEN_MS;
            failuresInARow = 0;
            Metrics.counter("mitu.ai.breaker.opened").increment();
            log.warn("AI circuit breaker opened for {} s", BREAKER_OPEN_MS / 1000);
        }
    }

    /** True while the breaker is open (AI calls are skipped). */
    public synchronized boolean breakerOpen() {
        return clock.getAsLong() < openUntil;
    }
}
