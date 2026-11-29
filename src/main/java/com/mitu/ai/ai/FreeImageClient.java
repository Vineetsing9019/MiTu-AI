package com.mitu.ai.ai;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ThreadLocalRandom;

/**
 * Free text-to-image generation with Pollinations.ai (no account or key needed).
 * MiTu uses it for "draw me…" requests in chat and for free anime art: Gemini
 * describes the photo, then Pollinations paints that description in the chosen style.
 */
@Component
public class FreeImageClient {

    private static final Logger log = LoggerFactory.getLogger(FreeImageClient.class);
    static final String BASE = "https://image.pollinations.ai/prompt/";
    private static final int MAX_PROMPT = 900;

    private final RestClient http;
    /**
     * The free service allows one picture every 45 seconds per IP address, and every visitor shares the server's
     * address. Until this time no request is sent: the visitor is told at once when to try again.
     */
    private volatile long nextAllowedAt = 0;
    java.util.function.LongSupplier clock = System::currentTimeMillis;

    public FreeImageClient() {
        this.http = RestClient.builder().requestFactory(Http.factory(java.time.Duration.ofSeconds(120))).build();
    }

    /** "Retry after 18s" in the service's limit message, else the documented 45 seconds. */
    static long retryAfterSeconds(String body) {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("(?i)retry after (\\d+)\\s*s").matcher(body == null ? "" : body);
        return m.find() ? Math.max(1, Long.parseLong(m.group(1))) : 45;
    }

    private AiException limited(long seconds) {
        return new AiException("The free picture service makes one picture every 45 seconds. Ready again in about " + seconds + " s.", 429);
    }

    /** A link that renders the picture when opened (the browser loads it directly). */
    public static String url(String prompt, int width, int height) {
        String p = prompt.length() > MAX_PROMPT ? prompt.substring(0, MAX_PROMPT) : prompt;
        String encoded = URLEncoder.encode(p, StandardCharsets.UTF_8).replace("+", "%20");
        int seed = ThreadLocalRandom.current().nextInt(1, 1_000_000);
        return BASE + encoded + "?width=" + width + "&height=" + height + "&nologo=true&seed=" + seed;
    }

    /** Throws "ready again in N s" while the free limit is still running, so no other work is wasted first. */
    public void checkReady() {
        long wait = nextAllowedAt - clock.getAsLong();
        if (wait > 0) throw limited((wait + 999) / 1000);
    }

    /** Generates a picture and returns its bytes. */
    public GeminiClient.Image generate(String prompt, int width, int height) {
        checkReady(); // answered at once, nothing sent
        // A busy service (503, network) gets one more try; a limit (402/429) does not: it would fail again.
        AiException last = null;
        for (int attempt = 1; attempt <= 2; attempt++) {
            try {
                return generateOnce(prompt, width, height);
            } catch (AiException e) {
                last = e;
                log.info("Pollinations attempt {} failed: {}", attempt, e.getMessage());
                if (e.status == 429) break;
                try {
                    Thread.sleep(1500);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }
        throw last;
    }

    private GeminiClient.Image generateOnce(String prompt, int width, int height) {
        try {
            ResponseEntity<byte[]> res = http.get().uri(URI.create(url(prompt, width, height))).retrieve().toEntity(byte[].class);
            nextAllowedAt = clock.getAsLong() + 45_000;
            byte[] body = res.getBody();
            String type = res.getHeaders().getContentType() == null ? "" : res.getHeaders().getContentType().toString();
            if (body == null || body.length < 1000 || !type.startsWith("image/")) {
                throw new AiException("The free image service returned no picture. Please try again.");
            }
            return new GeminiClient.Image(type, body);
        } catch (AiException e) {
            throw e;
        } catch (org.springframework.web.client.RestClientResponseException e) {
            int status = e.getStatusCode().value();
            String body = e.getResponseBodyAsString();
            if (status == 402 || status == 429) {
                long seconds = retryAfterSeconds(body);
                nextAllowedAt = clock.getAsLong() + seconds * 1000;
                log.info("Pollinations limit reached; next picture in {} s", seconds);
                throw limited(seconds);
            }
            log.warn("Pollinations failed: {} {}", status, body.substring(0, Math.min(200, body.length())));
            throw new AiException("The free image service is busy. Please try again in a moment.", 503);
        } catch (Exception e) {
            log.warn("Pollinations failed: {}", e.toString());
            throw new AiException("The free image service is busy. Please try again in a moment.", 503);
        }
    }
}
