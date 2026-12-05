package com.mitu.ai.store;

import java.util.Optional;
import java.util.regex.Pattern;

/**
 * Where MiTu keeps what must survive a restart, by key: the search index ({@code mitu-index.json}), the
 * uploaded originals ({@code files/<id>.<type>}), shared chats ({@code shares/<id>.json}) and synced chats
 * ({@code sync/<hash>.json}).
 *
 * <p>On disk by default ({@link DiskBlobs}). When {@code DATABASE_URL} is set, in Postgres ({@link PostgresBlobs}),
 * because a free Render server forgets its disk at every restart and deploy.
 *
 * <p>Every method throws {@link StorageException} when the store can't be reached.
 */
public interface Blobs {

    /** Keys are relative names: letters, digits, dot, dash and underscore, with "/" between parts. */
    Pattern KEY = Pattern.compile("[A-Za-z0-9_-][A-Za-z0-9._-]*(/[A-Za-z0-9_-][A-Za-z0-9._-]*)*");

    /** The saved bytes, or empty when nothing is saved under this key. */
    Optional<byte[]> get(String key);

    boolean exists(String key);

    /** Saves (or replaces) the bytes under this key. */
    void put(String key, byte[] data);

    /** True when something was deleted. */
    boolean delete(String key);

    /** How many keys start with this prefix (a folder like {@code "shares/"}). */
    long count(String prefix);

    /** Drops the oldest entries under the prefix until they take at most {@code maxBytes} together. */
    void trim(String prefix, long maxBytes);

    /** "disk" or "postgres". */
    String kind();

    static String check(String key) {
        if (key == null || !KEY.matcher(key).matches() || key.contains("..")) {
            throw new IllegalArgumentException("Not a storage key: " + key);
        }
        return key;
    }
}
