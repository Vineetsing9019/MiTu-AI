package com.mitu.ai.web;

import com.mitu.ai.ai.GeminiClient;
import com.mitu.ai.ai.GeminiProperties;
import com.mitu.ai.ai.Trace;
import com.mitu.ai.chat.ChatService;
import com.mitu.ai.rag.DocumentInfo;
import com.mitu.ai.rag.DocumentService;
import com.mitu.ai.stats.Startup;
import com.mitu.ai.stats.UsageLog;
import com.mitu.ai.store.Blobs;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Metrics;
import io.micrometer.core.instrument.Timer;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.lang.management.ManagementFactory;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * MiTu's REST API, used by the web page in src/main/resources/static. Interactive docs: /swagger-ui.html
 *
 * <p>Every visitor has a private workspace, named by a random id their browser keeps and sends in the
 * {@code X-Mitu-User} header: they only ever see, search, open or delete their own documents.
 */
@RestController
@RequestMapping("/api")
@Tag(name = "MiTu", description = "Chat with your documents and manage them")
public class ApiController {

    private static final Logger log = LoggerFactory.getLogger(ApiController.class);
    static final String USER_HEADER = "X-Mitu-User";
    private static final java.util.regex.Pattern USER_ID = java.util.regex.Pattern.compile("[A-Za-z0-9-]{8,64}");

    public record ChatRequest(@NotBlank @Size(max = 2000) String question, String sessionId, Boolean docsOnly) {
        public ChatRequest(String question, String sessionId) {
            this(question, sessionId, null);
        }

        boolean onlyDocs() {
            return Boolean.TRUE.equals(docsOnly);
        }
    }

    public record QuizRequest(Integer count) {}

    /** reason: for a 👎, the choice picked on the page ("Too long"); only the choice is kept, never typed words. */
    public record FeedbackRequest(@NotBlank @Pattern(regexp = "up|down") String vote, String mode, @Size(max = 300) String reason) {}

    private final GeminiClient ai;
    private final GeminiProperties props;
    private final DocumentService documents;
    private final ChatService chat;
    private final Blobs blobs;
    private final UsageLog usage;
    private final Startup startup;
    /** Streamed answers run on Java 21 virtual threads: thousands can wait on the AI without tying up a thread each. */
    private final ExecutorService streams = Executors.newVirtualThreadPerTaskExecutor();

    public ApiController(GeminiClient ai, GeminiProperties props, DocumentService documents, ChatService chat, Blobs blobs, UsageLog usage, Startup startup) {
        this.ai = ai;
        this.props = props;
        this.documents = documents;
        this.chat = chat;
        this.blobs = blobs;
        this.usage = usage;
        this.startup = startup;
    }

    /** The visitor's workspace id, or "guest" when the browser sent none (or a malformed one). */
    static String owner(String header) {
        return header != null && USER_ID.matcher(header).matches() ? header : "guest";
    }

    @GetMapping("/status")
    @Operation(summary = "Is the AI on, and which model answers")
    public Map<String, Object> status(@RequestHeader(value = USER_HEADER, required = false) String user) {
        return Map.of(
                "name", "MiTu AI Assistant",
                "aiOn", ai.isConfigured(),
                "chatModel", GeminiClient.primary(props.chatModel()),
                "documents", documents.list(owner(user)).size(),
                "storage", blobs.kind(),
                "saving", documents.store().saving());
    }

    @PostMapping("/chat")
    @Operation(summary = "Ask a question (whole answer at once)")
    public ChatService.Reply chat(@Valid @RequestBody ChatRequest req,
                                  @RequestHeader(value = USER_HEADER, required = false) String user) {
        long start = System.nanoTime();
        ChatService.Reply reply = chat.ask(owner(user), req.sessionId(), req.question(), null, req.onlyDocs());
        usage.answered(reply.mode(), -1, (System.nanoTime() - start) / 1_000_000);
        return reply;
    }

    /**
     * Ask a question and get the answer as Server-Sent Events while the AI writes it:
     * {@code token} events carry new text, then one {@code done} event carries the full reply with sources.
     */
    @PostMapping(value = "/chat/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    @Operation(summary = "Ask a question, answer streamed word by word (Server-Sent Events)")
    public ResponseEntity<SseEmitter> stream(@Valid @RequestBody ChatRequest req,
                                             @RequestHeader(value = USER_HEADER, required = false) String user) {
        SseEmitter emitter = new SseEmitter(TimeUnit.MINUTES.toMillis(3));
        String owner = owner(user);
        String requestId = MDC.get(RequestIdFilter.MDC_KEY);
        streams.submit(() -> {
            MDC.put(RequestIdFilter.MDC_KEY, requestId);
            Trace trace = Trace.begin();
            try {
                ChatService.Reply reply = chat.ask(owner, req.sessionId(), req.question(), token -> {
                    trace.firstToken();
                    try {
                        emitter.send(SseEmitter.event().name("token").data(Map.of("t", token)));
                    } catch (IOException e) {
                        throw new IllegalStateException("The visitor closed the page", e);
                    }
                }, req.onlyDocs());
                // Where the time went (shown in the log, and sent to the page for anyone who wants to look).
                Map<String, Object> timing = Map.of("firstWordMs", trace.firstTokenMs(), "totalMs", trace.elapsedMs(), "steps", trace.steps());
                log.info("Answered in {} ms (first word {} ms, mode {}): {}", trace.elapsedMs(), trace.firstTokenMs(), reply.mode(), trace.steps());
                if (!ChatService.WARM_UP.equals(owner)) usage.answered(reply.mode(), trace.firstTokenMs(), trace.elapsedMs());
                emitter.send(SseEmitter.event().name("timing").data(timing));
                emitter.send(SseEmitter.event().name("done").data(reply));
                emitter.complete();
            } catch (Exception e) {
                try {
                    emitter.send(SseEmitter.event().name("error").data(Map.of("message", "Something went wrong. Please try again.")));
                    emitter.complete();
                } catch (Exception ignored) {
                    emitter.completeWithError(e);
                }
            } finally {
                Trace.end();
                MDC.remove(RequestIdFilter.MDC_KEY);
            }
        });
        return ResponseEntity.ok()
                .header("X-Accel-Buffering", "no") // proxies: pass each event on at once
                .cacheControl(CacheControl.noCache())
                .body(emitter);
    }

    @PostMapping("/quiz")
    @Operation(summary = "A multiple-choice quiz on your latest document")
    public com.fasterxml.jackson.databind.node.ObjectNode quiz(@RequestBody(required = false) QuizRequest req,
                                                              @RequestHeader(value = USER_HEADER, required = false) String user) {
        return chat.quiz(owner(user), req == null || req.count() == null ? 5 : req.count());
    }

    @DeleteMapping("/chat/{sessionId}")
    @Operation(summary = "Forget a conversation")
    public ResponseEntity<Void> resetChat(@PathVariable String sessionId,
                                          @RequestHeader(value = USER_HEADER, required = false) String user) {
        chat.reset(owner(user) + ":" + sessionId);
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/documents")
    @Operation(summary = "Your documents (oldest first)")
    public List<DocumentInfo> documents(@RequestHeader(value = USER_HEADER, required = false) String user) {
        return documents.list(owner(user));
    }

    @PostMapping(value = "/documents", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Operation(summary = "Upload a PDF, Word (.docx), .txt or .md file",
            description = "Reads it (scanned PDFs by AI OCR), embeds it in batches and adds a summary and suggested questions. "
                    + "Uploading the same file again returns the existing copy with duplicate=true.")
    public DocumentService.Upload upload(@RequestParam("file") MultipartFile file,
                                         @RequestHeader(value = USER_HEADER, required = false) String user) throws IOException {
        String name = file.getOriginalFilename() == null || file.getOriginalFilename().isBlank() ? "document" : file.getOriginalFilename();
        name = Path.of(name.replace('\\', '/')).getFileName().toString(); // never trust a path from the browser
        if (file.isEmpty()) throw new IllegalArgumentException("That file is empty.");
        DocumentService.Upload up = documents.add(owner(user), name, file.getBytes());
        if (!up.duplicate()) usage.uploaded();
        return up;
    }

    @DeleteMapping("/documents/{id}")
    @Operation(summary = "Delete one of your documents")
    public ResponseEntity<Void> delete(@PathVariable String id,
                                       @RequestHeader(value = USER_HEADER, required = false) String user) {
        return documents.delete(owner(user), id) ? ResponseEntity.noContent().build() : ResponseEntity.notFound().build();
    }

    /**
     * The original file, so a citation chip can open it at the right page ({@code #page=N}).
     * Links can't carry headers, so the workspace id may come as the {@code u} parameter.
     */
    @GetMapping("/documents/{id}/file")
    @Operation(summary = "Open the original file of one of your documents")
    public ResponseEntity<Resource> file(@PathVariable String id,
                                         @Parameter(description = "your workspace id") @RequestParam(value = "u", required = false) String u,
                                         @RequestHeader(value = USER_HEADER, required = false) String user) {
        String owner = owner(user != null ? user : u);
        Optional<DocumentInfo> doc = documents.store().find(id);
        return documents.file(owner, id)
                .filter(bytes -> doc.isPresent())
                .map(bytes -> {
                    MediaType mime = switch (doc.get().type()) {
                        case "pdf" -> MediaType.APPLICATION_PDF;
                        case "docx" -> MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
                        default -> new MediaType("text", "plain", java.nio.charset.StandardCharsets.UTF_8);
                    };
                    return ResponseEntity.ok()
                            .contentType(mime)
                            .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.inline().filename(doc.get().name(), java.nio.charset.StandardCharsets.UTF_8).build().toString())
                            .cacheControl(CacheControl.noStore())
                            .<Resource>body(new ByteArrayResource(bytes));
                })
                .orElse(ResponseEntity.notFound().build());
    }

    @PostMapping("/feedback")
    @Operation(summary = "Thumbs up or down on an answer")
    public ResponseEntity<Void> feedback(@Valid @RequestBody FeedbackRequest req) {
        String mode = req.mode() != null && req.mode().matches("[a-z]{2,10}") ? req.mode() : "unknown";
        Metrics.counter("mitu.feedback", "vote", req.vote(), "mode", mode).increment();
        usage.rated("up".equals(req.vote()), req.reason());
        return ResponseEntity.noContent().build();
    }

    /** Live numbers for the "Under the hood" panel, read from Micrometer's metrics. */
    @GetMapping("/stats")
    @Operation(summary = "Live usage numbers: questions, speed, cache hits, feedback")
    public Map<String, Object> stats() {
        Map<String, Object> s = new LinkedHashMap<>();
        Timer t = Metrics.globalRegistry.find("mitu.chat.time").timer();
        s.put("questions", (long) sum("mitu.chat.questions", null, null));
        s.put("avgAnswerMs", t == null || t.count() == 0 ? 0 : Math.round(t.mean(TimeUnit.MILLISECONDS)));
        double hits = sum("mitu.embed.cache", "result", "hit");
        double misses = sum("mitu.embed.cache", "result", "miss");
        s.put("cacheHitRate", hits + misses == 0 ? 0 : Math.round(100 * hits / (hits + misses)));
        s.put("thumbsUp", (long) sum("mitu.feedback", "vote", "up"));
        s.put("thumbsDown", (long) sum("mitu.feedback", "vote", "down"));
        s.put("documents", documents.list().size());
        s.put("uploads", (long) sum("mitu.documents.uploaded", null, null));
        s.put("aiOn", ai.isConfigured());
        s.put("breakerOpen", ai.breakerOpen());
        s.put("uptimeMinutes", ManagementFactory.getRuntimeMXBean().getUptime() / 60_000);
        s.put("javaVersion", Runtime.version().feature());
        double answerHits = sum("mitu.answer.cache", "result", "hit");
        double answerMisses = sum("mitu.answer.cache", "result", "miss");
        s.put("answerCacheHitRate", answerHits + answerMisses == 0 ? 0 : Math.round(100 * answerHits / (answerHits + answerMisses)));
        s.put("readySeconds", startup.readySeconds());
        s.put("cds", Startup.cds());
        s.put("storage", blobs.kind());
        s.put("saving", documents.store().saving());
        // The stats page: the last 14 days, and where answers came from and why people gave a 👎 in that time.
        Map<String, Long> modes = new java.util.TreeMap<>();
        Map<String, Long> reasons = new java.util.TreeMap<>();
        List<Map<String, Object>> daily = new java.util.ArrayList<>();
        long[] firstWord = {0, 0};
        long[] answer = {0, 0};
        for (UsageLog.Day d : usage.lastDays(14)) {
            d.modes.forEach((k, v) -> modes.merge(k, v, Long::sum));
            d.reasons.forEach((k, v) -> reasons.merge(k, v, Long::sum));
            firstWord[0] += d.firstWordMsSum;
            firstWord[1] += d.firstWordCount;
            answer[0] += d.answerMsSum;
            answer[1] += d.answerCount;
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("date", d.date);
            row.put("questions", d.questions);
            row.put("firstWordMs", d.firstWordCount == 0 ? null : d.firstWordMsSum / d.firstWordCount);
            row.put("answerMs", d.answerCount == 0 ? null : d.answerMsSum / d.answerCount);
            row.put("up", d.up);
            row.put("down", d.down);
            row.put("uploads", d.uploads);
            daily.add(row);
        }
        s.put("days", daily);
        s.put("modes", modes);
        s.put("reasons", reasons);
        s.put("firstWordAvgMs", firstWord[1] == 0 ? null : firstWord[0] / firstWord[1]);
        s.put("answerAvgMs", answer[1] == 0 ? null : answer[0] / answer[1]);
        return s;
    }

    private static double sum(String name, String tag, String value) {
        var search = Metrics.globalRegistry.find(name);
        if (tag != null) search = search.tag(tag, value);
        return search.counters().stream().mapToDouble(Counter::count).sum();
    }

}
