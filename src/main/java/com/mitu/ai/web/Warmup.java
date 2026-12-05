package com.mitu.ai.web;

import com.mitu.ai.chat.ChatService;
import com.mitu.ai.rag.DocumentService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.boot.web.context.WebServerApplicationContext;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

/**
 * The first visitor after a restart shouldn't pay for the first time through each path. Measured on
 * 5 Dec 2026: on Render's free CPU the first question after a restart took about 1 s longer than the rest,
 * and the first PDF upload 5-6 s instead of under 1 s. On a laptop the first chat request took 509 ms
 * (then 20-37 ms) and the first PDF 1.5 s (then 30-60 ms): classes loading and code running cold.
 *
 * <p>So once the server is up, MiTu reads a small PDF and sends itself a "hi", a documents list and the
 * stats, in the background. The "hi" is small talk (the AI isn't called), it is asked in its own workspace
 * ({@link ChatService#WARM_UP}) that isn't counted, and nothing is kept.
 */
@Component
public class Warmup {

    private static final Logger log = LoggerFactory.getLogger(Warmup.class);

    /** What the warm-up did: how long it took, the sample's pages read, and any step that failed. */
    public record Report(long ms, int pdfPages, List<String> failed) {}

    @EventListener(ApplicationReadyEvent.class)
    public void ready(ApplicationReadyEvent event) {
        // Only on a real server: not the tests' mock one (the CDS practice run stops before this event).
        if (!(event.getApplicationContext() instanceof WebServerApplicationContext web)) return;
        int port = web.getWebServer().getPort();
        Thread.ofVirtual().name("warm-up").start(() -> run(port));
    }

    /** Warms up the server on this port; safe to run any number of times. */
    public Report run(int port) {
        long start = System.nanoTime();
        List<String> failed = new ArrayList<>();
        int pages = 0;
        long pdfMs = 0;
        try (InputStream in = Warmup.class.getResourceAsStream("/warmup/sample.pdf")) {
            if (in == null) throw new IllegalStateException("warmup/sample.pdf is missing");
            long t = System.nanoTime();
            pages = DocumentService.pdfText(in.readAllBytes()).size();
            pdfMs = (System.nanoTime() - t) / 1_000_000;
        } catch (Exception e) {
            failed.add("PDF: " + e.getMessage());
        }

        HttpClient http = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(5)).build();
        String base = "http://127.0.0.1:" + port;
        String me = ChatService.WARM_UP;
        call(http, failed, "home page", HttpRequest.newBuilder(URI.create(base + "/")).header("Accept-Encoding", "gzip").GET());
        call(http, failed, "chat", HttpRequest.newBuilder(URI.create(base + "/api/chat/stream"))
                .header("Content-Type", "application/json").header("Accept", "text/event-stream").header(ApiController.USER_HEADER, me)
                .POST(HttpRequest.BodyPublishers.ofString("{\"question\":\"hi\",\"sessionId\":\"" + me + "\"}")));
        call(http, failed, "documents", HttpRequest.newBuilder(URI.create(base + "/api/documents")).header(ApiController.USER_HEADER, me).GET());
        call(http, failed, "stats", HttpRequest.newBuilder(URI.create(base + "/api/stats")).GET());
        call(http, failed, "forget the chat", HttpRequest.newBuilder(URI.create(base + "/api/chat/" + me)).header(ApiController.USER_HEADER, me).DELETE());

        long ms = (System.nanoTime() - start) / 1_000_000;
        if (failed.isEmpty()) log.info("Warmed up in {} ms (sample PDF read in {} ms), so the first visitor doesn't wait for it", ms, pdfMs);
        else log.warn("Warm-up finished in {} ms with problems: {}", ms, failed);
        return new Report(ms, pages, failed);
    }

    private static void call(HttpClient http, List<String> failed, String what, HttpRequest.Builder request) {
        try {
            int status = http.send(request.timeout(Duration.ofSeconds(20)).build(), HttpResponse.BodyHandlers.discarding()).statusCode();
            if (status >= 400) failed.add(what + ": HTTP " + status);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            failed.add(what + ": interrupted");
        } catch (Exception e) {
            failed.add(what + ": " + e);
        }
    }
}
