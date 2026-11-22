# Changelog

## 22 Nov 2026: version 2

Privacy, search quality, streaming and production basics.

**Privacy and search**
- Private workspaces: each visitor only sees, searches, opens and deletes their own documents. Before this, every visitor could see every uploaded file.
- Hybrid search: meaning (embeddings) and keywords (BM25), merged with Reciprocal Rank Fusion. A rare word that appears in only one passage, such as an error code or a name, always finds that passage.
- MMR re-ranking, so the AI gets five different relevant passages, not near-copies.
- Batch embeddings (100 passages per call) with retrieval task types, so uploads are much faster.
- Repeated questions reuse a cached embedding.
- Duplicate uploads are found by their SHA-256 fingerprint, so uploading the same file again is instant.
- Scanned PDFs are read with AI OCR (up to 10 pages).
- New file types: .txt and .md. The page now also accepts the Word files the server already supported.

**AI features**
- Answers stream in word by word (Server-Sent Events, on Java 21 virtual threads).
- Every upload gets a two-sentence summary and three tap-to-ask questions.
- Source chips open the original file at the cited page.
- Prompt-injection guard: document and web text is fenced as data, the AI is told never to follow instructions inside it, and a picture is only painted when the visitor asked for one.

**Reliability and production**
- Retries with exponential backoff and jitter, plus a circuit breaker (it opens after 5 outages in a row and stays open for 30 s).
- Swagger UI and OpenAPI docs at `/swagger-ui.html`.
- Spring Boot Actuator health and metrics, plus custom Micrometer metrics.
- Every request has an id, shown in each log line, in the `X-Request-Id` header and in error bodies. API calls are logged with their timing.
- Errors follow RFC 7807 (problem details). AI calls return `X-RateLimit-*` and `Retry-After` headers.
- Java 21 virtual threads for every request.

**On the page**
- Copy an answer, rate it 👍/👎, and export the chat as Markdown.
- An "Under the hood" panel shows live numbers from the server.

**Tests**
- Tests grew from 13 to 42. They include a fake Gemini server for streaming, batching, retries and the circuit breaker, and HTTP-level privacy checks.
- CI publishes a JaCoCo coverage report.

## Earlier

- Chat history, emoji picker, offline messages, Word uploads, Marathi and Hindi replies, voice input, light and dark mode, installable app.
- Anime Art: camera, "Keep my face" mode, and free AI art (Gemini describes the photo, then Pollinations.ai paints it).
- Web answers from Google Search grounding, with Wikipedia and Google News as fallbacks. Pictures drawn in chat.
- First version: RAG over PDFs with page citations, an offline keyword fallback and a rate limiter.
