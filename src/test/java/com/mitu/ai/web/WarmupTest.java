package com.mitu.ai.web;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.mitu.ai.chat.ChatService;
import com.mitu.ai.rag.DocumentService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;

import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;

import static org.assertj.core.api.Assertions.assertThat;

/** The start-up warm-up goes through every path it should on a real server, and counts and keeps nothing. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"mitu.gemini.api-key=", "mitu.data-dir=target/test-data-warmup", "mitu.rate-limit.per-minute=1000"})
class WarmupTest {

    @LocalServerPort
    int port;

    @Autowired
    Warmup warmup;

    private final HttpClient http = HttpClient.newHttpClient();
    private final ObjectMapper json = new ObjectMapper();

    @Test
    void warmsEveryPathWithoutCountingOrKeepingAnything() throws Exception {
        JsonNode before = json.readTree(get("/api/stats", null));

        Warmup.Report report = warmup.run(port);

        assertThat(report.failed()).isEmpty();
        assertThat(report.pdfPages()).isEqualTo(1);
        JsonNode after = json.readTree(get("/api/stats", null));
        assertThat(after.path("questions").asLong()).isEqualTo(before.path("questions").asLong());
        assertThat(today(after).path("questions").asLong()).isEqualTo(today(before).path("questions").asLong());
        assertThat(get("/api/documents", ChatService.WARM_UP)).isEqualTo("[]");
    }

    @Test
    void theSamplePdfHasText() throws Exception {
        try (InputStream in = Warmup.class.getResourceAsStream("/warmup/sample.pdf")) {
            assertThat(in).isNotNull();
            assertThat(DocumentService.pdfText(in.readAllBytes())).singleElement().asString().contains("MiTu warm-up page");
        }
    }

    private static JsonNode today(JsonNode stats) {
        JsonNode days = stats.path("days");
        return days.get(days.size() - 1);
    }

    private String get(String path, String user) throws Exception {
        HttpRequest.Builder req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path)).GET();
        if (user != null) req.header(ApiController.USER_HEADER, user);
        HttpResponse<String> res = http.send(req.build(), HttpResponse.BodyHandlers.ofString());
        assertThat(res.statusCode()).isEqualTo(200);
        return res.body();
    }
}
