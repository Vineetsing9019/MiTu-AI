package com.mitu.ai.stats;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.mitu.ai.store.DiskBlobs;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

class UsageLogTest {

    private final ObjectMapper json = new ObjectMapper();

    private static Clock at(String day) {
        return Clock.fixed(Instant.parse(day + "T10:00:00Z"), ZoneOffset.UTC);
    }

    @Test
    void countsADayAndFillsQuietDaysWithZeros() {
        UsageLog log = new UsageLog(null, json, at("2026-12-05"));
        log.answered("ai", 800, 2400);
        log.answered("general", 300, 900);
        log.answered("web", -1, 3000); // no first-word time (the plain /api/chat endpoint)
        log.rated(true, null);
        log.rated(false, "Too long");
        log.uploaded();

        List<UsageLog.Day> days = log.lastDays(14);
        assertThat(days).hasSize(14);
        assertThat(days.get(0).date).isEqualTo("2026-11-22");
        assertThat(days.get(0).questions).isZero(); // a quiet day is there, as zeros
        UsageLog.Day today = days.get(13);
        assertThat(today.date).isEqualTo("2026-12-05");
        assertThat(today.questions).isEqualTo(3);
        assertThat(today.firstWordMsSum / today.firstWordCount).isEqualTo(550);
        assertThat(today.answerMsSum / today.answerCount).isEqualTo(2100);
        assertThat(today.modes).containsEntry("ai", 1L).containsEntry("general", 1L).containsEntry("web", 1L);
        assertThat(today.up).isEqualTo(1);
        assertThat(today.down).isEqualTo(1);
        assertThat(today.reasons).containsEntry("Too long", 1L);
        assertThat(today.uploads).isEqualTo(1);
    }

    @Test
    void onlyTheReasonChoiceIsKeptNeverTypedWords() {
        assertThat(UsageLog.reasonOf("Not from my document: it quoted page 4 about my salary")).isEqualTo("Not from my document");
        assertThat(UsageLog.reasonOf("my bank details are wrong")).isEqualTo("Other");
        assertThat(UsageLog.reasonOf("")).isEqualTo("No reason given");
        assertThat(UsageLog.reasonOf(null)).isEqualTo("No reason given");
        assertThat(UsageLog.reasonOf("too SLOW")).isEqualTo("Too slow");
    }

    @Test
    void savedNumbersSurviveARestartAndOldDaysAreDropped(@TempDir Path dir) throws Exception {
        UsageLog first = new UsageLog(new DiskBlobs(dir), json, at("2026-11-01"));
        first.answered("ai", 500, 1500);
        first.rated(false, "Wrong answer: the salary on page 2 is mine");
        first.save();
        String saved = Files.readString(dir.resolve("stats/usage.json"), StandardCharsets.UTF_8);
        assertThat(saved).doesNotContain("salary"); // nothing typed is ever saved

        UsageLog later = new UsageLog(new DiskBlobs(dir), json, at("2026-11-03"));
        assertThat(later.lastDays(3).get(0).questions).isEqualTo(1); // 1 Nov, read back

        UsageLog muchLater = new UsageLog(new DiskBlobs(dir), json, at("2026-12-20"));
        muchLater.answered("ai", 400, 1200); // a new day: anything older than 30 days goes
        muchLater.save();
        assertThat(Files.readString(dir.resolve("stats/usage.json"), StandardCharsets.UTF_8)).doesNotContain("2026-11-01");
    }

    @Test
    void anOddModeIsCountedAsUnknown() {
        UsageLog log = new UsageLog(null, json, at("2026-12-05"));
        log.answered("<script>", 1, 1);
        assertThat(log.lastDays(1).get(0).modes).containsOnlyKeys("unknown");
    }
}
