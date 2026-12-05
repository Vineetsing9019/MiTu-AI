package com.mitu.ai.store;

/** The disk or the database could not be read or written. */
public class StorageException extends RuntimeException {

    public StorageException(String message, Throwable cause) {
        super(message, cause);
    }
}
