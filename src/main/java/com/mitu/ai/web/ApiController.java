package com.mitu.ai.web;

import com.mitu.ai.ai.GeminiClient;
import com.mitu.ai.ai.GeminiProperties;
import com.mitu.ai.ai.Trace;
import com.mitu.ai.art.ArtService;
import com.mitu.ai.chat.ChatService;
import com.mitu.ai.rag.DocumentInfo;
import com.mitu.ai.rag.DocumentService;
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
import org.springframework.core.io.FileSystemResource;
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
@Tag(name = "MiTu", description = "Chat with your documents, manage them, make art")
public class ApiController {

    private static final Logger log = LoggerFactory.getLogger(ApiController.class);
    static final String USER_HEADER = "X-Mitu-User";
    private static final java.util.regex.Pattern USER_ID = java.util.regex.Pattern.compile("[A-Za-z0-9-]{8,64}");

    public record ChatRequest(@NotBlank @Size(max = 2000) String question, String sessionId) {}

    public record FeedbackRequest(@NotBlank @Pattern(regexp = "up|down") String vote, String mode) {}

    private final GeminiClient ai;
    private final GeminiProperties props;
    private final DocumentService documents;
    private final ChatService chat;
    private final ArtService art;
    /** Streamed answers run on Java 21 virtual threads: thousands can wait on the AI without tying up a thread each. */
    private final ExecutorService streams = Executors.newVirtualThreadPerTaskExecutor();

    public ApiController(GeminiClient ai, GeminiProperties props, DocumentService documents, ChatService chat, ArtService art) {
        this.ai = ai;
        this.props = props;
        this.documents = documents;
        this.chat = chat;
        this.art = art;
    }

    /** The visitor's workspace id, or "guest" when the browser sent none (or a malformed one). */
    static String owner(String header) {
        return header != null && USER_ID.matcher(header).matches() ? header : "guest";
    }

    @GetMapping("/status")
    @Operation(summary = "Is the AI on, which models, which art styles")
    public Map<String, Object> status(@RequestHeader(value = USER_HEADER, required = false) String user) {
        return Map.of(
                "name", "MiTu AI Assistant",
                "aiOn", ai.isConfigured(),
                "chatModel", GeminiClient.primary(props.chatModel()),
                "imageModel", GeminiClient.primary(props.imageModel()),
                "documents", documents.list(owner(user)).size(),
                "styles", art.styles());
    }

    @PostMapping("/chat")
    @Operation(summary = "Ask a question (whole answer at once)")
    public ChatService.Reply chat(@Valid @RequestBody ChatRequest req,
                                  @RequestHeader(value = USER_HEADER, required = false) String user) {
        return chat.ask(owner(user), req.sessionId(), req.question(), null);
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
                });
                // Where the time went (shown in the log, and sent to the page for anyone who wants to look).
                Map<String, Object> timing = Map.of("firstWordMs", trace.firstTokenMs(), "totalMs", trace.elapsedMs(), "steps", trace.steps());
                log.info("Answered in {} ms (first word {} ms, mode {}): {}", trace.elapsedMs(), trace.firstTokenMs(), reply.mode(), trace.steps());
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
        return documents.add(owner(user), name, file.getBytes());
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
        return documents.file(owner, id)
                .map(path -> {
                    String type = path.getFileName().toString().replaceAll(".*\\.", "");
                    MediaType mime = switch (type) {
                        case "pdf" -> MediaType.APPLICATION_PDF;
                        case "docx" -> MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
                        default -> new MediaType("text", "plain", java.nio.charset.StandardCharsets.UTF_8);
                    };
                    String name = documents.store().find(id).map(DocumentInfo::name).orElse("document." + type);
                    return ResponseEntity.ok()
                            .contentType(mime)
                            .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.inline().filename(name, java.nio.charset.StandardCharsets.UTF_8).build().toString())
                            .cacheControl(CacheControl.noStore())
                            .<Resource>body(new FileSystemResource(path));
                })
                .orElse(ResponseEntity.notFound().build());
    }

    @PostMapping("/feedback")
    @Operation(summary = "Thumbs up or down on an answer")
    public ResponseEntity<Void> feedback(@Valid @RequestBody FeedbackRequest req) {
        String mode = req.mode() != null && req.mode().matches("[a-z]{2,10}") ? req.mode() : "unknown";
        Metrics.counter("mitu.feedback", "vote", req.vote(), "mode", mode).increment();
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
        return s;
    }

    private static double sum(String name, String tag, String value) {
        var search = Metrics.globalRegistry.find(name);
        if (tag != null) search = search.tag(tag, value);
        return search.counters().stream().mapToDouble(Counter::count).sum();
    }

    @PostMapping(value = "/art", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @Operation(summary = "Turn a photo into art (needs a paid Gemini key; 503 + offline=true otherwise)")
    public ResponseEntity<byte[]> art(@RequestParam("photo") MultipartFile photo,
                                      @RequestParam(value = "style", required = false) String style) throws IOException {
        ArtService.Result r = art.create(photo.getBytes(), photo.getContentType(), ArtService.Style.from(style));
        return ResponseEntity.ok()
                .header("X-Mitu-Engine", r.engine()) // "gemini" (edits the photo) or "free" (describe + paint)
                .header("Access-Control-Expose-Headers", "X-Mitu-Engine")
                .contentType(MediaType.parseMediaType(r.image().mimeType()))
                .body(r.image().bytes());
    }
}
