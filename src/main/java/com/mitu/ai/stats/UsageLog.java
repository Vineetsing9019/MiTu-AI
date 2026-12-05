package com.mitu.ai.stats;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.mitu.ai.store.Blobs;
import com.mitu.ai.store.StorageException;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.time.Clock;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * Day-by-day usage for the stats page: questions and where their answers came from, the time to the first
 * word and to the whole answer, ratings with the reason picked for a 👎, and uploads.
 *
 * <p>Only counts and the fixed reason choices are kept: never a question, an answer or anything typed.
 * The last 30 days are kept in MiTu's store (so they survive restarts when Postgres is on), saved every
 * 5 minutes and when the server stops.
 */
@Component
public class UsageLog {

    private static final Logger log = LoggerFactory.getLogger(UsageLog.class);
    static final int KEEP_DAYS = 30;
    static final String KEY = "stats/usage.json";
    /** The 👎 reasons the page offers; anything else counts as "Other". */
    static final List<String> REASONS = List.of("Wrong answer", "Not from my document", "Too long", "Hard to understand", "Too slow");

    /** One day's numbers (UTC dates). */
    public static final class Day {
        public String date;
        public long questions;
        public long firstWordMsSum;
        public long firstWordCount;
        public long answerMsSum;
        public long answerCount;
        public long up;
        public long down;
        public long uploads;
        public Map<String, Long> modes = new TreeMap<>();
        public Map<String, Long> reasons = new TreeMap<>();

        public Day() {
        }

        Day(String date) {
            this.date = date;
        }

        Day copy() {
            Day d = new Day(date);
            d.questions = questions;
            d.firstWordMsSum = firstWordMsSum;
            d.firstWordCount = firstWordCount;
            d.answerMsSum = answerMsSum;
            d.answerCount = answerCount;
            d.up = up;
            d.down = down;
            d.uploads = uploads;
            d.modes = new TreeMap<>(modes);
            d.reasons = new TreeMap<>(reasons);
            return d;
        }
    }

    private final TreeMap<String, Day> days = new TreeMap<>();
    private final Blobs blobs;
    private final ObjectMapper json;
    private final Clock clock;
    private boolean changed;

    @Autowired
    public UsageLog(Blobs blobs, ObjectMapper json) {
        this(blobs, json, Clock.systemUTC());
    }

    UsageLog(Blobs blobs, ObjectMapper json, Clock clock) {
        this.blobs = blobs;
        this.json = json.copy().configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);
        this.clock = clock;
        load();
    }

    /** A question was answered: how (ai = from the documents, web, general, offline) and how fast. -1 = not known. */
    public synchronized void answered(String mode, long firstWordMs, long totalMs) {
        Day d = today();
        d.questions++;
        d.modes.merge(mode == null || !mode.matches("[a-z]{2,10}") ? "unknown" : mode, 1L, Long::sum);
        if (firstWordMs >= 0) {
            d.firstWordMsSum += firstWordMs;
            d.firstWordCount++;
        }
        if (totalMs >= 0) {
            d.answerMsSum += totalMs;
            d.answerCount++;
        }
        changed = true;
    }

    /** 👍 or 👎; for a 👎, the reason picked ("Too long", or "Too long: own words": only the choice is kept). */
    public synchronized void rated(boolean up, String reason) {
        Day d = today();
        if (up) {
            d.up++;
        } else {
            d.down++;
            d.reasons.merge(reasonOf(reason), 1L, Long::sum);
        }
        changed = true;
    }

    public synchronized void uploaded() {
        today().uploads++;
        changed = true;
    }

    static String reasonOf(String reason) {
        if (reason == null || reason.isBlank()) return "No reason given";
        String choice = reason.split(":", 2)[0].trim();
        return REASONS.stream().filter(r -> r.equalsIgnoreCase(choice)).findFirst().orElse("Other");
    }

    /** The last n days, oldest first; days with nothing in them are there too, as zeros. */
    public synchronized List<Day> lastDays(int n) {
        LocalDate end = LocalDate.now(clock);
        List<Day> out = new ArrayList<>();
        for (int i = n - 1; i >= 0; i--) {
            String date = end.minusDays(i).toString();
            Day d = days.get(date);
            out.add(d == null ? new Day(date) : d.copy());
        }
        return out;
    }

    private Day today() {
        String date = LocalDate.now(clock).toString();
        Day d = days.computeIfAbsent(date, Day::new);
        String oldest = LocalDate.now(clock).minusDays(KEEP_DAYS - 1).toString();
        days.headMap(oldest).clear();
        return d;
    }

    private void load() {
        if (blobs == null) return;
        try {
            blobs.get(KEY).ifPresent(bytes -> {
                try {
                    List<Day> saved = json.readValue(bytes, new TypeReference<List<Day>>() {});
                    saved.stream().filter(d -> d != null && d.date != null).forEach(d -> days.put(d.date, d));
                } catch (IOException e) {
                    log.warn("Could not read the usage stats; starting empty");
                }
            });
        } catch (StorageException e) {
            log.warn("Could not reach the usage stats: {}", e.getMessage());
        }
    }

    /** Saved every 5 minutes when something changed. */
    @Scheduled(initialDelay = 300_000, fixedDelay = 300_000)
    public void save() {
        byte[] bytes;
        synchronized (this) {
            if (!changed || blobs == null) return;
            try {
                bytes = json.writeValueAsBytes(new ArrayList<>(days.values()));
            } catch (IOException e) {
                return;
            }
            changed = false;
        }
        try {
            blobs.put(KEY, bytes);
        } catch (StorageException e) {
            synchronized (this) {
                changed = true; // try again next time
            }
            log.warn("Could not save the usage stats: {}", e.getMessage());
        }
    }

    @PreDestroy
    public void saveAtShutdown() {
        save();
    }
}
