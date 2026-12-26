package com.mitu.ai.web;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;

/**
 * Adds standard browser security headers to every response: no MIME sniffing, no framing
 * (clickjacking), no referrer leaks, and a content security policy that only lets the page
 * load its own scripts, plus images from https sites (links in answers).
 *
 * <p>Over https it also sends HSTS (Strict-Transport-Security), so a browser that has visited once
 * keeps using https for a year and never follows a plain http link to the site. Render ends the TLS
 * connection in front of the app and tells it with {@code X-Forwarded-Proto: https}, so that header
 * counts as https too. A plain http visit on a laptop (localhost) gets no HSTS: the browser would
 * otherwise refuse http://localhost for every other project for a year.
 */
@Component
public class SecurityHeadersFilter extends OncePerRequestFilter {

    static final String CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            + "img-src 'self' data: blob: https:; media-src 'self' blob:; connect-src 'self'; "
            + "font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

    /** One year, and the same for every sub-domain. */
    static final String HSTS = "max-age=31536000; includeSubDomains";

    @Override
    protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain)
            throws ServletException, IOException {
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("X-Frame-Options", "DENY");
        res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
        res.setHeader("Permissions-Policy", "camera=(), microphone=(self), geolocation=()");
        res.setHeader("Content-Security-Policy", CSP);
        if (isHttps(req)) {
            res.setHeader("Strict-Transport-Security", HSTS);
        }
        chain.doFilter(req, res);
    }

    // https straight to the app, or https ended by the host's proxy (Render, Cloudflare ...)
    static boolean isHttps(HttpServletRequest req) {
        return req.isSecure() || "https".equalsIgnoreCase(req.getHeader("X-Forwarded-Proto"));
    }
}
