package com.mitu.ai.ai;

/** A problem talking to the AI service, with a message safe to show the user. */
public class AiException extends RuntimeException {
    /** HTTP status from the AI service, or 0 when there was none. */
    public final int status;

    public AiException(String message) {
        this(message, 0);
    }

    /** The start of the AI service's own error text (for telling causes apart), or "". */
    public final String detail;

    public AiException(String message, int status) {
        this(message, status, "");
    }

    public AiException(String message, int status, String detail) {
        super(message);
        this.status = status;
        this.detail = detail == null ? "" : detail;
    }
}
