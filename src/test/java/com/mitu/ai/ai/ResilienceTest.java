package com.mitu.ai.ai;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** The circuit breaker and the retry policy of the AI client. */
class ResilienceTest {

    private GeminiClient client(AtomicLong now) {
        GeminiClient c = new GeminiClient(new GeminiProperties("test-key", "m", "e", "i"), new ObjectMapper());
        c.clock = now::get;
        return c;
    }

    @Test
    void breakerOpensAfterFiveOutagesInARowAndClosesAfter30Seconds() {
        AtomicLong now = new AtomicLong(1_000);
        GeminiClient c = client(now);
        for (int i = 0; i < GeminiClient.BREAKER_THRESHOLD - 1; i++) c.recordFailure(503);
        assertThat(c.breakerOpen()).isFalse();
        c.recordFailure(0); // network error counts too
        assertThat(c.breakerOpen()).isTrue();
        assertThatThrownBy(c::checkBreaker).isInstanceOf(AiException.class).hasMessageContaining("offline");
        now.addAndGet(GeminiClient.BREAKER_OPEN_MS);
        assertThat(c.breakerOpen()).isFalse(); // half-open: the next call may try the AI again
    }

    @Test
    void refusalsAndSuccessesDoNotTripTheBreaker() {
        AtomicLong now = new AtomicLong(1_000);
        GeminiClient c = client(now);
        for (int i = 0; i < 20; i++) c.recordFailure(429); // quota: the service is up, it said no
        assertThat(c.breakerOpen()).isFalse();
        for (int i = 0; i < 4; i++) c.recordFailure(500);
        c.recordSuccess();
        for (int i = 0; i < 4; i++) c.recordFailure(500);
        assertThat(c.breakerOpen()).isFalse(); // never five in a row
    }

    @Test
    void onlyTemporaryErrorsAreRetriedWithGrowingWaits() {
        assertThat(GeminiClient.retryable(0)).isTrue();
        assertThat(GeminiClient.retryable(502)).isTrue();
        assertThat(GeminiClient.retryable(400)).isFalse();
        assertThat(GeminiClient.retryable(429)).isFalse();
        for (int attempt = 0; attempt < 3; attempt++) {
            long base = 300L << attempt;
            assertThat(GeminiClient.backoffMs(attempt)).isBetween(base, base + 200);
        }
    }

    @Test
    void withoutAKeyNothingIsCalled() {
        GeminiClient c = new GeminiClient(new GeminiProperties("", "m", "e", "i"), new ObjectMapper());
        assertThatThrownBy(() -> c.embedQuery("hi")).isInstanceOf(AiException.class).hasMessageContaining("No Gemini API key");
        assertThat(c.breakerOpen()).isFalse();
    }
}
