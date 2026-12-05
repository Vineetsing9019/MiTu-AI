package com.mitu.ai.chat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.mitu.ai.ai.AiException;
import com.mitu.ai.ai.GeminiClient;
import com.mitu.ai.ai.GeminiClient.Turn;
import com.mitu.ai.ai.GeminiProperties;
import com.mitu.ai.ai.NewsClient;
import com.mitu.ai.ai.WikipediaClient;
import com.mitu.ai.rag.Chunk;
import com.mitu.ai.rag.DocumentInfo;
import com.mitu.ai.rag.DocumentService;
import com.mitu.ai.rag.VectorStore;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** Small talk, the answer cache rules, follow-ups, the shorter history, comparing, only-my-documents and quizzes. */
class ChatSmartsTest {

    private final ObjectMapper json = new ObjectMapper();
    private final GeminiClient offlineAi = new GeminiClient(new GeminiProperties("", "m", "e"), json);

    @Test
    void smallTalkIsAnsweredAtOnceButQuestionsAreNot() {
        assertThat(ChatService.smallTalk("hi")).startsWith("Hi!");
        assertThat(ChatService.smallTalk("Hello MiTu!")).startsWith("Hi!");
        assertThat(ChatService.smallTalk("thank you so much 🙏")).startsWith("You're welcome");
        assertThat(ChatService.smallTalk("ok")).startsWith("Great");
        assertThat(ChatService.smallTalk("Good morning")).startsWith("Good morning");
        assertThat(ChatService.smallTalk("namaste")).startsWith("Namaste");
        assertThat(ChatService.smallTalk("bye")).startsWith("Bye");
        assertThat(ChatService.smallTalk("hi, what is Java?")).isNull();
        assertThat(ChatService.smallTalk("thanks, now explain recursion")).isNull();
        assertThat(ChatService.smallTalk("history of Hindi")).isNull();
    }

    @Test
    void smallTalkNeverReachesTheAi() {
        ChatService chat = chat(new VectorStore(null, json));
        List<String> streamed = new ArrayList<>();
        ChatService.Reply r = chat.ask("u1234567", "s", "hello", streamed::add);
        assertThat(r.answer()).startsWith("Hi!");
        assertThat(streamed).containsExactly(r.answer());
    }

    @Test
    void onlyFirstTimelessQuestionsAreCached() {
        assertThat(ChatService.cacheable("What is Java?", List.of())).isTrue();
        assertThat(ChatService.cacheable("What is the date today?", List.of())).isFalse();
        assertThat(ChatService.cacheable("Tell me a joke", List.of())).isFalse();
        assertThat(ChatService.cacheable("latest news in India", List.of())).isFalse();
        assertThat(ChatService.cacheable("What is Java?", List.of(new Turn("user", "hi"), new Turn("model", "Hi!")))).isFalse();
    }

    @Test
    void followUpsAreSearchedWithTheQuestionBefore() {
        List<Turn> past = List.of(new Turn("user", "What is the Pro plan?"), new Turn("model", "It is ..."));
        assertThat(ChatService.searchQuery("What about its price?", past)).isEqualTo("What is the Pro plan? What about its price?");
        assertThat(ChatService.searchQuery("why?", past)).startsWith("What is the Pro plan?");
        assertThat(ChatService.searchQuery("Explain the refund policy for annual customers in detail", past))
                .isEqualTo("Explain the refund policy for annual customers in detail");
        assertThat(ChatService.searchQuery("What about its price?", List.of())).isEqualTo("What about its price?");
        // After small talk there is nothing to follow up.
        assertThat(ChatService.searchQuery("price?", List.of(new Turn("user", "hi"), new Turn("model", "Hi!")))).isEqualTo("price?");
    }

    @Test
    void onlyRecentTurnsGoToTheAiAndLongAnswersAreShortened() {
        List<Turn> past = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            past.add(new Turn("user", "q" + i));
            past.add(new Turn("model", "a".repeat(2000)));
        }
        List<Turn> sent = ChatService.recent(past);
        assertThat(sent).hasSize(ChatService.SEND_TURNS);
        assertThat(sent.get(0).text()).isEqualTo("q5");
        assertThat(sent.get(1).text()).hasSize(ChatService.SEND_ANSWER_CHARS + 2).endsWith(" …");
    }

    @Test
    void comparingFindsTheNamedDocumentsAndSearchesEach() {
        VectorStore store = new VectorStore(null, json);
        store.add(doc("a", "Plan-Basic.pdf"), List.of(new Chunk("a", "Plan-Basic.pdf", 1, "Basic plan costs 100 rupees a month", null)));
        store.add(doc("b", "Plan-Premium.pdf"), List.of(new Chunk("b", "Plan-Premium.pdf", 1, "Premium plan costs 500 rupees a month", null)));
        store.add(doc("c", "Notes.txt"), List.of(new Chunk("c", "Notes.txt", 1, "Unrelated notes", null)));
        ChatService chat = chat(store);
        assertThat(chat.comparedDocuments("Compare basic and premium", "u1234567")).containsExactlyInAnyOrder("a", "b");
        assertThat(chat.comparedDocuments("What is the difference?", "u1234567")).containsExactly("c", "b");
        assertThat(chat.comparedDocuments("What does basic cost?", "u1234567")).isEmpty();
        assertThat(store.searchIn("price", null, 4, "b")).extracting(h -> h.chunk().docId()).containsOnly("b");
    }

    @Test
    void onlyMyDocumentsWithNoDocumentsSaysSo() {
        ChatService.Reply r = chat(new VectorStore(null, json)).ask("u1234567", "s", "What is Java?", null, true);
        assertThat(r.answer()).contains("Only my documents").contains("attach");
    }

    @Test
    void quizKeepsOnlyWellFormedQuestions() throws Exception {
        var raw = json.readTree("""
                {"questions":[
                  {"q":"What does Basic cost?","options":["100","200","300","500"],"answer":0,"why":"Page 1."},
                  {"q":"Bad: 3 options","options":["a","b","c"],"answer":0},
                  {"q":"Bad answer","options":["a","b","c","d"],"answer":7},
                  {"q":"Which is dearer?","options":["Basic","Premium","Both","None"],"answer":1,"why":"500 > 100."}
                ]}""");
        var quiz = ChatService.quizFrom(raw, "Plans.pdf", 5);
        assertThat(quiz.path("doc").asText()).isEqualTo("Plans.pdf");
        assertThat(quiz.path("questions")).hasSize(2);
        assertThat(quiz.path("questions").get(1).path("answer").asInt()).isEqualTo(1);
        assertThatThrownBy(() -> ChatService.quizFrom(json.readTree("{\"questions\":[]}"), "x", 5)).isInstanceOf(AiException.class);
    }

    @Test
    void quizNeedsADocument() {
        assertThatThrownBy(() -> chat(new VectorStore(null, json)).quiz("u1234567", 5))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("Attach a document");
    }

    @Test
    void theLatestDocumentMeansTheNewestUpload() {
        // Found live on 5 Dec: "/summary" ("Summarise my latest document…") summed up an older file that used the same words.
        VectorStore store = new VectorStore(null, json);
        store.add(doc("old", "Staff-Handbook-2026.pdf"), List.of(new Chunk("old", "Staff-Handbook-2026.pdf", 1, "Annual leave is 24 days. Travel claims are paid within 10 working days.", null)));
        store.add(doc("new", "Leave-Policy-2025.pdf"), List.of(new Chunk("new", "Leave-Policy-2025.pdf", 1, "Annual leave is 20 days. Travel claims are paid within 15 working days.", null)));
        ChatService chat = chat(store);
        assertThat(chat.newestDocumentAsked("Summarise my latest document in 5 short bullet points", "u1234567")).isEqualTo("new");
        assertThat(chat.newestDocumentAsked("Make short study notes from my latest document", "u1234567")).isEqualTo("new");
        assertThat(chat.newestDocumentAsked("What does the file I just uploaded say about leave?", "u1234567")).isEqualTo("new");
        assertThat(chat.newestDocumentAsked("How many days of annual leave do I get?", "u1234567")).isNull();
        assertThat(chat.newestDocumentAsked("What is the last date for claims in the handbook?", "u1234567")).isNull();

        // Both files match the words; only the newest one is used (the summary reads it from the start).
        ChatService.Reply summary = chat.ask("u1234567", "s1", "Summarise my latest document: annual leave and travel claims", null, false);
        assertThat(summary.sources()).isNotEmpty().allSatisfy(s -> assertThat(s.docId()).isEqualTo("new"));
        ChatService.Reply fact = chat.ask("u1234567", "s2", "In my newest file, how fast are travel claims paid?", null, false);
        assertThat(fact.sources()).isNotEmpty().allSatisfy(s -> assertThat(s.docId()).isEqualTo("new"));
        // "Compare my two newest documents" still compares both.
        assertThat(chat.comparedDocuments("Compare my two newest documents.", "u1234567")).containsExactly("new", "old");
    }

    @Test
    void theAiIsToldWhichFileIsNewest() {
        assertThat(ChatService.filesLine(List.of())).isEmpty();
        assertThat(ChatService.filesLine(List.of(doc("a", "One.pdf"))))
                .isEqualTo("(Files the user has uploaded, oldest first: One.pdf)\n\n");
        assertThat(ChatService.filesLine(List.of(doc("a", "One.pdf"), doc("b", "Two.pdf"))))
                .isEqualTo("(Files the user has uploaded, oldest first: One.pdf, Two.pdf; the newest is Two.pdf)\n\n");
    }

    private static DocumentInfo doc(String id, String name) {
        return new DocumentInfo(id, name, 1, 1, System.nanoTime(), false, "u1234567", null, null, List.of(), false, "pdf");
    }

    private ChatService chat(VectorStore store) {
        return new ChatService(offlineAi, new DocumentService(offlineAi, store), new WikipediaClient(json), new NewsClient());
    }
}
