package com.mitu.ai.store;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.Scheduled;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Instant;

/** Disk by default; Postgres when {@code DATABASE_URL} (property {@code mitu.database-url}) is set. */
@Configuration
public class StorageConfig {

    private static final Logger log = LoggerFactory.getLogger(StorageConfig.class);
    private Blobs blobs;

    @Bean
    public Blobs blobs(@Value("${mitu.database-url:}") String databaseUrl, @Value("${mitu.data-dir}") String dataDir) {
        if (databaseUrl == null || databaseUrl.isBlank()) {
            blobs = new DiskBlobs(Path.of(dataDir));
            log.info("Storage: disk ({})", Path.of(dataDir).toAbsolutePath());
        } else {
            PostgresBlobs pg = new PostgresBlobs(databaseUrl);
            log.info("Storage: Postgres at {}", pg.where());
            blobs = pg;
        }
        return blobs;
    }

    /**
     * A free Supabase project is paused after a week without use. MiTu is awake all the time, so a tiny write
     * every 6 hours keeps its database in use even when nobody uploads anything.
     */
    @Scheduled(initialDelay = 300_000, fixedDelay = 6 * 3_600_000)
    public void keepDatabaseAwake() {
        if (blobs == null || !"postgres".equals(blobs.kind())) return;
        try {
            blobs.put("keepalive", Instant.now().toString().getBytes(StandardCharsets.UTF_8));
        } catch (StorageException e) {
            log.warn("Database keep-alive failed: {}", e.getMessage());
        }
    }
}
