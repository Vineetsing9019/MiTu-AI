package com.mitu.ai.rag;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.mitu.ai.ai.GeminiClient;
import com.mitu.ai.ai.GeminiProperties;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * An upload can be asked about at once (keyword search); the AI's summary, questions and embeddings come
 * in the background. The background work is queued here and run by the test, so each step can be checked.
 */
class BackgroundReadingTest {

    private static final List<String> PAGES = List.of(
            "Annual leave: every employee gets 24 days of paid annual leave each year.",
            "Expenses: travel claims are paid within 10 working days of approval.");

    private HttpServer server;
    private GeminiClient ai;
    private final ObjectMapper json = new ObjectMapper();
    private final VectorStore store = new VectorStore(null, json);
    private final List<Runnable> queued = new ArrayList<>();
    private DocumentService docs;

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", this::fakeGemini);
        server.start();
        String base = "http://127.0.0.1:" + server.getAddress().getPort() + "/";
        ai = new GeminiClient(new GeminiProperties("fake-key", "good-model", "embed-model"), json, base);
        docs = new DocumentService(ai, store, null, queued::add);
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private void fakeGemini(HttpExchange ex) throws IOException {
        String path = ex.getRequestURI().toString();
        String body = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
        String reply;
        if (path.contains("batchEmbedContents")) {
            int n = body.split("RETRIEVAL_DOCUMENT", -1).length - 1;
            StringBuilder sb = new StringBuilder("{\"embeddings\":[");
            for (int i = 0; i < n; i++) sb.append(i > 0 ? "," : "").append("{\"values\":[").append(i + 1).append(",1,0]}");
            reply = sb.append("]}").toString();
        } else {
            reply = "{\"candidates\":[{\"content\":{\"parts\":[{\"text\":"
                    + json.writeValueAsString("{\"summary\":\"A staff handbook.\",\"questions\":[\"How much leave?\",\"When are expenses paid?\"]}")
                    + "}]}}]}";
        }
        byte[] bytes = reply.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "application/json");
        ex.sendResponseHeaders(200, bytes.length);
        try (OutputStream out = ex.getResponseBody()) {
            out.write(bytes);
        }
    }

    private void runBackground() {
        List<Runnable> now = new ArrayList<>(queued);
        queued.clear();
        now.forEach(Runnable::run);
    }

    @Test
    void anUploadCanBeAskedAboutAtOnceAndGetsItsSummaryAndMeaningSearchLater() {
        DocumentInfo doc = docs.addPages("u1", "handbook.txt", PAGES, "sha1", false, "txt");

        // Straight after the upload: saved and searchable by keywords, the AI part still to come.
        assertThat(doc.pending()).isTrue();
        assertThat(doc.summary()).isNull();
        assertThat(doc.smartSearch()).isFalse();
        assertThat(store.search("annual leave days", null, 3, "u1", 0))
                .first().satisfies(h -> assertThat(h.chunk().text()).contains("24 days"));
        assertThat(queued).hasSize(1);

        runBackground();

        DocumentInfo done = store.find(doc.id()).orElseThrow();
        assertThat(done.pending()).isFalse();
        assertThat(done.smartSearch()).isTrue();
        assertThat(done.summary()).isEqualTo("A staff handbook.");
        assertThat(done.questions()).containsExactly("How much leave?", "When are expenses paid?");
        assertThat(store.chunksOf(doc.id())).isNotEmpty().allSatisfy(c -> assertThat(c.vector()).isNotNull());
        assertThat(store.documents("u1")).extracting(DocumentInfo::id).containsExactly(doc.id()); // updated, not added twice
    }

    @Test
    void aDocumentDeletedWhileItIsBeingReadStaysDeleted() {
        DocumentInfo doc = docs.addPages("u1", "handbook.txt", PAGES, "sha1", false, "txt");
        assertThat(docs.delete("u1", doc.id())).isTrue();

        runBackground();

        assertThat(store.find(doc.id())).isEmpty();
        assertThat(store.chunksOf(doc.id())).isEmpty();
    }

    @Test
    void uploadingTheSameNameAgainWhileTheFirstIsBeingReadKeepsOnlyTheNewOne() {
        DocumentInfo first = docs.addPages("u1", "handbook.txt", PAGES, "sha1", false, "txt");
        DocumentInfo second = docs.addPages("u1", "handbook.txt", List.of("Version two: 30 days of leave."), "sha2", false, "txt");

        runBackground();

        assertThat(store.documents("u1")).extracting(DocumentInfo::id).containsExactly(second.id());
        assertThat(store.chunksOf(first.id())).isEmpty();
        assertThat(store.find(second.id()).orElseThrow().pending()).isFalse();
    }

    @Test
    void withoutAnAiKeyAnUploadIsFinishedAtOnce() {
        GeminiClient offline = new GeminiClient(new GeminiProperties("", "m", "e"), json);
        DocumentInfo doc = new DocumentService(offline, store, null, queued::add)
                .addPages("u1", "handbook.txt", PAGES, "sha1", false, "txt");

        assertThat(doc.pending()).isFalse();
        assertThat(doc.smartSearch()).isFalse();
        assertThat(queued).isEmpty();
    }

    @Test
    void aDocumentLeftHalfReadByARestartIsReadAgain() {
        store.add(new DocumentInfo("d1", "handbook.txt", 2, 2, 0, false, "u1", null, null, List.of(), false, "txt", true),
                List.of(new Chunk("d1", "handbook.txt", 1, PAGES.get(0), null), new Chunk("d1", "handbook.txt", 2, PAGES.get(1), null)));

        docs.readUnfinished();
        runBackground();

        DocumentInfo done = store.find("d1").orElseThrow();
        assertThat(done.pending()).isFalse();
        assertThat(done.smartSearch()).isTrue();
        assertThat(done.summary()).isEqualTo("A staff handbook.");
    }
}
