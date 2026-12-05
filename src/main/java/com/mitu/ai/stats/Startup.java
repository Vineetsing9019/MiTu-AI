package com.mitu.ai.stats;

import com.sun.management.HotSpotDiagnosticMXBean;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

import java.lang.management.ManagementFactory;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.stream.Stream;

/** How fast this server started, and whether Java used the Class Data Sharing archive made in the Docker image. */
@Component
public class Startup {

    private volatile double readySeconds = -1;

    /** The same time as Spring Boot's application.ready.time metric. */
    @EventListener(ApplicationReadyEvent.class)
    public void ready(ApplicationReadyEvent event) {
        Duration taken = event.getTimeTaken();
        if (taken != null) readySeconds = Math.round(taken.toMillis() / 100.0) / 10.0;
    }

    /** Seconds until the app was ready to answer, or -1 before that. */
    public double readySeconds() {
        return readySeconds;
    }

    /**
     * "on" when the archive given with -XX:SharedArchiveFile is mapped into this process (seen in
     * /proc/self/maps, on Linux), "off" when it was given but not used, "not set" without it, "unknown" elsewhere.
     */
    public static String cds() {
        String archive;
        try {
            archive = ManagementFactory.getPlatformMXBean(HotSpotDiagnosticMXBean.class).getVMOption("SharedArchiveFile").getValue();
        } catch (RuntimeException e) {
            return "unknown";
        }
        if (archive == null || archive.isBlank()) return "not set";
        String name = Path.of(archive.replaceAll(".*[:;]", "")).getFileName().toString();
        Path maps = Path.of("/proc/self/maps");
        if (!Files.isReadable(maps)) return "unknown";
        try (Stream<String> lines = Files.lines(maps)) {
            return lines.anyMatch(l -> l.endsWith("/" + name)) ? "on" : "off";
        } catch (Exception e) {
            return "unknown";
        }
    }
}
