# Changelog

## 5 Dec 2026 (evening): fixes from a full test of the live site

A test of every feature on mitu-ai.onrender.com in real Chrome, with the real AI and nothing mocked (desktop
and a 390 px phone), passed 50 of 54 checks. It found three real bugs, fixed here:
- **A 👎 reason was also sent as a question.** The reason buttons share the question chips' look, so tapping
  "Too long" asked "Too long" in the chat. Chips in a sheet are now choices only.
- **An answer could land in the wrong chat.** Starting a new chat while an answer was coming left the new
  chat on Stop (Enter did nothing), and the answer was then saved into the new chat. Now each answer belongs
  to the chat it was asked in: it keeps coming there in the background, the chat you open can be used at
  once, and going back shows it still being written. Deleting a chat stops its answer.
- **`/summary` and `/notes` could pick an older file.** "My latest document" now means the newest upload
  only (read from the start for a summary or notes), and the AI is told which file is newest.

The remaining failure was the test's own: not all of its taps on the quiz answers landed. Run again, all five
answers registered and the score showed. After the fixes went live, the same test passed 60 of 60.

**No cold server for the first visitor.** The same test showed the first question after a restart about
1 s slower than the rest, and the first upload 5-6 s against 0.7 s for the next: code running for the first
time on Render's small CPU. Once the server is up, MiTu now reads a small PDF and sends itself a "hi" in the
background (`Warmup`; small talk, so no AI call, in a workspace that isn't counted, nothing kept). On a fresh
local server: first chat request 509 ms → 43 ms, first PDF upload 1,547 ms → 180 ms.

Tests: 83 Java tests and 125 browser checks (new ones for each bug, and a real-server test of the warm-up).

## 5 Dec 2026: faster, smarter, kept, measured

**Faster**
- Small talk ("hi", "thanks") is answered by MiTu itself: 0 ms on the server.
- The same first question in a new chat comes from an answer cache; only the recent turns of a chat are
  sent to the AI.
- A service worker keeps the app shell on the device (opens at once, even offline); HTML, CSS, JS and JSON
  are gzip-compressed. (Compressed only: the files are not minified.)
- An upload can be asked about straight away: keyword search works at once, and the summary, question ideas
  and embeddings are made in the background. Live: a 2-page PDF was ready to ask after 1.1 s, its summary
  at 4.3 s. A restart halfway through finishes the job.
- Server start on Render's free plan: 62.2 s → about 40 s (38.1 s and 42.7 s on the first two starts). The jar is unpacked and a Class Data Sharing archive
  is recorded in the Docker image. The first version of the archive was silently ignored on Render (it was
  recorded with a 75% heap of a big build machine, which turns compressed pointers off); it is now recorded
  with a fixed heap, checked with `-Xshare:on`, and CI fails if the image starts without it.

**Smarter**
- Follow-up chips after an answer; an **Only my documents** switch; a plain "not in your documents" instead
  of a guess.
- Quick commands: `/summary`, `/notes`, `/simple`, `/compare` (the two newest documents), `/quiz` (5
  multiple-choice questions with a score), `/help`.
- A citation opens the PDF at its page with the quoted lines highlighted (pdf.js viewer).

**Nicer chat**
- Search inside messages, save a chat as Word (a `.doc` file Word opens), `?` for keyboard shortcuts, read
  aloud with a chosen voice and speed and a pause/stop bar, phone swipes and room for the keyboard.

**Kept and measured**
- Storage goes through a small `Blobs` store: a folder on disk, or PostgreSQL when `DATABASE_URL` is set
  (one table, row-level security on, plain JDBC; a free Supabase project works). Documents, share links,
  synced chats and usage counts survive restarts and deploys. A database that can't be reached is never
  overwritten with an empty index.
- New limits: 25 documents per workspace, one file up to about 1,500 pages, 20,000 passages and 150 MB of
  original files on the server (the oldest go first).
- `/stats.html`: questions per day, first word vs whole answer, where answers came from and why answers got
  a 👎, with hover, tap and keyboard tooltips and a table view. Counts only: a 👎 keeps just the reason
  picked from a list, and the sheet no longer has a text box (nothing typed was ever kept).
- Tests: 79 Java tests (embedded PostgreSQL among them) and 117 browser checks in real Chrome
  (`tests/ui/run.sh`), both in CI; a load test (`tests/load/load.mjs`): 11,000–14,000 requests a second
  on a laptop with 20 at once, no errors.
- README: a demo GIF recorded on the live site, the architecture, and "How it's fast" with measured numbers.

## 29 Nov 2026: just the chat assistant

The picture features are gone. They relied on free picture services whose results weren't good enough,
and MiTu is better as a focused, fast document and chat assistant.

- Removed: the Anime Art tab (styles, camera, offline filter), drawing pictures in chat, `POST /api/art`,
  `ArtService`, the free picture client and the image-model setting (`GEMINI_IMAGE_MODEL`).
- Asked to draw, MiTu now says it doesn't make pictures and offers a vivid description, or a ready prompt
  for an image tool. Pasting a photo into the chat says MiTu reads documents.
- The "Draw" starter card is now "Code help" (a Java program, explained).
- Scanned PDFs are still read with Gemini's OCR (that was never part of the art feature).
- The first question after a restart is quicker: the server opens its connection to Google as soon as it
  starts, and keeps it open every 4 minutes (it lists one model, so no answer quota is used).

## 29 Nov 2026: faster answers

Live answers took 5 to 32 seconds before the first word, and the first word came only just before the
last. The causes, and the fixes:

- **Less thinking.** Newer Gemini models think before they write. Chat answers now ask for the least
  thinking each model allows (`thinkingLevel: minimal` on Gemini 3 and later, `thinkingBudget: 0` on 2.5
  Flash). A model that refuses the setting is asked again without it, and remembered.
- **The web only when it's needed.** Every question used to try Google Search first (refused on the free
  key, then retried every 10 minutes and after every restart) and then wait for Wikipedia, one request
  after another. Now only questions about today's world (news, "current…", "who won…") use the web, never
  when your documents answer the question. The lookups run in parallel with the document search, have a
  2.5-second limit, and are cached for 10 minutes. A refused Google Search stays off for 6 hours.
- **No second wait on a failed model.** A model that is rate-limited (429), busy (503) or gone (404) is
  skipped for a while, so the next question goes straight to one that works.
- **Connections are reused.** One shared HTTP/2 client for Gemini, Wikipedia and Google News, instead of a
  new connection and TLS handshake for almost every request. Wikipedia and News wait at most 4 s (was 8 s).
- **Where the time went.** Each answer sends a `timing` event (first word, total, each step) and logs one
  line, so a slow answer shows its cause. In the page it is kept in `window.mituTiming`.
- **No long hangs at the free limit.** When every model has just said "limit reached" (429), MiTu answers at
  once ("ask again in about a minute") instead of waiting; Google once held such a request for 100 seconds.
  Google must also start a streamed answer within 25 s (was 120 s), or the next model gets a turn.
- **A refused Google Search no longer blocks the model.** Search, plain answers and pictures have separate
  cooldowns: on the free key Search is refused (429) while plain answers still work, and that refusal used
  to cool every model down for a minute. A used-up *daily* quota ("PerDay" in Google's error) is skipped for
  an hour instead of being retried every minute. Web lookups get 4 s (Wikipedia and News took about 3 s from Render).
- **No more one-minute wake-ups.** Render's free plan sleeps after 15 minutes without visitors; a GitHub
  Actions job (`.github/workflows/keep-awake.yml`) now pings `/api/status` every 10 minutes so the demo stays
  awake (one always-on service fits in Render's 750 free hours a month).
- **The fastest model first.** Gemini Flash-Lite starts answering in about half a second and has the biggest
  free quota, so it now answers first; the bigger models take over when it is busy (`GEMINI_CHAT_MODEL` changes the order).
- **Waits as long as Google says.** A rate-limited model is skipped for the time in Google's own `retryDelay`,
  or an hour when the quota name says "PerDay". The error used to be cut at 500 characters, before those parts.
- **Pictures at the free limit.** The free picture service allows one picture every 45 seconds. MiTu used to
  try 3 times anyway (about 10 s lost, each failing) and describe the photo with Gemini first; now it says
  "Ready again in about N s" at once, and describes nothing until the service is ready.
- The message when the AI fails no longer says "Add a Gemini API key" when the key works and is only
  rate-limited.
- Offline answers appear in about a third of a second instead of a full second.

Measured on the live site (same questions, first word): "hi" 23 s → 1.6 s; "What is Java?" 32 s → 1.7 s;
"Write a Java program…" 5 s → 1.2 s.

## 29 Nov 2026: version 3, a professional chat

A redesign of the chat, plus share links and syncing between devices.

**Cleaner**
- The header says just "Online" (the model's name is in the tooltip). The emoji picker is gone. Attach a file, Speak and "Read answers aloud" sit behind one **+** button.
- A short placeholder ("Ask MiTu anything…"). A toolbar (Chats, New chat, Export) replaces the underlined links. One line-icon set (SVG) replaces emoji on buttons, tabs and the theme switch.
- Labels under answers only when they add something (web search, offline answer, picture). Times as a small divider after a 5-minute gap, not under every message.
- A styled confirm box replaces the browser's `confirm()`. Short toasts replace "fake" bot messages.

**Layout**
- The chat fills the screen, with the box fixed at the bottom. Chats sit in a side panel on a wide screen and a slide-in drawer on a phone, grouped into Pinned, Today, Yesterday, Last 7 days and Older.
- A first screen with a greeting and four starter cards. MiTu's avatar beside answers. Messages fade in.

**Answers**
- Formatted while they stream (lists, bold, code), with a caret. Progress steps while you wait ("Searching your documents…"), and a "waking up" countdown when the free server is asleep.
- Regenerate the last answer. Edit a question and send it again. Three follow-up chips under the newest answer.
- Inline citations: "[1]" in the text links to the source page. Tables, quotes and coloured code.
- Copy, Listen, 👍/👎 and Regenerate as icons that appear on hover (always visible on phones).

**Files and keys**
- A file chip above the box with real upload progress, then "Ready". Fixes the saved chat keeping "Reading…" for files attached in the chat.
- Paste a picture to turn it into anime art, or paste a document to attach it.
- Ctrl+K (⌘K) for a new chat, "/" to jump to the box.

**Chats**
- Rename and pin chats (pinned chats are never trimmed). Save a chat as PDF, as well as Markdown.
- **Share link** (`POST /api/share`, `/share.html`): a read-only copy, stored as plain text only.
- **Use on another device**: an opt-in sync of your chats (`GET/PUT /api/sync`) for devices using the same workspace code.

**Reliability**
- An offline banner; a question that failed while offline is sent again when the internet is back. "You're asking quickly" with a Try again countdown on a 429.

Note: on Render's free plan the disk is reset when the server restarts, so share links and synced chats (like uploaded documents) last until the next restart.

## 29 Nov 2026: chat box polish

Twenty small changes to the chat, all in the page (no server change):

- **Stop** an answer while it's being written (Send turns into Stop).
- **Enter** does nothing while an answer is still coming, so a half-typed question isn't sent by accident.
- **Try again** on any failed or stopped answer, without asking the question twice.
- The chat **follows new text only when you're near the bottom**, so reading an older answer isn't interrupted; a **↓ Latest** button appears when you've scrolled up.
- **Times** under each message, kept with the saved chat.
- **Character count** from 1800 characters of 2000.
- Send is **off when the box is empty**.
- An **unsent draft** comes back after a refresh.
- **↑** in an empty box brings back your last question.
- **Esc** closes the emoji picker and the chat history.
- Focus returns to the box after each answer.
- Suggested questions **hide once you're chatting**.
- **Search your chats** by title in Chat history.
- Answers can contain **fenced code blocks**, with a **Copy code** button.
- Numbered lists show **numbers** (they were bullets).
- The chat is a **live log** for screen readers.
- **Reduced motion**: no bouncing dots or spinning when the phone asks for less motion.
- **🔊 Listen** reads an answer aloud in the browser (where speech is supported).
- **Drop a file** onto the chat to attach it (PDF, Word, .txt, .md), as the 📎 button does.
- Phone layout: the text box has its own full-width line, and the buttons no longer squeeze it.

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
