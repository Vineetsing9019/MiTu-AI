package com.mitu.ai.web;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.web.servlet.MockMvc;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** Every response carries the browser security headers; HSTS only when the visit came over https. */
@SpringBootTest(properties = {"mitu.gemini.api-key=", "mitu.data-dir=target/test-data-headers", "mitu.rate-limit.per-minute=1000"})
@AutoConfigureMockMvc
class SecurityHeadersTest {

    @Autowired
    MockMvc mvc;

    @Test
    void everyResponseHasTheSecurityHeaders() throws Exception {
        mvc.perform(get("/api/status"))
                .andExpect(status().isOk())
                .andExpect(header().string("X-Content-Type-Options", "nosniff"))
                .andExpect(header().string("X-Frame-Options", "DENY"))
                .andExpect(header().string("Referrer-Policy", "strict-origin-when-cross-origin"))
                .andExpect(header().string("Content-Security-Policy", SecurityHeadersFilter.CSP));
    }

    @Test
    void plainHttpOnALaptopGetsNoHsts() throws Exception {
        mvc.perform(get("/api/status"))
                .andExpect(header().doesNotExist("Strict-Transport-Security"));
    }

    @Test
    void httpsEndedByTheHostsProxyGetsHsts() throws Exception {
        mvc.perform(get("/api/status").header("X-Forwarded-Proto", "https"))
                .andExpect(header().string("Strict-Transport-Security", SecurityHeadersFilter.HSTS));
    }

    @Test
    void directHttpsGetsHsts() throws Exception {
        mvc.perform(get("/api/status").secure(true))
                .andExpect(header().string("Strict-Transport-Security", SecurityHeadersFilter.HSTS));
    }
}
