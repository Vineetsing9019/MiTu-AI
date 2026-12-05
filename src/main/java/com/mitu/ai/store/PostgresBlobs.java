package com.mitu.ai.store;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Properties;

/**
 * Keys are rows of one table, {@code mitu_blobs(key, data, updated_at)}, made on first use. Any Postgres works
 * (Supabase, Neon, Render); the address comes from {@code DATABASE_URL}.
 *
 * <p>One connection, opened when first needed and opened again if it drops (each call is tried twice).
 * Row level security is switched on with no policies, so a Supabase project's public Data API can't read the
 * table: only the database user MiTu connects as (the table's owner) can.
 */
public class PostgresBlobs implements Blobs {

    static final String TABLE = """
            create table if not exists mitu_blobs (
                key        text primary key,
                data       bytea not null,
                updated_at timestamptz not null default now()
            );
            alter table mitu_blobs enable row level security""";

    /** The JDBC address and its settings (user and password go here, never in the address). */
    record Jdbc(String url, Properties props) {}

    @FunctionalInterface
    private interface Work<T> {
        T run(Connection c) throws SQLException;
    }

    private final Jdbc jdbc;
    private Connection connection;
    private boolean tableMade;

    public PostgresBlobs(String databaseUrl) {
        this.jdbc = jdbc(databaseUrl);
    }

    /**
     * {@code postgres://user:password@host:port/db?options} (what Supabase, Neon and Render show) or a
     * {@code jdbc:postgresql://} address. The password may contain any character: the last "@" ends it.
     */
    static Jdbc jdbc(String databaseUrl) {
        String s = databaseUrl == null ? "" : databaseUrl.trim();
        Properties p = new Properties();
        String url;
        if (s.startsWith("jdbc:postgresql://")) {
            url = s;
        } else if (s.startsWith("postgres://") || s.startsWith("postgresql://")) {
            String rest = s.substring(s.indexOf("://") + 3);
            int at = rest.lastIndexOf('@');
            if (at >= 0) {
                String info = rest.substring(0, at);
                int colon = info.indexOf(':');
                p.setProperty("user", decode(colon < 0 ? info : info.substring(0, colon)));
                if (colon >= 0) p.setProperty("password", decode(info.substring(colon + 1)));
                rest = rest.substring(at + 1);
            }
            if (!rest.contains("/")) rest = rest.replaceFirst("(\\?|$)", "/postgres$1");
            url = "jdbc:postgresql://" + rest;
        } else {
            throw new IllegalArgumentException("DATABASE_URL must start with postgres://, postgresql:// or jdbc:postgresql://");
        }
        String host = url.substring("jdbc:postgresql://".length()).replaceAll("[:/?].*", "");
        boolean local = host.equals("localhost") || host.equals("127.0.0.1");
        if (!url.contains("sslmode=")) p.setProperty("sslmode", local ? "prefer" : "require");
        p.setProperty("prepareThreshold", "0"); // also works behind connection poolers (Supabase's, PgBouncer)
        p.setProperty("connectTimeout", "10");
        p.setProperty("socketTimeout", "120");
        p.setProperty("tcpKeepAlive", "true");
        p.setProperty("ApplicationName", "mitu-ai");
        return new Jdbc(url, p);
    }

    /** %40 style escapes are decoded; a "+" or a lone "%" in a pasted password is kept as it is. */
    static String decode(String s) {
        if (!s.matches("(?s).*%[0-9A-Fa-f]{2}.*")) return s;
        try {
            return URLDecoder.decode(s.replace("+", "%2B"), StandardCharsets.UTF_8);
        } catch (IllegalArgumentException e) {
            return s;
        }
    }

    /** The database's host and name, for the logs (never the user or password). */
    public String where() {
        return jdbc.url().substring("jdbc:postgresql://".length()).replaceAll("\\?.*", "");
    }

    private synchronized <T> T run(Work<T> work) {
        SQLException last = null;
        for (int attempt = 0; attempt < 2; attempt++) {
            try {
                if (connection == null || connection.isClosed()) connection = DriverManager.getConnection(jdbc.url(), jdbc.props());
                if (!tableMade) {
                    try (Statement st = connection.createStatement()) {
                        st.execute(TABLE);
                    }
                    tableMade = true;
                }
                return work.run(connection);
            } catch (SQLException e) {
                last = e;
                close(); // a dropped connection: the second try opens a new one
            }
        }
        throw new StorageException("The database could not be reached: " + last.getMessage(), last);
    }

    private void close() {
        try {
            if (connection != null) connection.close();
        } catch (SQLException ignored) {
            // already broken
        }
        connection = null;
    }

    @Override
    public Optional<byte[]> get(String key) {
        Blobs.check(key);
        return run(c -> {
            try (PreparedStatement st = c.prepareStatement("select data from mitu_blobs where key = ?")) {
                st.setString(1, key);
                try (ResultSet rs = st.executeQuery()) {
                    return rs.next() ? Optional.of(rs.getBytes(1)) : Optional.empty();
                }
            }
        });
    }

    @Override
    public boolean exists(String key) {
        Blobs.check(key);
        return run(c -> {
            try (PreparedStatement st = c.prepareStatement("select 1 from mitu_blobs where key = ?")) {
                st.setString(1, key);
                try (ResultSet rs = st.executeQuery()) {
                    return rs.next();
                }
            }
        });
    }

    @Override
    public void put(String key, byte[] data) {
        Blobs.check(key);
        run(c -> {
            try (PreparedStatement st = c.prepareStatement("""
                    insert into mitu_blobs (key, data, updated_at) values (?, ?, now())
                    on conflict (key) do update set data = excluded.data, updated_at = now()""")) {
                st.setString(1, key);
                st.setBytes(2, data);
                return st.executeUpdate();
            }
        });
    }

    @Override
    public boolean delete(String key) {
        Blobs.check(key);
        return run(c -> {
            try (PreparedStatement st = c.prepareStatement("delete from mitu_blobs where key = ?")) {
                st.setString(1, key);
                return st.executeUpdate() > 0;
            }
        });
    }

    @Override
    public long count(String prefix) {
        return run(c -> {
            try (PreparedStatement st = c.prepareStatement("select count(*) from mitu_blobs where key like ? escape '!'")) {
                st.setString(1, like(prefix));
                try (ResultSet rs = st.executeQuery()) {
                    rs.next();
                    return rs.getLong(1);
                }
            }
        });
    }

    @Override
    public void trim(String prefix, long maxBytes) {
        run(c -> {
            List<String> drop = new ArrayList<>();
            try (PreparedStatement st = c.prepareStatement(
                    "select key, octet_length(data) from mitu_blobs where key like ? escape '!' order by updated_at desc")) {
                st.setString(1, like(prefix));
                try (ResultSet rs = st.executeQuery()) {
                    long total = 0;
                    while (rs.next()) {
                        total += rs.getLong(2);
                        if (total > maxBytes) drop.add(rs.getString(1));
                    }
                }
            }
            if (drop.isEmpty()) return 0;
            try (PreparedStatement st = c.prepareStatement("delete from mitu_blobs where key = any(?)")) {
                st.setArray(1, c.createArrayOf("text", drop.toArray()));
                return st.executeUpdate();
            }
        });
    }

    @Override
    public String kind() {
        return "postgres";
    }

    /** A LIKE pattern for "starts with prefix" ("_" and "%" in the prefix are taken literally). */
    private static String like(String prefix) {
        return prefix.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
    }
}
