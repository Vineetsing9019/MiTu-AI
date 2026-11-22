package com.mitu.ai;

import com.mitu.ai.web.RateLimitFilterAccess;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;

import org.springframework.test.web.servlet.MvcResult;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.not;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(properties = {"mitu.gemini.api-key=", "mitu.data-dir=target/test-data", "mitu.rate-limit.per-minute=1000"})
@AutoConfigureMockMvc
class ApiTest {

    @Autowired
    MockMvc mvc;

    @Test
    void statusShowsOfflineModeAndStyles() throws Exception {
        mvc.perform(get("/api/status"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.name").value("MiTu AI Assistant"))
                .andExpect(jsonPath("$.aiOn").value(false))
                .andExpect(jsonPath("$.styles[0].id").value("ANIME"));
    }

    @Test
    void emptyQuestionIsRefused() throws Exception {
        mvc.perform(post("/api/chat").contentType(MediaType.APPLICATION_JSON).content("{\"question\":\"  \"}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void nonPdfUploadIsRefused() throws Exception {
        mvc.perform(multipart("/api/documents").file(new MockMultipartFile("file", "virus.exe", "application/octet-stream", "hi".getBytes())))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("Please upload a PDF, Word (.docx), .txt or .md file."));
    }

    @Test
    void artWithoutKeyTellsThePageToUseTheOfflineFilter() throws Exception {
        mvc.perform(multipart("/api/art").file(new MockMultipartFile("photo", "me.png", "image/png", new byte[] {1, 2, 3})))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.offline").value(true));
    }

    @Test
    void rateLimiterRefillsOverTime() {
        RateLimitFilterAccess limiter = new RateLimitFilterAccess(2);
        assertThat(limiter.take("ip", 0)).isTrue();
        assertThat(limiter.take("ip", 0)).isTrue();
        assertThat(limiter.take("ip", 0)).isFalse();
        assertThat(limiter.take("ip", 31_000_000_000L)).isTrue(); // 31 s later: one token back
    }

    private static final String ALICE = "alice-0000-1111";
    private static final String BOB = "bob-0000-2222";

    private String upload(String user, String name, String text) throws Exception {
        String body = mvc.perform(multipart("/api/documents")
                        .file(new MockMultipartFile("file", name, "text/plain", text.getBytes()))
                        .header("X-Mitu-User", user))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        return com.jayway.jsonpath.JsonPath.read(body, "$.document.id");
    }

    @Test
    void documentsArePrivateToEachVisitor() throws Exception {
        String id = upload(ALICE, "alice-notes.txt", "Alice's secret project is called Bluebird.");
        mvc.perform(get("/api/documents").header("X-Mitu-User", ALICE))
                .andExpect(jsonPath("$[?(@.id == '" + id + "')]").exists());
        mvc.perform(get("/api/documents").header("X-Mitu-User", BOB))
                .andExpect(jsonPath("$[?(@.id == '" + id + "')]").doesNotExist());
        // Bob can't open or delete it; Alice can open it at a page (the link carries her id as ?u=)
        mvc.perform(get("/api/documents/" + id + "/file").header("X-Mitu-User", BOB)).andExpect(status().isNotFound());
        mvc.perform(delete("/api/documents/" + id).header("X-Mitu-User", BOB)).andExpect(status().isNotFound());
        mvc.perform(get("/api/documents/" + id + "/file").param("u", ALICE))
                .andExpect(status().isOk())
                .andExpect(content().string(containsString("Bluebird")));
        // Bob's questions never see Alice's text
        mvc.perform(post("/api/chat").header("X-Mitu-User", BOB).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"question\":\"What is the secret project called?\",\"sessionId\":\"s\"}"))
                .andExpect(status().isOk())
                .andExpect(content().string(not(containsString("Bluebird"))));
        mvc.perform(delete("/api/documents/" + id).header("X-Mitu-User", ALICE)).andExpect(status().isNoContent());
    }

    @Test
    void uploadingTheSameFileAgainIsMarkedDuplicate() throws Exception {
        upload(ALICE, "faq.md", "# FAQ\nRefunds take 7 days.");
        mvc.perform(multipart("/api/documents").file(new MockMultipartFile("file", "faq.md", "text/markdown", "# FAQ\nRefunds take 7 days.".getBytes()))
                        .header("X-Mitu-User", ALICE))
                .andExpect(jsonPath("$.duplicate").value(true))
                .andExpect(jsonPath("$.document.type").value("md"));
    }

    @Test
    void streamedAnswerEndsWithTheFullReply() throws Exception {
        upload(ALICE, "policy.txt", "Employees get 24 days of paid leave every year.");
        MvcResult started = mvc.perform(post("/api/chat/stream").header("X-Mitu-User", ALICE)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"question\":\"How many days of paid leave?\",\"sessionId\":\"s2\"}"))
                .andExpect(request().asyncStarted())
                .andReturn();
        started.getAsyncResult(10_000);
        String events = started.getResponse().getContentAsString();
        assertThat(started.getResponse().getContentType()).startsWith("text/event-stream");
        assertThat(events).contains("event:done").contains("24 days").contains("\"mode\":\"offline\"");
    }

    @Test
    void errorsAreProblemDetailsWithARequestId() throws Exception {
        mvc.perform(post("/api/chat").contentType(MediaType.APPLICATION_JSON).content("{\"question\":\"\"}").header("X-Request-Id", "test-1234"))
                .andExpect(status().isBadRequest())
                .andExpect(header().string("X-Request-Id", "test-1234"))
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.status").value(400))
                .andExpect(jsonPath("$.title").exists())
                .andExpect(jsonPath("$.message").value("Please type a question (up to 2000 characters)."))
                .andExpect(jsonPath("$.requestId").value("test-1234"));
        mvc.perform(get("/api/nothing-here"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.message").exists())
                .andExpect(header().exists("X-Request-Id"));
    }

    @Test
    void aiCallsReportTheirRateLimitBudget() throws Exception {
        mvc.perform(post("/api/chat").contentType(MediaType.APPLICATION_JSON).content("{\"question\":\"hello\"}"))
                .andExpect(header().string("X-RateLimit-Limit", "1000"))
                .andExpect(header().exists("X-RateLimit-Remaining"));
    }

    @Test
    void feedbackIsCountedInTheLiveStats() throws Exception {
        mvc.perform(post("/api/feedback").contentType(MediaType.APPLICATION_JSON).content("{\"vote\":\"up\",\"mode\":\"ai\"}"))
                .andExpect(status().isNoContent());
        mvc.perform(post("/api/feedback").contentType(MediaType.APPLICATION_JSON).content("{\"vote\":\"maybe\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("Vote must be up or down."));
        mvc.perform(get("/api/stats"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.thumbsUp").value(org.hamcrest.Matchers.greaterThanOrEqualTo(1)))
                .andExpect(jsonPath("$.javaVersion").value(21))
                .andExpect(jsonPath("$.breakerOpen").value(false));
    }

    @Test
    void apiDocsAndHealthAreServed() throws Exception {
        mvc.perform(get("/v3/api-docs"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.info.title").value("MiTu AI API"))
                .andExpect(jsonPath("$.paths['/api/chat/stream']").exists());
        mvc.perform(get("/actuator/health")).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("UP"));
    }
}
