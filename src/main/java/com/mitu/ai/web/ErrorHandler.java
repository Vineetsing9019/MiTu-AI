package com.mitu.ai.web;

import com.mitu.ai.ai.AiException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.context.request.WebRequest;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.servlet.mvc.method.annotation.ResponseEntityExceptionHandler;

import java.io.IOException;

/**
 * Turns every error into an RFC 7807 "problem details" JSON body ({@code application/problem+json}):
 * {@code type, title, status, detail}, plus {@code message} (a sentence the web page shows as is) and
 * {@code requestId} (to find the log lines). Unexpected errors never leak a stack trace.
 */
@RestControllerAdvice
public class ErrorHandler extends ResponseEntityExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(ErrorHandler.class);

    static ProblemDetail problem(HttpStatusCode status, String message) {
        ProblemDetail p = ProblemDetail.forStatusAndDetail(status, message);
        p.setProperty("message", message);
        String id = MDC.get(RequestIdFilter.MDC_KEY);
        if (id != null) p.setProperty("requestId", id);
        return p;
    }

    @ExceptionHandler(AiException.class)
    public ProblemDetail ai(AiException e) {
        ProblemDetail p = problem(HttpStatus.SERVICE_UNAVAILABLE, e.getMessage());
        p.setTitle("AI unavailable");
        return p;
    }

    @ExceptionHandler(com.mitu.ai.store.StorageException.class)
    public ProblemDetail storage(com.mitu.ai.store.StorageException e) {
        log.warn("Storage unavailable: {}", e.getMessage());
        ProblemDetail p = problem(HttpStatus.SERVICE_UNAVAILABLE, "MiTu can't reach its storage right now. Please try again in a minute.");
        p.setTitle("Storage unavailable");
        return p;
    }

    @ExceptionHandler(IllegalArgumentException.class)
    public ProblemDetail bad(IllegalArgumentException e) {
        ProblemDetail p = problem(HttpStatus.BAD_REQUEST, e.getMessage());
        p.setTitle("Bad request");
        return p;
    }

    @ExceptionHandler(IOException.class)
    public ProblemDetail io(IOException e) {
        ProblemDetail p = problem(HttpStatus.BAD_REQUEST, "Could not read that file. Is it a valid PDF or Word file?");
        p.setTitle("Unreadable file");
        return p;
    }

    /** Anything unexpected: logged with the request id, answered without internals. */
    @ExceptionHandler(Exception.class)
    public ProblemDetail unexpected(Exception e) {
        log.error("Unexpected error", e);
        ProblemDetail p = problem(HttpStatus.INTERNAL_SERVER_ERROR, "Something went wrong on MiTu's side. Please try again.");
        p.setTitle("Server error");
        return p;
    }

    @Override
    protected ResponseEntity<Object> handleMethodArgumentNotValid(MethodArgumentNotValidException ex, HttpHeaders headers,
                                                                  HttpStatusCode status, WebRequest request) {
        String field = ex.getFieldError() == null ? "" : ex.getFieldError().getField();
        String msg = "vote".equals(field) ? "Vote must be up or down." : "Please type a question (up to 2000 characters).";
        return ResponseEntity.badRequest().body(problem(HttpStatus.BAD_REQUEST, msg));
    }

    @Override
    protected ResponseEntity<Object> handleMaxUploadSizeExceededException(MaxUploadSizeExceededException ex, HttpHeaders headers,
                                                                          HttpStatusCode status, WebRequest request) {
        return ResponseEntity.status(HttpStatus.PAYLOAD_TOO_LARGE).body(problem(HttpStatus.PAYLOAD_TOO_LARGE, "That file is too big (20 MB max)."));
    }

    /** Spring's own errors (404, wrong method, bad JSON…) also get a message and request id. */
    @Override
    protected ResponseEntity<Object> createResponseEntity(Object body, HttpHeaders headers, HttpStatusCode status, WebRequest request) {
        if (body instanceof ProblemDetail p) {
            if (p.getProperties() == null || !p.getProperties().containsKey("message")) {
                p.setProperty("message", p.getDetail() != null ? p.getDetail() : "Request failed (" + status.value() + ").");
            }
            String id = MDC.get(RequestIdFilter.MDC_KEY);
            if (id != null) p.setProperty("requestId", id);
        }
        return super.createResponseEntity(body, headers, status, request);
    }
}
