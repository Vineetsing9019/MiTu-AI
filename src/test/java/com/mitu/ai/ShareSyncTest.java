package com.mitu.ai;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** Share links (read-only copies, plain text only) and chats synced between devices of one workspace. */
@SpringBootTest(properties = {"mitu.gemini.api-key=", "mitu.data-dir=target/test-data", "mitu.rate-limit.per-minute=1000"})
@AutoConfigureMockMvc
class ShareSyncTest {

    @Autowired
    MockMvc mvc;

    @Autowired
    ObjectMapper json;

    @Test
    void aSharedChatCanBeReadBackAsPlainTextOnly() throws Exception {
        String body = """
                {"title":"My chat","messages":[
                  {"who":"user","text":"What is RAG?"},
                  {"who":"bot","text":"<img src=x onerror=alert(1)> Retrieval-augmented generation","html":"<script>bad()</script>"},
                  {"who":"admin","text":"someone pretending"}]}""";
        String res = mvc.perform(post("/api/share").header("X-Mitu-User", "share-tester-1").contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.url").exists())
                .andReturn().getResponse().getContentAsString();
        String id = json.readTree(res).get("id").asText();
        assertThat(id).matches("[A-Za-z0-9]{12}");

        JsonNode shared = json.readTree(mvc.perform(get("/api/share/" + id)).andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString());
        assertThat(shared.get("title").asText()).isEqualTo("My chat");
        assertThat(shared.get("messages")).hasSize(3);
        // Only "who" and "text" are kept; an unknown speaker counts as the bot; the page escapes the text.
        assertThat(shared.get("messages").get(1).has("html")).isFalse();
        assertThat(shared.get("messages").get(2).get("who").asText()).isEqualTo("bot");
    }

    @Test
    void unknownOrMalformedShareIdsAreNotFound() throws Exception {
        mvc.perform(get("/api/share/AAAAAAAAAAAA")).andExpect(status().isNotFound());
        mvc.perform(get("/api/share/..%2F..%2Fsecret")).andExpect(status().isNotFound());
    }

    @Test
    void anEmptyChatCannotBeShared() throws Exception {
        mvc.perform(post("/api/share").header("X-Mitu-User", "share-tester-2").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"title\":\"x\",\"messages\":[]}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void chatsSyncWithinOneWorkspaceOnly() throws Exception {
        mvc.perform(put("/api/sync").header("X-Mitu-User", "sync-device-aaaa").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"chats\":[{\"id\":\"c1\",\"title\":\"Hello\",\"updated\":5,\"msgs\":[]}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.saved").value(1));
        mvc.perform(get("/api/sync").header("X-Mitu-User", "sync-device-aaaa"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.chats[0].title").value("Hello"));
        // Another workspace sees nothing.
        mvc.perform(get("/api/sync").header("X-Mitu-User", "sync-device-bbbb"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.chats.length()").value(0));
        // No workspace id: refused.
        mvc.perform(get("/api/sync")).andExpect(status().isBadRequest());
    }
}
