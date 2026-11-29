package com.mitu.ai.ai;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.mitu.ai.chat.ChatService;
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

/** The speed fixes: little thinking, no second wait on a model that just failed, and the web only when needed. */
class SpeedTest {

    private final ObjectMapper json = new ObjectMapper();
    private HttpServer server;
    private String base;
    /** Every request: "path | body". */
    private final List<String> calls = new ArrayList<>();
    private final AtomicInteger limited = new AtomicInteger();

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", this::handle);
        server.start();
        base = "http://127.0.0.1:" + server.getAddress().getPort() + "/";
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private void handle(HttpExchange ex) throws IOException {
        String path = ex.getRequestURI().toString();
        String body = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
        synchronized (calls) {
            calls.add(path + " | " + body);
        }
        if (path.contains("old-model") && body.contains("thinkingConfig")) {
            send(ex, 400, "{\"error\":{\"code\":400,\"message\":\"Thinking is not supported for this model.\"}}");
        } else if (path.contains("limited-model") && limited.getAndIncrement() == 0) {
            send(ex, 429, "{\"error\":{\"code\":429,\"message\":\"Resource has been exhausted\"}}");
        } else if (path.contains("search-model") && body.contains("google_search")) {
            send(ex, 429, "{\"error\":{\"code\":429,\"message\":\"Search grounding quota exceeded\"}}"); // plain answers still work
        } else if (path.contains("daily-model")) {
            send(ex, 429, "{\"error\":{\"code\":429,\"message\":\"Quota exceeded\",\"details\":[{\"violations\":[{\"quotaId\":\"GenerateRequestsPerDayPerProjectPerModel-FreeTier\"}]}]}}");
        } else {
            send(ex, 200, "{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Hello!\"}]}}]}");
        }
    }

    private static void send(HttpExchange ex, int status, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "application/json");
        ex.sendResponseHeaders(status, bytes.length);
        try (OutputStream out = ex.getResponseBody()) {
            out.write(bytes);
        }
    }

    private GeminiClient client(String models) {
        return new GeminiClient(new GeminiProperties("fake-key", models, "embed-model", "img"), json, base);
    }

    @Test
    void eachModelIsAskedForTheLeastThinkingItAllows() {
        ObjectNode body = json.createObjectNode();
        body.putObject("generationConfig").put("temperature", 0.3);
        assertThat(GeminiClient.withThinking(body, "gemini-3.5-flash").at("/generationConfig/thinkingConfig/thinkingLevel").asText()).isEqualTo("minimal");
        assertThat(GeminiClient.withThinking(body, "gemini-flash-latest").at("/generationConfig/thinkingConfig/thinkingLevel").asText()).isEqualTo("minimal");
        assertThat(GeminiClient.withThinking(body, "gemini-2.5-flash").at("/generationConfig/thinkingConfig/thinkingBudget").asInt()).isZero();
        assertThat(GeminiClient.withThinking(body, "gemini-2.0-flash").at("/generationConfig").has("thinkingConfig")).isFalse();
        // The original body is never changed, and the temperature stays.
        assertThat(body.at("/generationConfig").has("thinkingConfig")).isFalse();
        assertThat(GeminiClient.withThinking(body, "gemini-3.5-flash").at("/generationConfig/temperature").asDouble()).isEqualTo(0.3);
    }

    @Test
    void aModelThatRefusesTheThinkingSettingIsAskedWithoutItAndRemembered() {
        GeminiClient ai = client("old-model");
        assertThat(ai.generate("system", List.of(new GeminiClient.Turn("user", "hi")))).isEqualTo("Hello!");
        assertThat(calls).hasSize(2); // with the setting (400), then without it
        assertThat(calls.get(1)).doesNotContain("thinkingConfig");
        calls.clear();
        assertThat(ai.generate("system", List.of(new GeminiClient.Turn("user", "hi again")))).isEqualTo("Hello!");
        assertThat(calls).hasSize(1); // remembered: straight to the request that works
        assertThat(calls.get(0)).doesNotContain("thinkingConfig");
    }

    @Test
    void aRateLimitedModelIsSkippedOnTheNextQuestion() {
        GeminiClient ai = client("limited-model,good-model");
        assertThat(ai.generate("system", List.of(new GeminiClient.Turn("user", "one")))).isEqualTo("Hello!");
        assertThat(calls).hasSize(2); // limited-model said 429, good-model answered
        calls.clear();
        assertThat(ai.generate("system", List.of(new GeminiClient.Turn("user", "two")))).isEqualTo("Hello!");
        assertThat(calls).hasSize(1);
        assertThat(calls.get(0)).contains("good-model"); // no time lost on the model that is cooling down
        assertThat(ai.usable("limited-model,good-model")).containsExactly("good-model");
    }

    @Test
    void whenEveryModelIsAtItsLimitTheAnswerComesAtOnce() {
        GeminiClient ai = client("limited-model");
        List<GeminiClient.Turn> hi = List.of(new GeminiClient.Turn("user", "hi"));
        assertThatThrownBy(() -> ai.generate("system", hi)).isInstanceOf(AiException.class); // Google: 429
        calls.clear();
        long start = System.nanoTime();
        assertThatThrownBy(() -> ai.generate("system", hi))
                .isInstanceOf(AiException.class)
                .hasMessageContaining("free AI limit");
        assertThat(calls).isEmpty(); // Google wasn't asked again (it once held such a request for 100 s)
        assertThat((System.nanoTime() - start) / 1_000_000).isLessThan(200);
    }

    @Test
    void aRefusedGoogleSearchDoesNotBlockPlainAnswers() {
        GeminiClient ai = client("search-model");
        List<GeminiClient.Turn> q = List.of(new GeminiClient.Turn("user", "who is the current PM?"));
        assertThatThrownBy(() -> ai.generate("system", q, true)).isInstanceOf(AiException.class); // search: 429
        calls.clear();
        assertThat(ai.generate("system", q, false).text()).isEqualTo("Hello!"); // the same model still answers
        assertThat(calls).hasSize(1);
    }

    @Test
    void aUsedUpDailyQuotaIsSkippedForAnHourNotAMinute() {
        java.util.concurrent.atomic.AtomicLong now = new java.util.concurrent.atomic.AtomicLong(1_000_000);
        GeminiClient ai = client("daily-model,good-model");
        ai.clock = now::get;
        List<GeminiClient.Turn> hi = List.of(new GeminiClient.Turn("user", "hi"));
        assertThat(ai.generate("system", hi)).isEqualTo("Hello!"); // daily-model 429 (per day), good-model answers
        now.addAndGet(2 * 60_000); // two minutes later: a per-minute limit would be over
        assertThat(ai.usable("daily-model,good-model")).containsExactly("good-model");
        now.addAndGet(60 * 60_000); // an hour later it is tried again
        assertThat(ai.usable("daily-model,good-model")).containsExactly("daily-model", "good-model");
    }

    @Test
    void onlyQuestionsAboutTodaysWorldWaitForTheWeb() {
        assertThat(ChatService.needsWeb("hi")).isFalse();
        assertThat(ChatService.needsWeb("Write a Java program to reverse a string")).isFalse();
        assertThat(ChatService.needsWeb("Explain recursion with a short example")).isFalse();
        assertThat(ChatService.needsWeb("What is Java?")).isFalse();
        assertThat(ChatService.needsWeb("What's in the news in India today?")).isTrue();
        assertThat(ChatService.needsWeb("Who is the current Prime Minister of India?")).isTrue();
        assertThat(ChatService.needsWeb("Who won the last IPL final?")).isTrue();
    }

    @Test
    void aLimitedModelWaitsAsLongAsGoogleSays() {
        String perDay = "{\"error\":{\"code\":429,\"details\":[{\"violations\":[{\"quotaId\":\"GenerateRequestsPerDayPerProjectPerModel-FreeTier\"}]},{\"@type\":\"type.googleapis.com/google.rpc.RetryInfo\",\"retryDelay\":\"20s\"}]}}";
        String perMinute = "{\"error\":{\"code\":429,\"details\":[{\"violations\":[{\"quotaId\":\"GenerateRequestsPerMinutePerProjectPerModel-FreeTier\"}]},{\"@type\":\"type.googleapis.com/google.rpc.RetryInfo\",\"retryDelay\":\"37.5s\"}]}}";
        assertThat(GeminiClient.limitWaitMs(perDay)).isEqualTo(3_600_000); // daily quota used up: an hour
        assertThat(GeminiClient.limitWaitMs(perMinute)).isEqualTo(38_000); // Google's own wait, plus a second
        assertThat(GeminiClient.limitWaitMs("{\"error\":{\"code\":429}}")).isEqualTo(60_000); // nothing said: a minute
    }

    @Test
    void thePictureLimitIsAnsweredAtOnceWithTheWait() {
        assertThat(FreeImageClient.retryAfterSeconds("Free limit reached: 1 image every 45 seconds per IP. Retry after 18s")).isEqualTo(18);
        assertThat(FreeImageClient.retryAfterSeconds("busy")).isEqualTo(45);
        java.util.concurrent.atomic.AtomicLong now = new java.util.concurrent.atomic.AtomicLong(5_000_000);
        FreeImageClient images = new FreeImageClient();
        images.clock = now::get;
        images.checkReady(); // nothing made yet: ready
        try {
            var f = FreeImageClient.class.getDeclaredField("nextAllowedAt");
            f.setAccessible(true);
            f.setLong(images, now.get() + 18_000); // as after "Retry after 18s"
        } catch (ReflectiveOperationException e) {
            throw new AssertionError(e);
        }
        assertThatThrownBy(images::checkReady).isInstanceOf(AiException.class).hasMessageContaining("Ready again in about 18 s");
        now.addAndGet(18_000);
        images.checkReady(); // free again
    }
}
