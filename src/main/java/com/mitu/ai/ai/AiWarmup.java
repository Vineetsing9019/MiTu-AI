package com.mitu.ai.ai;

import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;

/**
 * Keeps the first answer fast: connects to Google as soon as the server is up (in the background), and
 * every 4 minutes after, so the connection a question needs is already open and warm.
 */
@Configuration
@EnableScheduling
public class AiWarmup {

    private final GeminiClient ai;

    public AiWarmup(GeminiClient ai) {
        this.ai = ai;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void atStart() {
        Thread.startVirtualThread(ai::warmUp);
    }

    @Scheduled(initialDelay = 240_000, fixedDelay = 240_000)
    public void keepWarm() {
        ai.warmUp();
    }
}
