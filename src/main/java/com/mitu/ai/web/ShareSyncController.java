package com.mitu.ai.web;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * Two small features that need the server, both stored as JSON files under {@code mitu.data-dir}:
 *
 * <ul>
 *   <li><b>Share a chat</b>: {@code POST /api/share} saves a read-only copy (titles and plain text only, never
 *       HTML) and returns a link; {@code GET /api/share/{id}} reads it back for the share page.</li>
 *   <li><b>Sync chats</b>: {@code GET/PUT /api/sync} keep the chat list of one private workspace
 *       ({@code X-Mitu-User}) on the server, so a phone and a laptop using the same workspace code see the
 *       same chats.</li>
 * </ul>
 *
 * <p>Every size is capped, a workspace can make 30 share links an hour, and the number of stored files is
 * capped, so the free server's disk can't be filled.
 */
@RestController
@RequestMapping("/api")
@Tag(name = "Share and sync", description = "Read-only chat links, and chats kept in sync between devices")
public class ShareSyncController {

    static final int MAX_SHARE_BYTES = 300_000;
    static final int MAX_SYNC_BYTES = 2_000_000;
    static final int MAX_MESSAGES = 120;
    static final int MAX_FILES = 5_000;
    static final int SHARES_PER_HOUR = 30;
    private static final Pattern SHARE_ID = Pattern.compile("[A-Za-z0-9]{12}");
    private static final String ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

    private final ObjectMapper json;
    private final Path shares;
    private final Path sync;
    private final SecureRandom random = new SecureRandom();
    /** Share links made per workspace in the current hour: [hour, count]. */
    private final Map<String, long[]> recentShares = new ConcurrentHashMap<>();

    public ShareSyncController(ObjectMapper json, @Value("${mitu.data-dir}") String dataDir) {
        this.json = json;
        this.shares = Path.of(dataDir, "shares");
        this.sync = Path.of(dataDir, "sync");
    }

    // ---------- share ----------

    @PostMapping("/share")
    @Operation(summary = "Save a read-only copy of a chat and get its link")
    public ResponseEntity<Map<String, Object>> share(@RequestHeader(value = ApiController.USER_HEADER, required = false) String user,
                                                     @RequestBody JsonNode body) throws IOException {
        String owner = ApiController.owner(user);
        if (!underHourlyLimit(owner)) return problem(HttpStatus.TOO_MANY_REQUESTS, "You've made a lot of share links this hour. Please try again later.");
        if (count(shares) >= MAX_FILES) return problem(HttpStatus.SERVICE_UNAVAILABLE, "Sharing is full right now. Please try again later.");

        String title = text(body.path("title"), 120);
        JsonNode in = body.path("messages");
        if (!in.isArray() || in.isEmpty()) return problem(HttpStatus.BAD_REQUEST, "There is nothing to share yet.");
        if (in.size() > MAX_MESSAGES) return problem(HttpStatus.BAD_REQUEST, "This chat is too long to share (" + MAX_MESSAGES + " messages max).");

        // Only who said it and the plain text are kept: no HTML from the browser ever reaches another visitor.
        ArrayNode messages = json.createArrayNode();
        for (JsonNode m : in) {
            String who = "user".equals(m.path("who").asText()) ? "user" : "bot";
            messages.addObject().put("who", who).put("text", text(m.path("text"), 20_000));
        }
        ObjectNode saved = json.createObjectNode()
                .put("title", title.isBlank() ? "MiTu chat" : title)
                .put("created", System.currentTimeMillis());
        saved.set("messages", messages);
        byte[] bytes = json.writeValueAsBytes(saved);
        if (bytes.length > MAX_SHARE_BYTES) return problem(HttpStatus.PAYLOAD_TOO_LARGE, "This chat is too long to share.");

        String id = newShareId();
        Files.createDirectories(shares);
        Files.write(shares.resolve(id + ".json"), bytes);
        return ResponseEntity.ok(Map.of("id", id, "url", "/share.html?id=" + id));
    }

    @GetMapping("/share/{id}")
    @Operation(summary = "Read a shared chat")
    public ResponseEntity<JsonNode> shared(@PathVariable String id) throws IOException {
        if (!SHARE_ID.matcher(id).matches()) return ResponseEntity.notFound().build();
        Path file = shares.resolve(id + ".json");
        if (!Files.isRegularFile(file)) return ResponseEntity.notFound().build();
        return ResponseEntity.ok(json.readTree(file.toFile()));
    }

    // ---------- sync ----------

    @GetMapping("/sync")
    @Operation(summary = "This workspace's chats as last saved by any of its devices")
    public ResponseEntity<JsonNode> pull(@RequestHeader(value = ApiController.USER_HEADER, required = false) String user) throws IOException {
        String owner = ApiController.owner(user);
        if ("guest".equals(owner)) return problemNode(HttpStatus.BAD_REQUEST, "No workspace.");
        Path file = syncFile(owner);
        ObjectNode out = json.createObjectNode();
        out.set("chats", Files.isRegularFile(file) ? json.readTree(file.toFile()) : json.createArrayNode());
        return ResponseEntity.ok(out);
    }

    @PutMapping("/sync")
    @Operation(summary = "Save this workspace's chats so its other devices get them")
    public ResponseEntity<Map<String, Object>> push(@RequestHeader(value = ApiController.USER_HEADER, required = false) String user,
                                                    @RequestBody JsonNode body) throws IOException {
        String owner = ApiController.owner(user);
        if ("guest".equals(owner)) return problem(HttpStatus.BAD_REQUEST, "No workspace.");
        JsonNode chats = body.path("chats");
        if (!chats.isArray()) return problem(HttpStatus.BAD_REQUEST, "Expected a list of chats.");
        byte[] bytes = json.writeValueAsBytes(chats);
        if (bytes.length > MAX_SYNC_BYTES) return problem(HttpStatus.PAYLOAD_TOO_LARGE, "Your chats are too big to sync.");
        Path file = syncFile(owner);
        if (!Files.exists(file) && count(sync) >= MAX_FILES) return problem(HttpStatus.SERVICE_UNAVAILABLE, "Sync is full right now.");
        Files.createDirectories(sync);
        Files.write(file, bytes);
        return ResponseEntity.ok(Map.of("saved", chats.size()));
    }

    // ---------- helpers ----------

    /** The workspace id is a secret, so files are named by its SHA-256, never by the id itself. */
    private Path syncFile(String owner) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(owner.getBytes(StandardCharsets.UTF_8));
            return sync.resolve(HexFormat.of().formatHex(hash) + ".json");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private boolean underHourlyLimit(String owner) {
        long hour = System.currentTimeMillis() / 3_600_000;
        long[] slot = recentShares.compute(owner, (k, v) -> v == null || v[0] != hour ? new long[] {hour, 0} : v);
        synchronized (slot) {
            if (slot[1] >= SHARES_PER_HOUR) return false;
            slot[1]++;
            return true;
        }
    }

    private String newShareId() {
        StringBuilder id = new StringBuilder(12);
        for (int i = 0; i < 12; i++) id.append(ALPHABET.charAt(random.nextInt(ALPHABET.length())));
        return id.toString();
    }

    private static String text(JsonNode node, int max) {
        String s = node.isTextual() ? node.asText() : "";
        return s.length() > max ? s.substring(0, max) : s;
    }

    private static long count(Path dir) throws IOException {
        if (!Files.isDirectory(dir)) return 0;
        try (Stream<Path> files = Files.list(dir)) {
            return files.count();
        }
    }

    private static ResponseEntity<Map<String, Object>> problem(HttpStatus status, String message) {
        return ResponseEntity.status(status).body(Map.of("status", status.value(), "message", message));
    }

    private ResponseEntity<JsonNode> problemNode(HttpStatus status, String message) {
        return ResponseEntity.status(status).body(json.createObjectNode().put("status", status.value()).put("message", message));
    }
}
