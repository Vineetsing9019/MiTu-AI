package com.mitu.ai.store;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.mitu.ai.rag.Chunk;
import com.mitu.ai.rag.DocumentInfo;
import com.mitu.ai.rag.VectorStore;
import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** The two stores behave the same: on disk, and in a real Postgres started by the test (no Docker needed). */
class StorageTest {

    private static EmbeddedPostgres pg;
    private final ObjectMapper json = new ObjectMapper();

    @BeforeAll
    static void startPostgres() throws IOException {
        pg = EmbeddedPostgres.start();
    }

    @AfterAll
    static void stopPostgres() throws IOException {
        pg.close();
    }

    private static PostgresBlobs postgres() {
        return new PostgresBlobs(pg.getJdbcUrl("postgres", "postgres"));
    }

    private static byte[] b(String s) {
        return s.getBytes(StandardCharsets.UTF_8);
    }

    /** Everything a store must do, run against both. */
    private static void behavesLikeAStore(Blobs s) {
        String tag = "t" + System.nanoTime();
        assertThat(s.get(tag + "/a.json")).isEmpty();
        s.put(tag + "/a.json", b("one"));
        s.put(tag + "/a.json", b("two")); // replaced, not added
        s.put(tag + "/b.json", b("three"));
        assertThat(s.get(tag + "/a.json")).hasValueSatisfying(v -> assertThat(new String(v, StandardCharsets.UTF_8)).isEqualTo("two"));
        assertThat(s.exists(tag + "/b.json")).isTrue();
        assertThat(s.count(tag + "/")).isEqualTo(2);
        assertThat(s.delete(tag + "/b.json")).isTrue();
        assertThat(s.delete(tag + "/b.json")).isFalse();
        assertThat(s.count(tag + "/")).isEqualTo(1);
        assertThatThrownBy(() -> s.put("../outside.json", b("x"))).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> s.get("files/../../etc/passwd")).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void diskStore(@TempDir Path dir) {
        DiskBlobs disk = new DiskBlobs(dir);
        behavesLikeAStore(disk);
        disk.put("files/x.pdf", b("pdf"));
        assertThat(dir.resolve("files/x.pdf")).exists(); // same layout as before: <data>/files/<id>.<type>
    }

    @Test
    void postgresStore() throws Exception {
        PostgresBlobs db = postgres();
        behavesLikeAStore(db);
        assertThat(db.kind()).isEqualTo("postgres");
        // The table is closed to Supabase's public Data API (row level security on, no policies).
        try (Connection c = pg.getPostgresDatabase().getConnection(); Statement st = c.createStatement();
             ResultSet rs = st.executeQuery("select relrowsecurity from pg_class where relname = 'mitu_blobs'")) {
            assertThat(rs.next()).isTrue();
            assertThat(rs.getBoolean(1)).isTrue();
        }
    }

    @Test
    void theOldestEntriesGoFirstWhenOverBudget(@TempDir Path dir) throws Exception {
        for (Blobs s : List.of(new DiskBlobs(dir), postgres())) {
            String p = "trim" + System.nanoTime() + "/";
            s.put(p + "old.pdf", new byte[400]);
            Thread.sleep(30); // a later time stamp
            s.put(p + "mid.pdf", new byte[400]);
            Thread.sleep(30);
            s.put(p + "new.pdf", new byte[400]);
            s.trim(p, 900);
            assertThat(s.exists(p + "old.pdf")).as(s.kind()).isFalse();
            assertThat(s.exists(p + "mid.pdf")).as(s.kind()).isTrue();
            assertThat(s.exists(p + "new.pdf")).as(s.kind()).isTrue();
        }
    }

    @Test
    void aDroppedConnectionIsOpenedAgain() throws Exception {
        PostgresBlobs db = postgres();
        db.put("drop/test.json", b("still here"));
        try (Connection c = pg.getPostgresDatabase().getConnection(); Statement st = c.createStatement()) {
            st.execute("select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'mitu-ai'");
        }
        assertThat(db.get("drop/test.json")).isPresent();
    }

    @Test
    void documentsSurviveARestartInPostgres() {
        PostgresBlobs db = postgres();
        String key = "index-" + System.nanoTime() + ".json";
        VectorStore first = new VectorStore(db, key, json);
        first.add(new DocumentInfo("d1", "cv.pdf", 1, 1, 1, true, "u1", null, "A CV.", List.of("Skills?"), false, "pdf"),
                List.of(new Chunk("d1", "cv.pdf", 1, "Java, Spring Boot and SQL", new float[] {1, 0, 0})));

        VectorStore afterRestart = new VectorStore(postgres(), key, json);
        assertThat(afterRestart.documents("u1")).extracting(DocumentInfo::summary).containsExactly("A CV.");
        assertThat(afterRestart.search("spring boot", new float[] {1, 0, 0}, 3, "u1", 0)).hasSize(1);
        assertThat(afterRestart.saving()).isTrue();
    }

    @Test
    void anUnreachableDatabaseIsNeverOverwrittenWithLess() {
        PostgresBlobs db = postgres();
        String key = "index-" + System.nanoTime() + ".json";
        VectorStore saved = new VectorStore(db, key, json);
        saved.add(new DocumentInfo("d1", "cv.pdf", 1, 1, 1, false), List.of(new Chunk("d1", "cv.pdf", 1, "Java", null)));

        // A start while the database is down: nothing to read, so nothing may be saved over it.
        VectorStore down = new VectorStore(new PostgresBlobs("postgres://postgres:x@127.0.0.1:1/postgres?connectTimeout=2"), key, json);
        assertThat(down.saving()).isFalse();
        down.add(new DocumentInfo("d2", "notes.txt", 1, 1, 2, false), List.of(new Chunk("d2", "notes.txt", 1, "Notes", null)));

        assertThat(new VectorStore(db, key, json).documents()).extracting(DocumentInfo::id).containsExactly("d1");
    }

    @Test
    void databaseAddressesAsTheHostsShowThem() {
        // Supabase's session pooler: the user has a dot, and the password special characters.
        PostgresBlobs.Jdbc j = PostgresBlobs.jdbc("postgresql://postgres.abcd:p@ss/w#rd+1@aws-0-us-west-1.pooler.supabase.com:5432/postgres");
        assertThat(j.url()).isEqualTo("jdbc:postgresql://aws-0-us-west-1.pooler.supabase.com:5432/postgres");
        assertThat(j.props().getProperty("user")).isEqualTo("postgres.abcd");
        assertThat(j.props().getProperty("password")).isEqualTo("p@ss/w#rd+1");
        assertThat(j.props().getProperty("sslmode")).isEqualTo("require");

        // Percent-escaped passwords (as some dashboards show them), no database name, options kept.
        PostgresBlobs.Jdbc k = PostgresBlobs.jdbc("postgres://me:a%40b@db.example.com?sslmode=verify-full");
        assertThat(k.url()).isEqualTo("jdbc:postgresql://db.example.com/postgres?sslmode=verify-full");
        assertThat(k.props().getProperty("password")).isEqualTo("a@b");
        assertThat(k.props().getProperty("sslmode")).isNull(); // the address's own choice wins

        assertThat(PostgresBlobs.jdbc("postgres://me@localhost:5432/mitu").props().getProperty("sslmode")).isEqualTo("prefer");
        assertThat(PostgresBlobs.jdbc("jdbc:postgresql://h/db?user=u").url()).isEqualTo("jdbc:postgresql://h/db?user=u");
        assertThatThrownBy(() -> PostgresBlobs.jdbc("mysql://h/db")).isInstanceOf(IllegalArgumentException.class);
        assertThat(new PostgresBlobs("postgres://u:secret@h:5432/db").where()).isEqualTo("h:5432/db").doesNotContain("secret");
    }

    @Test
    void anEmptyDataFolderStartsEmpty(@TempDir Path dir) throws IOException {
        VectorStore store = new VectorStore(new DiskBlobs(dir), "mitu-index.json", json);
        assertThat(store.documents()).isEmpty();
        assertThat(store.saving()).isTrue();
        assertThat(Files.list(dir)).isEmpty();
    }
}
