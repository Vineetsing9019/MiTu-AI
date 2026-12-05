package com.mitu.ai.store;

import java.io.IOException;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Stream;

/** Keys are files under one folder ({@code files/x.pdf} is {@code <root>/files/x.pdf}). */
public class DiskBlobs implements Blobs {

    private final Path root;

    public DiskBlobs(Path root) {
        this.root = root.toAbsolutePath();
    }

    private Path path(String key) {
        return root.resolve(Blobs.check(key));
    }

    @Override
    public Optional<byte[]> get(String key) {
        Path p = path(key);
        try {
            return Files.isRegularFile(p) ? Optional.of(Files.readAllBytes(p)) : Optional.empty();
        } catch (IOException e) {
            throw new StorageException("Could not read " + key, e);
        }
    }

    @Override
    public boolean exists(String key) {
        return Files.isRegularFile(path(key));
    }

    /** Written to a temporary file first and then moved into place, so a crash never leaves half a file. */
    @Override
    public void put(String key, byte[] data) {
        Path p = path(key);
        try {
            Files.createDirectories(p.getParent());
            Path tmp = p.resolveSibling(p.getFileName() + "." + UUID.randomUUID() + ".tmp");
            Files.write(tmp, data);
            try {
                Files.move(tmp, p, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            } catch (AtomicMoveNotSupportedException e) {
                Files.move(tmp, p, StandardCopyOption.REPLACE_EXISTING);
            }
        } catch (IOException e) {
            throw new StorageException("Could not save " + key, e);
        }
    }

    @Override
    public boolean delete(String key) {
        try {
            return Files.deleteIfExists(path(key));
        } catch (IOException e) {
            throw new StorageException("Could not delete " + key, e);
        }
    }

    @Override
    public long count(String prefix) {
        return files(prefix).size();
    }

    @Override
    public void trim(String prefix, long maxBytes) {
        List<Path> newestFirst = files(prefix).stream()
                .sorted(Comparator.comparing((Path p) -> attrs(p).lastModifiedTime()).reversed())
                .toList();
        long total = 0;
        for (Path p : newestFirst) {
            total += attrs(p).size();
            if (total > maxBytes) {
                try {
                    Files.deleteIfExists(p);
                } catch (IOException e) {
                    throw new StorageException("Could not delete " + p.getFileName(), e);
                }
            }
        }
    }

    @Override
    public String kind() {
        return "disk";
    }

    /** The finished files in a folder prefix such as {@code "files/"}. */
    private List<Path> files(String prefix) {
        Path dir = root.resolve(Blobs.check(prefix.replaceAll("/+$", "")));
        if (!Files.isDirectory(dir)) return List.of();
        try (Stream<Path> s = Files.list(dir)) {
            return s.filter(Files::isRegularFile).filter(p -> !p.getFileName().toString().endsWith(".tmp")).toList();
        } catch (IOException e) {
            throw new StorageException("Could not list " + prefix, e);
        }
    }

    private static BasicFileAttributes attrs(Path p) {
        try {
            return Files.readAttributes(p, BasicFileAttributes.class);
        } catch (IOException e) {
            throw new StorageException("Could not read " + p.getFileName(), e);
        }
    }
}
