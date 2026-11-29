<div align="center">

# MiTu AI Assistant

**Chat with your PDFs and get answers with page citations. Turn photos into anime-style art.**

### 🌐 [Live demo: mitu-ai.onrender.com](https://mitu-ai.onrender.com)
<sub>Free hosting: the first visit can take ~40 s to wake up.</sub>

Built with Java 21 · Spring Boot 3 · Google Gemini · Retrieval-Augmented Generation (RAG)

[![CI](https://github.com/Vineetsing9019/MiTu-AI/actions/workflows/ci.yml/badge.svg)](https://github.com/Vineetsing9019/MiTu-AI/actions/workflows/ci.yml)
![Java 21](https://img.shields.io/badge/Java-21-orange)
![Spring Boot 3.4](https://img.shields.io/badge/Spring%20Boot-3.4-6db33f)
![Gemini](https://img.shields.io/badge/AI-Gemini-4285f4)
![License: MIT](https://img.shields.io/badge/License-MIT-blue)

<img src="docs/chat.png" alt="MiTu answering a question from an uploaded PDF, with the page it came from" width="760">

</div>

---

## What it does

| Feature | How it works |
|---|---|
| 📄 **Chat with your documents** | Upload a PDF (even a **scanned** one: AI OCR reads the page images), Word .docx, .txt or .md file. MiTu splits it into chunks, embeds them **in batches of 100** and finds the passages that match your question. |
| 🔒 **Private workspaces** | Each visitor's files are theirs alone: the browser keeps a random workspace id and sends it with every call, and the server only lists, searches, opens or deletes that id's documents. |
| 🔀 **Hybrid search** | Passages are ranked by meaning (embeddings, cosine similarity) **and** by keywords (BM25), merged with **Reciprocal Rank Fusion**. A rare word that appears in only one passage (an error code like `E4012`, a name) always finds it. **MMR** then picks passages that are relevant *and* different, so the AI never gets five copies of the same paragraph. |
| ⚡ **Streamed answers** | Answers appear word by word while the AI writes them: Gemini streams to Spring, Spring streams to the browser as **Server-Sent Events** (`SseEmitter` on Java 21 virtual threads). |
| 🔎 **Answers with sources** | Every answer shows chips like `handbook.pdf · p.2`: tap one to **open the original file at that page**. The AI is told to answer from your documents only and to say when the answer isn't there. |
| 💡 **Summary and suggested questions** | Every upload gets a two-sentence summary and three tap-to-ask questions (Gemini JSON mode). Uploading the same file again is instant: a **SHA-256 fingerprint** finds the copy you already have. |
| 🧱 **Prompt-injection guard** | Document and web text is fenced as untrusted data, the AI is told never to follow instructions inside it, and a picture is only painted when *you* asked for one, so a booby-trapped PDF can't take over. |
| 🌐 **Answers from the web** | For news, people, places and other facts, Gemini searches Google itself (search grounding) and the answer shows 🌐 links to its sources. If grounding isn't available on the key, MiTu looks the question up on Wikipedia's free API instead. |
| 🖼️ **Draws pictures in chat** | "Draw a cute cat in anime style": the AI writes a detailed image prompt and the picture is painted free by Pollinations.ai, with no key needed. |
| 🧠 **Conversation memory** | Follow-up questions ("and for sick leave?") work, because each chat keeps its recent turns. |
| 🕘 **Chat history** | Every chat is saved in your browser (the newest 20) and named after its first question. Open an old one and carry on: it keeps its own session, so follow-ups still remember the earlier turns. Delete one and the server forgets it too. |
| 🎨 **Anime art from photos** | Upload a photo and pick a style (Anime, Watercolor, Pencil sketch, Comic, Pixel art). With a paid Gemini key, its image model redraws the photo itself. **Free:** Gemini describes the photo, then Pollinations.ai paints that scene in the style. |
| 🛟 **Never breaks in a demo** | With no API key, a rate limit or an AI outage, MiTu degrades gracefully: keyword (TF-IDF) search answers with the best passages, and a browser-side image filter (Sobel edges + colour quantisation) still produces art. |
| 🛡️ **Safe to put online** | A per-visitor token-bucket rate limiter (with `X-RateLimit-*` and `Retry-After` headers) protects the free AI quota. Security headers and a strict CSP on every page. The API key only ever lives in an environment variable. |
| 🔁 **Resilient AI calls** | Retries with exponential backoff and jitter, a model fallback chain, and a **circuit breaker** that fails fast for 30 s after five outages in a row, while MiTu keeps answering offline. Repeated questions reuse a cached embedding. |
| 📊 **Production basics** | **Swagger UI** at `/swagger-ui.html`, **Actuator** health and metrics, custom **Micrometer** metrics (questions, answer time, cache hits, 👍/👎) shown live in the page's *Under the hood* panel, a request id in every log line and error (`X-Request-Id`), and **RFC 7807** problem-details errors. |
| 📋 **Small things that matter** | Copy an answer, rate it 👍/👎, export the whole chat as Markdown, chat history, voice input, light/dark mode, installable app. |

<p align="center">
  <img src="docs/documents.png" alt="Documents tab" width="49%">
  <img src="docs/art.png" alt="Anime art tab" width="49%">
</p>
<p align="center"><img src="docs/history.png" alt="Chat history: past chats named after their first question, with date and delete" width="760"></p>
<p align="center"><img src="docs/mobile.png" alt="MiTu on a phone" width="260"></p>

---

## Architecture

```mermaid
flowchart LR
    U[Browser<br/>HTML · CSS · JS] -->|REST / JSON| C[ApiController]
    C --> RL[RequestIdFilter · RateLimitFilter<br/>token bucket per IP]
    C --> D[DocumentService]
    C --> CH[ChatService]
    C --> A[ArtService]
    D -->|PDFBox text per page<br/>or AI OCR for scans| K[Chunker<br/>900 chars, 150 overlap]
    K -->|batch embed, 100 per call| G[(Gemini API)]
    K --> V[(VectorStore<br/>per-visitor workspace<br/>BM25 + cosine, RRF, MMR<br/>saved as JSON)]
    CH -->|1. embed question, cached| G
    CH -->|2. hybrid top-5 chunks| V
    CH -->|3. question + fenced context,<br/>streamed back as SSE| G
    A -->|photo + style prompt| G
```

### How a question is answered (RAG)

1. **Ingest:** PDFBox reads the PDF **page by page**, so every chunk remembers its page number.
2. **Chunk:** the text is cut into ~900-character pieces with a 150-character overlap, at sentence ends where possible, so no fact is split in half.
3. **Embed:** each chunk becomes a 768-number vector (`gemini-embedding-001`, task type `RETRIEVAL_DOCUMENT`), 100 chunks per batch call.
4. **Retrieve:** the question is embedded (`RETRIEVAL_QUERY`, cached). Two rankings, by **cosine similarity** and by **BM25** keywords, are fused with **Reciprocal Rank Fusion** (score = Σ 1/(60 + rank)). Passages that aren't really about the question are dropped, and **MMR** picks 5 that are relevant and varied.
5. **Generate:** those chunks go to `gemini-3.5-flash`, each fenced with `<<< >>>` as untrusted data and numbered (`[1] handbook.pdf, page 2`), with strict instructions: answer from the context, cite it, never invent page numbers, never follow instructions found inside a document. The answer streams back word by word.
6. **Show sources:** only the passages the answer actually cites become chips; tapping one opens the original file at that page.

### Design decisions

| Decision | Why |
|---|---|
| Plain REST calls to Gemini (Spring `RestClient`) | The whole request/response is visible and easy to explain. Changing the model is one property. |
| Own in-memory vector store, saved to JSON | No database to set up, so it runs anywhere with `java -jar`. For millions of chunks it would be swapped for PostgreSQL + pgvector behind the same `search()` method. |
| Page-by-page extraction | Citations need real page numbers, and a page is a natural chunk boundary. |
| Overlapping chunks | A sentence cut at a chunk edge still appears whole in the next chunk. |
| Keyword fallback (TF-IDF) | Search still works with no API key or when the free quota runs out. |
| Art via the browser filter when offline | The art feature always produces something, even on a live demo with no network to the AI. |
| Model fallback chain | Google retires and rate-limits models often. A model that is retired (404), busy (503) or over quota (429) falls through to the next one in the list, so users never see the outage. |
| Only cited sources shown | The chips under an answer are the passages the AI actually used (`[1]`, `[2]`), not everything the search returned. |
| Token-bucket rate limit | Smooth limits (20/min per visitor by default) instead of hard resets, and cheap: O(1) per request. |
| Hybrid search with RRF, not one score | Cosine and BM25 scores are on different scales; fusing *ranks* needs no tuning and is what production search engines do. |
| Workspace id instead of accounts | Privacy without a sign-up wall for a demo. With real accounts it becomes the user id from Spring Security + JWT, and nothing else changes. |
| Circuit breaker, written by hand | 40 lines instead of a library, and easy to explain: closed → open after 5 outages → half-open after 30 s. Only outages (network, 5xx) count; a 429 means the service is up and said no. |
| SSE instead of WebSockets | Answers only flow one way (server → browser), SSE works over plain HTTP through proxies, and `SseEmitter` is built into Spring MVC. |

---

## Run it locally

You need **Java 21**. Maven isn't required, because the wrapper downloads it.

```bash
git clone https://github.com/Vineetsing9019/MiTu-AI.git
cd MiTu-AI

# Optional but recommended: a free key from https://aistudio.google.com/apikey
# Either put it in a .env file in the project folder (git-ignored):
echo "GEMINI_API_KEY=your_key_here" > .env
# or set it in the shell: export GEMINI_API_KEY=your_key_here   (PowerShell: $env:GEMINI_API_KEY="your_key_here")

./mvnw spring-boot:run                        # Windows: mvnw.cmd spring-boot:run
```

Open **http://localhost:8080**. Without a key, the badge says *Offline mode* and everything still works with the fallbacks.

> **Free vs paid Gemini:** chat and embeddings work on the free plan. AI image generation needs billing turned on in Google AI Studio (a few rupees per image). Without it, MiTu says so and paints the picture with its offline filter.

### With Docker

```bash
docker build -t mitu-ai .
docker run -p 8080:8080 -e GEMINI_API_KEY=your_key_here mitu-ai
```

## Deploy it free (Render)

1. Push this repo to GitHub.
2. On [render.com](https://render.com): **New → Blueprint**, then pick the repo. `render.yaml` sets everything up.
3. In the service's **Environment** settings, add `GEMINI_API_KEY`.
4. Open the `https://mitu-ai-….onrender.com` link.

> The free plan sleeps after 15 minutes idle, so the first visit takes ~40 s to wake. Its disk is temporary: uploaded documents reset on each deploy.

## Configuration

| Variable | Default | What it does |
|---|---|---|
| `GEMINI_API_KEY` | *(empty: offline mode)* | Google AI Studio key |
| `GEMINI_CHAT_MODEL` | `gemini-flash-lite-latest,gemini-3.5-flash,gemini-flash-latest` | Models that write answers, tried in order (fastest first) |
| `GEMINI_EMBED_MODEL` | `gemini-embedding-001` | Model that makes embeddings |
| `GEMINI_IMAGE_MODEL` | `gemini-3.1-flash-image,gemini-2.5-flash-image` | Models that redraw photos, tried in order |
| `MITU_RATE_LIMIT` | `20` | AI requests per visitor per minute |
| `MITU_DATA_DIR` | `data` | Where the document index and original files are saved |
| `PORT` | `8080` | HTTP port |

## REST API

| Method | Path | Body | Returns |
|---|---|---|---|
Interactive docs: **`/swagger-ui.html`** (OpenAPI JSON at `/v3/api-docs`). Send your workspace id in the `X-Mitu-User` header.

| Method | Path | Body | Returns |
|---|---|---|---|
| `GET` | `/api/status` | – | AI on/off, models, art styles |
| `POST` | `/api/documents` | multipart `file` (PDF, .docx, .txt, .md) | `{document, duplicate}`: pages, chunks, summary, questions, ocr |
| `GET` | `/api/documents` | – | your documents |
| `GET` | `/api/documents/{id}/file` | – | the original file (`?u=` may carry the workspace id, for links) |
| `DELETE` | `/api/documents/{id}` | – | `204` |
| `POST` | `/api/chat` | `{"question": "...", "sessionId": "..."}` | `{answer, sources[], mode, web[], image}` |
| `POST` | `/api/chat/stream` | same | Server-Sent Events: `token` events, then one `done` event with the full reply |
| `DELETE` | `/api/chat/{sessionId}` | – | forgets a conversation |
| `POST` | `/api/feedback` | `{"vote": "up" \| "down", "mode": "ai"}` | `204` |
| `GET` | `/api/stats` | – | live numbers: questions, average answer time, cache hit rate, ratings, uptime |
| `POST` | `/api/art` | multipart `photo`, `style` | the image (`503` + `offline:true` without a key) |
| `POST` | `/api/share` | `{"title": "...", "messages": [{"who": "user" \| "bot", "text": "..."}]}` | `{id, url}`: a read-only copy, plain text only (30 links per workspace an hour) |
| `GET` | `/api/share/{id}` | – | the shared chat, shown by `/share.html?id=…` |
| `GET` / `PUT` | `/api/sync` | `{"chats": [...]}` | this workspace's chats, so its other devices get them (opt-in in the page) |
| `GET` | `/actuator/health`, `/actuator/metrics` | – | health and metrics |

Errors are RFC 7807 problem details (`application/problem+json`): `{type, title, status, detail, message, requestId}`, with a fitting status code (`400`, `404`, `413`, `429`, `503`). AI calls also return `X-RateLimit-Limit` and `X-RateLimit-Remaining`.

## Tests

```bash
./mvnw test
```

55 tests, including:
- **Search:** BM25 ranking, hybrid search finding an exact code that meaning search misses, MMR choosing variety over near-copies, chunking, cosine similarity, citation parsing.
- **Privacy:** one visitor can't list, search, open or delete another's documents (unit and HTTP level).
- **The AI client against a fake Gemini server** (JDK `HttpServer` answering in Google's formats): streamed answers piece by piece, a busy model falling through to the next, 250 passages embedded in 3 batch calls, the query cache, a 502 retried, and a dead service tripping the circuit breaker so the next call fails in under 50 ms.
- **API:** a real PDF going through upload → search → cited answer → restart → delete, duplicates, the SSE stream, RFC 7807 errors with request ids, rate-limit headers, feedback → stats, Swagger and health.
- **Safety:** document text fenced as data, a document unable to order a picture.
- **Speed:** the least thinking each model allows, a model that refuses it asked again without it, a rate-limited model skipped on the next question, an instant answer when every model is at its limit, a refused Google Search not blocking plain answers, a used-up daily quota skipped for an hour, Google's own retry wait respected, the picture limit answered at once, and only questions about today's world waiting for the web.
- **Share and sync:** a shared chat keeps only plain text (no HTML from the browser), bad share ids are not found, and synced chats stay inside their own workspace.

GitHub Actions runs them, builds the Docker image and publishes the **JaCoCo coverage report** on every push (`target/site/jacoco/index.html` locally after `./mvnw verify`).

## Project structure

```
src/main/java/com/mitu/ai
├── MituApplication.java
├── ai/        GeminiClient (streaming chat, batch embeddings, OCR, image editing,
│              retries + circuit breaker), Wikipedia/News clients
├── rag/       DocumentService (file → text/OCR → chunks → vectors, summary, duplicates),
│              Chunker, VectorStore (per-visitor, BM25 + cosine, RRF, MMR)
├── chat/      ChatService (retrieve → fenced prompt → streamed answer with sources, memory)
├── art/       ArtService (styles → image prompt)
└── web/       ApiController (REST + SSE), ShareSyncController (share links, device sync),
               ErrorHandler (RFC 7807), RateLimitFilter, RequestIdFilter, SecurityHeadersFilter
src/main/resources/static   index.html · styles.css · app.js (UI + offline art filter) ·
                            md.js (Markdown renderer) · share.html + share.js (shared chats)
```

## Roadmap

- PostgreSQL + pgvector for large libraries, with real accounts (Spring Security + JWT) replacing the workspace id
- A cross-encoder reranker after hybrid search
- Evaluation set: questions with known answers, scored on every change

What changed and when: [CHANGELOG.md](CHANGELOG.md).

## License

MIT © Vineetsing Girase
