package com.mitu.ai.ai;

import com.fasterxml.jackson.databind.ObjectMapper;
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
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** The AI client against a fake Gemini server that answers in Google's real formats. */
class FakeGeminiTest {

    private HttpServer server;
    private GeminiClient client;
    private final List<String> calls = new ArrayList<>();
    private final AtomicInteger flaky = new AtomicInteger();

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", this::handle);
        server.start();
        String base = "http://127.0.0.1:" + server.getAddress().getPort() + "/";
        client = new GeminiClient(new GeminiProperties("fake-key", "busy-model,good-model", "embed-model", "img"), new ObjectMapper(), base);
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private void handle(HttpExchange ex) throws IOException {
        String path = ex.getRequestURI().toString();
        String body = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
        synchronized (calls) {
            calls.add(path);
        }
        if (path.contains("busy-model")) {
            send(ex, 503, "application/json", "{\"error\":{\"code\":503}}"); // falls through to the next model
        } else if (path.contains("streamGenerateContent")) {
            String sse = """
                    data: {"candidates":[{"content":{"parts":[{"text":"You get "}]}}]}

                    data: {"candidates":[{"content":{"parts":[{"text":"24 days "}]}}]}

                    data: {"candidates":[{"content":{"parts":[{"text":"of leave [1]."}]},"groundingMetadata":{"groundingChunks":[{"web":{"uri":"https://example.com/hr","title":"HR page"}}]}}]}

                    """;
            send(ex, 200, "text/event-stream", sse);
        } else if (path.contains("batchEmbedContents")) {
            int n = body.split("RETRIEVAL_DOCUMENT", -1).length - 1;
            StringBuilder sb = new StringBuilder("{\"embeddings\":[");
            for (int i = 0; i < n; i++) sb.append(i > 0 ? "," : "").append("{\"values\":[").append(i).append(",1,0]}");
            send(ex, 200, "application/json", sb.append("]}").toString());
        } else if (path.contains("embedContent")) {
            if (body.contains("flaky") && flaky.getAndIncrement() == 0) {
                send(ex, 502, "application/json", "{}"); // a hiccup: retried with backoff
                return;
            }
            send(ex, 200, "application/json", "{\"embedding\":{\"values\":[0.5,0.5,0]}}");
        } else {
            send(ex, 200, "application/json", "{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"{\\\"summary\\\":\\\"A handbook.\\\",\\\"questions\\\":[\\\"How much leave?\\\"]}\"}]}}]}");
        }
    }

    private static void send(HttpExchange ex, int status, String type, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", type);
        ex.sendResponseHeaders(status, bytes.length);
        try (OutputStream out = ex.getResponseBody()) {
            out.write(bytes);
        }
    }

    @Test
    void answersStreamPieceByPieceWithWebSourcesAndSkipABusyModel() {
        List<String> pieces = new ArrayList<>();
        GeminiClient.Answer a = client.generate("system", List.of(new GeminiClient.Turn("user", "leave?")), false, pieces::add);
        assertThat(pieces).containsExactly("You get ", "24 days ", "of leave [1].");
        assertThat(a.text()).isEqualTo("You get 24 days of leave [1].");
        assertThat(a.web()).extracting(GeminiClient.WebSource::title).containsExactly("HR page");
        assertThat(calls).anyMatch(c -> c.contains("busy-model")).anyMatch(c -> c.contains("good-model:streamGenerateContent?alt=sse"));
    }

    @Test
    void documentsAreEmbeddedInBatchesOfAHundred() {
        List<String> texts = new ArrayList<>();
        for (int i = 0; i < 250; i++) texts.add("passage " + i);
        List<float[]> vectors = client.embedDocuments(texts);
        assertThat(vectors).hasSize(250);
        assertThat(vectors.get(249)[0]).isEqualTo(49f); // third batch, item 49
        assertThat(calls.stream().filter(c -> c.contains("batchEmbedContents"))).hasSize(3); // not 250 calls
    }

    @Test
    void theSameQuestionIsEmbeddedOnlyOnce() {
        float[] first = client.embedQuery("How much leave?");
        float[] again = client.embedQuery("  how much LEAVE?  ");
        assertThat(again).isSameAs(first);
        assertThat(calls.stream().filter(c -> c.contains(":embedContent"))).hasSize(1);
    }

    @Test
    void aTemporaryErrorIsRetried() {
        assertThat(client.embedQuery("flaky question")).containsExactly(0.5f, 0.5f, 0f);
        assertThat(calls.stream().filter(c -> c.contains(":embedContent"))).hasSize(2); // 502, then OK
    }

    @Test
    void jsonModeAnswersAreParsed() {
        assertThat(client.generateJson("summarise").path("questions").get(0).asText()).isEqualTo("How much leave?");
    }

    @Test
    void aDownServiceTripsTheBreakerAndThenFailsFast() {
        server.stop(0); // connection refused from now on
        for (int i = 0; i < GeminiClient.BREAKER_THRESHOLD; i++) {
            assertThatThrownBy(() -> client.embedQuery("q" + Math.random())).isInstanceOf(AiException.class);
        }
        // five failed calls in a row (each after its retries): the breaker is open
        assertThat(client.breakerOpen()).isTrue();
        long t = System.nanoTime();
        assertThatThrownBy(() -> client.embedQuery("another")).hasMessageContaining("offline");
        assertThat((System.nanoTime() - t) / 1_000_000).isLessThan(50); // no waiting for timeouts
    }
}
