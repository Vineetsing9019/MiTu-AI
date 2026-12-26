<div align="center">

# MiTu AI Assistant

**Chat with your PDFs, Word and text files, and get answers that cite the page.**

### 🌐 [Live demo: mitu-ai.onrender.com](https://mitu-ai.onrender.com)
<sub>Free hosting: if nobody has visited for a while, the first visit can take about 40 s to wake up.</sub>

Built with Java 21 · Spring Boot 3 · Google Gemini · Retrieval-Augmented Generation (RAG)

[![CI](https://github.com/Vineetsing9019/MiTu-AI/actions/workflows/ci.yml/badge.svg)](https://github.com/Vineetsing9019/MiTu-AI/actions/workflows/ci.yml)
![Java 21](https://img.shields.io/badge/Java-21-orange)
![Spring Boot 3.4](https://img.shields.io/badge/Spring%20Boot-3.4-6db33f)
![Gemini](https://img.shields.io/badge/AI-Gemini-4285f4)
![License: MIT](https://img.shields.io/badge/License-MIT-blue)

<img src="docs/demo.gif" alt="Uploading a staff handbook PDF, asking how fast travel expenses are paid back, and opening the cited page 2 with the quoted lines highlighted" width="760">

<sub>A real recording of the live site: upload a PDF → summary and question ideas → the answer streams in with a citation → tap it and the PDF opens at that page, with the quoted lines highlighted.</sub>

</div>

---

## What it does

| Feature | How it works |
|---|---|
| 📄 **Chat with your documents** | Upload a PDF (even a **scanned** one: AI OCR reads the page images), Word .docx, .txt or .md file. MiTu splits it into chunks, embeds them **in batches of 100** and finds the passages that match your question. |
| ⏱️ **Ask straight after uploading** | The upload returns at once and keyword search works immediately. The summary, question ideas and embeddings are made **in the background** (virtual threads), and the chat fills them in when they're ready. |
| 🖍️ **Answers you can check** | Every answer cites its sources (`[1]`, chips like `handbook.pdf · p.2`). Tap one and the original PDF opens **at that page with the quoted lines highlighted** (pdf.js). If the documents don't contain the answer, MiTu says so instead of guessing. |
| 🔀 **Hybrid search** | Passages are ranked by meaning (embeddings, cosine similarity) **and** by keywords (BM25), merged with **Reciprocal Rank Fusion**. A rare word that appears in only one passage (an error code like `E4012`, a name) always finds it. **MMR** then picks passages that are relevant *and* different. |
| ⚡ **Streamed answers** | Answers appear word by word while the AI writes them: Gemini streams to Spring, Spring streams to the browser as **Server-Sent Events** (`SseEmitter` on Java 21 virtual threads). See [How it's fast](#how-its-fast). |
| 🧠 **Study tools** | `/summary`, `/notes`, `/simple`, `/compare` (your two newest documents side by side) and `/quiz` (5 multiple-choice questions from your document, with a score). Follow-up chips after an answer, conversation memory for "and for sick leave?", and an **Only my documents** switch that keeps answers to your files. |
| 🔒 **Private workspaces** | Each visitor's files are theirs alone: the browser keeps a random workspace id and sends it with every call, and the server only lists, searches, opens or deletes that id's documents. |
| 🌐 **Answers from the web** | For news and facts that change ("who is the current…", "who won…"), Gemini searches Google itself (search grounding) and the answer shows 🌐 links. Without grounding, MiTu reads Wikipedia and Google News in parallel, within 4 seconds. |
| 🧱 **Prompt-injection guard** | Document and web text is fenced as untrusted data, and the AI is told never to follow instructions inside it, so a booby-trapped PDF can't take over. |
| 💾 **Storage that survives restarts** | Documents, share links, synced chats and usage counts go through a small `Blobs` store: a folder on disk by default, or **PostgreSQL** (a free Supabase database works) when `DATABASE_URL` is set. |
| 📈 **Usage and speed page** | [`/stats.html`](https://mitu-ai.onrender.com/stats.html): questions per day, time to the first word vs the whole answer, where answers came from and why answers got a 👎. **Counts only**: questions, answers and typed text are never stored. |
| 🛟 **Never breaks in a demo** | With no API key, a rate limit or an AI outage, MiTu degrades gracefully: keyword search answers with the best passages. A **circuit breaker** fails fast for 30 s after five outages in a row; retries use exponential backoff with jitter and a model fallback chain. |
| 🛡️ **Safe to put online** | A per-visitor token-bucket rate limiter (with `X-RateLimit-*` and `Retry-After` headers) protects the free AI quota. Security headers and a strict CSP on every page, HSTS over https. The API key only ever lives in an environment variable. Dependabot opens a pull request when a library, a GitHub Action or the browser-test driver has a newer version. |
| 📊 **Production basics** | **Swagger UI** at `/swagger-ui.html`, **Actuator** health and metrics, custom **Micrometer** metrics, a request id in every log line and error (`X-Request-Id`), and **RFC 7807** problem-details errors. |
| 📋 **Small things that matter** | Search inside messages, save a chat as Word, PDF or Markdown, share a read-only link, sync chats between devices, read answers aloud (pick the voice and speed), voice input, `?` for keyboard shortcuts, swipe to open chats on a phone, light/dark mode, installable app that opens offline. |

<p align="center"><img src="docs/documents.png" alt="Documents tab" width="760"></p>
<p align="center"><img src="docs/history.png" alt="Chat history: past chats named after their first question, with date and delete" width="760"></p>
<p align="center"><img src="docs/mobile.png" alt="MiTu on a phone" width="260"></p>

---

## How it's fast

Every number here was measured, and the place it came from is given.

| What | Why it helps | Measured |
|---|---|---|
| **The first word streams at once** | The browser shows the answer while Gemini is still writing it. The fastest model (Flash-Lite) goes first, asked for the least "thinking" it allows. | First word on the live site, 29 Nov: "hi" 23 s → 1.6 s, "What is Java?" 32 s → 1.7 s |
| **MiTu's own work is under a millisecond** | Search, prompt building and history trimming happen in memory; the only real wait is Google. Every answer sends a `timing` event that shows this. | Live, 5 Dec: "documents searched @0 ms, asking the AI @0 ms", then Gemini's first word at 0.65–3.1 s (it varies on the free plan) |
| **Small talk skips the AI** | "hi", "thanks" and the like are answered by MiTu itself. | Live, 5 Dec: 0 ms on the server ("small talk, answered at once"); 0.76 s in the browser, almost all of it the round trip from India to the server in the US |
| **Repeated questions come from a cache** | The same first question in a new chat is answered from memory; embeddings of repeated questions are cached too. | Hit rate shown live on `/stats.html` |
| **Ask while it reads** | An upload no longer waits for the summary and embeddings (see above). | Live, 5 Dec: a 2-page PDF could be asked about after 1.1 s (from India, upload included); its summary and vectors followed at 4.3 s |
| **The app opens from the device** | A service worker keeps the page, styles and scripts (stale-while-revalidate), and HTML, CSS, JS and JSON are sent gzip-compressed. | Repeat visits open with no network wait, even offline |
| **The server starts faster** | The jar is unpacked, and a **Class Data Sharing** archive made during the Docker build lets Java map Spring's classes instead of loading and checking each one again. | Render's free server, ready to answer: **62.2 s → about 40 s** (38.1 s and 42.7 s on the first two starts with the archive; the shared CPU varies). CI starts the image in 512 MB and fails if the archive isn't used; `/api/stats` reports `"cds": "on"` |
| **The first visitor after a restart doesn't wait for a cold server** | Once the server is up, it reads a small PDF and sends itself a "hi" in the background ([`Warmup`](src/main/java/com/mitu/ai/web/Warmup.java)): classes load and code warms before anyone asks. Its "hi" is small talk (no AI call), in a workspace that isn't counted, and nothing is kept. | Fresh server on a laptop: first chat request 509 ms → 43 ms, first PDF upload 1,547 ms → 180 ms. On Render's free CPU the cold cost was about +1 s on the first question and 5–6 s on the first upload (0.7 s for the next) |
| **Waiting costs nothing** | Java 21 virtual threads: a request waiting for Gemini doesn't hold an operating-system thread. | Load test below |

### Load test

[`tests/load/load.mjs`](tests/load/load.mjs) measures MiTu itself, with no AI key so Gemini isn't part of the numbers. Run on a laptop (Ryzen AI 5 330), with the client on the same machine, 10 s per row:

| What | At once | Requests/s | p50 | p95 | p99 | Errors |
|---|---:|---:|---:|---:|---:|---:|
| Chat page (GET /, gzip) | 1 | 1,552 | 0.6 ms | 1.0 ms | 1.4 ms | 0 |
| Chat page (GET /, gzip) | 20 | 8,258 | 2.2 ms | 3.8 ms | 7.0 ms | 0 |
| Status (GET /api/status) | 20 | 14,398 | 1.3 ms | 2.1 ms | 4.1 ms | 0 |
| Document list (GET /api/documents) | 20 | 13,712 | 1.3 ms | 2.3 ms | 4.0 ms | 0 |
| Question answered from a document, no AI (POST /api/chat) | 1 | 2,383 | 0.4 ms | 0.6 ms | 1.1 ms | 0 |
| Question answered from a document, no AI (POST /api/chat) | 20 | 11,723 | 1.5 ms | 2.7 ms | 4.6 ms | 0 |
| Question answered from a document, no AI (POST /api/chat) | 50 | 11,294 | 4.1 ms | 6.4 ms | 10 ms | 0 |

```bash
MITU_RATE_LIMIT=1000000 GEMINI_API_KEY= java -jar target/mitu-ai-1.0.0.jar   # the rate limit off, for the test only
node tests/load/load.mjs http://127.0.0.1:8080 10 1,20,50
```

The free Render server has a small share of one CPU, so it is far slower than a laptop; with real AI answers, Gemini's few seconds dominate anyway.

---

## Architecture

```mermaid
flowchart LR
    U[Browser<br/>HTML · CSS · JS<br/>service worker] -->|REST, SSE| F[Filters<br/>request id · rate limit<br/>security headers]
    F --> C[ApiController<br/>ShareSyncController]
    C --> D[DocumentService]
    C --> CH[ChatService]
    C --> S["UsageLog · Startup<br/>(/api/stats)"]
    D -->|PDFBox text per page<br/>or AI OCR for scans| K[Chunker<br/>900 chars, 150 overlap]
    D -.->|background, virtual threads:<br/>summary + batch embeddings| G[(Gemini API)]
    K --> V[VectorStore<br/>per-visitor workspace<br/>BM25 + cosine, RRF, MMR]
    CH -->|1. embed question, cached| G
    CH -->|2. hybrid top-5 passages| V
    CH -->|3. question + fenced context,<br/>streamed back as SSE| G
    V --> B[(Blobs<br/>disk folder or PostgreSQL)]
    D --> B
    S --> B
```

### How a question is answered (RAG)

```mermaid
flowchart LR
    P[Upload a PDF] --> T[Read text<br/>page by page<br/>PDFBox or AI OCR]
    T --> CK[Chunk<br/>~900 chars, 150 overlap<br/>each keeps its page]
    CK --> E[Embed<br/>gemini-embedding-001<br/>batches of 100]
    E --> VS[(Vector store<br/>per workspace)]
    Q[Question] --> QE[Embed the question]
    QE --> R[Retrieve top 5<br/>cosine + BM25, RRF, MMR]
    VS --> R
    R --> G[Gemini answers from<br/>the fenced passages]
    G --> A["Streamed answer with<br/>page citations [1] file · p.2"]
```

1. **Ingest:** PDFBox reads the PDF **page by page**, so every chunk remembers its page number. Scanned pages are read by Gemini's OCR.
2. **Chunk:** the text is cut into ~900-character pieces with a 150-character overlap, at sentence ends where possible, so no fact is split in half.
3. **Embed (in the background):** each chunk becomes a 768-number vector (`gemini-embedding-001`, task type `RETRIEVAL_DOCUMENT`), 100 chunks per batch call. Until then, keyword search answers.
4. **Retrieve:** the question is embedded (`RETRIEVAL_QUERY`, cached). Two rankings, by **cosine similarity** and by **BM25** keywords, are fused with **Reciprocal Rank Fusion** (score = Σ 1/(60 + rank)). Passages that aren't really about the question are dropped, and **MMR** picks 5 that are relevant and varied.
5. **Generate:** those chunks go to Gemini (Flash-Lite first, the fastest), each fenced with `<<< >>>` as untrusted data and numbered (`[1] handbook.pdf, page 2`), with strict instructions: answer from the context, cite it, never invent page numbers, never follow instructions found inside a document, and say so when the answer isn't there. The answer streams back word by word.
6. **Show sources:** only the passages the answer actually cites become chips; tapping one opens the original file at that page with the quote highlighted.

### Design decisions

| Decision | Why |
|---|---|
| Plain REST calls to Gemini (Spring `RestClient`) | The whole request/response is visible and easy to explain. Changing the model is one property. |
| Own in-memory vector store, saved through `Blobs` | Search stays in memory (fast, no extension needed); saving goes to a folder or to one Postgres table (`key`, `bytea`), chosen by `DATABASE_URL`. For millions of chunks it would move to pgvector behind the same `search()` method. |
| Background reading after upload | Users ask about a file seconds after choosing it; making them wait for a summary and embeddings wasted that time. A document is saved first (searchable by keywords), then upgraded when the vectors arrive; a restart halfway finishes the job. |
| Class Data Sharing in the Docker image | Render's free server has a fraction of a CPU, so loading and verifying Spring's classes was most of the start time. The archive is recorded with a fixed heap so it matches the 512 MB server (an archive is ignored when the compressed-pointer setting differs). |
| Page-by-page extraction | Citations need real page numbers, and a page is a natural chunk boundary. |
| Hybrid search with RRF, not one score | Cosine and BM25 scores are on different scales; fusing *ranks* needs no tuning and is what production search engines do. |
| Model fallback chain | Google retires and rate-limits models often. A model that is retired (404), busy (503) or over quota (429) falls through to the next one, so users never see the outage. |
| Circuit breaker, written by hand | 40 lines instead of a library, and easy to explain: closed → open after 5 outages → half-open after 30 s. Only outages (network, 5xx) count; a 429 means the service is up and said no. |
| Token-bucket rate limit | Smooth limits (20/min per visitor by default) instead of hard resets, and cheap: O(1) per request. |
| SSE instead of WebSockets | Answers only flow one way (server → browser), SSE works over plain HTTP through proxies, and `SseEmitter` is built into Spring MVC. |
| Workspace id instead of accounts | Privacy without a sign-up wall for a demo. With real accounts it becomes the user id from Spring Security + JWT, and nothing else changes. |
| Usage counts, not logs | The stats page needs numbers per day, not what people asked. A 👎 keeps only the reason picked from a list. |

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

> **Free Gemini plan:** chat, embeddings and OCR of scanned PDFs all work on the free plan.

### With Docker

```bash
docker build -t mitu-ai .
docker run -p 8080:8080 -e GEMINI_API_KEY=your_key_here mitu-ai
```

## Deploy it free (Render)

1. Push this repo to GitHub.
2. On [render.com](https://render.com): **New → Blueprint**, then pick the repo. `render.yaml` sets everything up.
3. In the service's **Environment** settings, add `GEMINI_API_KEY`.
4. Optional, to keep documents across deploys: create a free [Supabase](https://supabase.com) project, copy its **Session pooler** connection string (Render needs IPv4) and add it as `DATABASE_URL`. MiTu creates its one table itself, and `/api/status` then shows `"storage": "postgres"`.
5. Open the `https://mitu-ai-….onrender.com` link.

> The free plan sleeps after 15 minutes idle and the first visit wakes it in about 40 seconds (the *Keep the demo awake* workflow can be run by hand to wake it before a demo). Without `DATABASE_URL`, its disk is temporary: documents and usage counts reset on each deploy.

## Configuration

| Variable | Default | What it does |
|---|---|---|
| `GEMINI_API_KEY` | *(empty: offline mode)* | Google AI Studio key |
| `GEMINI_CHAT_MODEL` | `gemini-flash-lite-latest,gemini-3.5-flash,gemini-flash-latest` | Models that write answers, tried in order (fastest first) |
| `GEMINI_EMBED_MODEL` | `gemini-embedding-001` | Model that makes embeddings |
| `DATABASE_URL` | *(empty: save to disk)* | Postgres connection string (`postgresql://user:password@host:5432/db`); SSL is required unless the host is localhost or the URL sets `sslmode` |
| `MITU_DATA_DIR` | `data` | Folder for documents and counts when there is no database |
| `MITU_RATE_LIMIT` | `20` | AI requests per visitor per minute |
| `PORT` | `8080` | HTTP port |

**Limits:** files up to 20 MB; 25 documents per workspace; one file up to about 1,500 pages. The server keeps 20,000 passages in all and 150 MB of original files, dropping the oldest first when full.

## REST API

Interactive docs: **`/swagger-ui.html`** (OpenAPI JSON at `/v3/api-docs`). Send your workspace id in the `X-Mitu-User` header.

| Method | Path | Body | Returns |
|---|---|---|---|
| `GET` | `/api/status` | – | AI on/off, the model that answers, storage (`disk` or `postgres`) |
| `POST` | `/api/documents` | multipart `file` (PDF, .docx, .txt, .md) | `{document, duplicate}`: pages, chunks, `pending` while the summary and vectors are being made |
| `GET` | `/api/documents` | – | your documents (summary and question ideas once ready) |
| `GET` | `/api/documents/{id}/file` | – | the original file (`?u=` may carry the workspace id, for links) |
| `DELETE` | `/api/documents/{id}` | – | `204` |
| `POST` | `/api/chat` | `{"question": "...", "sessionId": "...", "docsOnly": false}` | `{answer, sources[], mode, web[]}` |
| `POST` | `/api/chat/stream` | same | Server-Sent Events: `token` events, a `timing` event, then one `done` event with the full reply |
| `POST` | `/api/quiz` | `{"count": 5}` | multiple-choice questions from your documents |
| `DELETE` | `/api/chat/{sessionId}` | – | forgets a conversation |
| `POST` | `/api/feedback` | `{"vote": "up" \| "down", "mode": "ai", "reason": "Too long"}` | `204` (only a reason from the list is counted) |
| `GET` | `/api/stats` | – | live numbers: 14 days of counts, first-word and answer times, cache hit rate, ratings, start time, CDS, storage |
| `POST` | `/api/share` | `{"title": "...", "messages": [{"who": "user" \| "bot", "text": "..."}]}` | `{id, url}`: a read-only copy, plain text only (30 links per workspace an hour) |
| `GET` | `/api/share/{id}` | – | the shared chat, shown by `/share.html?id=…` |
| `GET` / `PUT` | `/api/sync` | `{"chats": [...]}` | this workspace's chats, so its other devices get them (opt-in in the page) |
| `GET` | `/actuator/health`, `/actuator/metrics` | – | health and metrics |

Errors are RFC 7807 problem details (`application/problem+json`): `{type, title, status, detail, message, requestId}`, with a fitting status code (`400`, `404`, `413`, `429`, `503`). AI calls also return `X-RateLimit-Limit` and `X-RateLimit-Remaining`.

## Tests

```bash
./mvnw verify                 # 83 Java tests + the JaCoCo coverage report
./mvnw -DskipTests package && sh tests/ui/run.sh    # 125 browser checks in Chrome (Node 20+)
```

**83 Java tests (JUnit 5, AssertJ, MockMvc)**, including:
- **Search:** BM25 ranking, hybrid search finding an exact code that meaning search misses, MMR choosing variety over near-copies, chunking, cosine similarity, citation parsing.
- **The AI client against a fake Gemini server** (JDK `HttpServer` answering in Google's formats): streamed answers piece by piece, a busy model falling through to the next, 250 passages embedded in 3 batch calls, the query cache, a 502 retried, and a dead service tripping the circuit breaker so the next call fails in under 50 ms.
- **Background reading:** searchable at once with the summary and vectors arriving later, a document deleted or replaced while it is being read, no AI key, a restart halfway.
- **Storage, disk and a real PostgreSQL** (embedded, no Docker needed): both stores behave alike, row-level security on, the oldest files trimmed, a dropped connection, documents surviving a restart, and an unreachable database never overwritten with an empty index.
- **API and privacy:** a real PDF through upload → search → cited answer → restart → delete; one visitor can't list, search, open or delete another's documents; the SSE stream; RFC 7807 errors with request ids; rate-limit headers; usage counts that keep no typed text.
- **Speed and safety:** the least thinking each model allows, a rate-limited model skipped on the next question, a used-up daily quota skipped for an hour, only questions about today's world waiting for the web, document text fenced as data.

**125 browser checks** ([`tests/ui`](tests/ui), puppeteer-core in real Chrome) against the built jar: the chat (56, among them answers that keep coming in their own chat while you start another), the extras (29), the stats page (28, light, dark and phone) and upload-then-ask against a deliberately slow fake Gemini (12). Only the AI's answer stream is mocked; uploads, share, sync and files hit the real server.

**GitHub Actions** runs on every push: build and tests with the coverage report, the Docker image, a check that the image starts in 512 MB **and uses its CDS archive**, and the browser tests (screenshots kept as an artifact). Failing tests are named in the run's annotations.

## Project structure

```
src/main/java/com/mitu/ai
├── MituApplication.java
├── ai/        GeminiClient (streaming chat, batch embeddings, OCR, retries + circuit breaker),
│              AiWarmup, Wikipedia/News clients, Trace (the timing event)
├── rag/       DocumentService (file → text/OCR → chunks, background summary and vectors, limits),
│              Chunker, VectorStore (per-visitor, BM25 + cosine, RRF, MMR)
├── chat/      ChatService (retrieve → fenced prompt → streamed answer with sources, memory, quiz)
├── store/     Blobs, DiskBlobs, PostgresBlobs (plain JDBC), StorageConfig
├── stats/     UsageLog (counts per day), Startup (ready time, CDS)
└── web/       ApiController (REST + SSE), ShareSyncController (share links, device sync),
               ErrorHandler (RFC 7807), RateLimitFilter, RequestIdFilter, SecurityHeadersFilter,
               Warmup (warms the server right after it starts)
src/main/resources/static   index.html · styles.css · app.js · extras.js · md.js (Markdown) ·
                            viewer.html (pdf.js, highlights) · stats.html · share.html · sw.js
tests/ui                    browser tests (run.sh starts the servers)
tests/load                  load test
```

## Roadmap

- pgvector for large libraries, with real accounts (Spring Security + JWT) replacing the workspace id
- A cross-encoder reranker after hybrid search
- Evaluation set: questions with known answers, scored on every change

What changed and when: [CHANGELOG.md](CHANGELOG.md).

## License

MIT © Vineetsing Girase
