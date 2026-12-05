// A fake Gemini for local end-to-end checks: slow on purpose, so MiTu's background reading can be seen.
// node fake-gemini.mjs <port>
import http from 'node:http';
const port = Number(process.argv[2] || 8099);
const EMBED_MS = 4000; // document embeddings take a while
const SUMMARY_MS = 1500; // the summary comes first
const log = [];

http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const url = req.url;
    log.push(`${new Date().toISOString().slice(11, 23)} ${req.method} ${url.split('?')[0]}`);
    const send = (obj, ms = 0, type = 'application/json') => setTimeout(() => {
      res.writeHead(200, { 'Content-Type': type });
      res.end(typeof obj === 'string' ? obj : JSON.stringify(obj));
    }, ms);
    if (url.startsWith('/__log')) return send(log);
    if (url.includes(':batchEmbedContents')) {
      const n = (body.match(/RETRIEVAL_DOCUMENT/g) || []).length;
      return send({ embeddings: Array.from({ length: n }, (_, i) => ({ values: [1 + (i % 3), 1, 0.5] })) }, EMBED_MS);
    }
    if (url.includes(':embedContent')) return send({ embedding: { values: [1, 1, 0.5] } });
    if (url.includes(':streamGenerateContent')) {
      const text = 'Every employee gets 24 days of paid annual leave each year [1].';
      return send(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] })}\n\n`, 300, 'text/event-stream');
    }
    if (url.includes(':generateContent')) {
      const summary = JSON.stringify({ summary: 'A staff handbook about leave and expenses.', questions: ['How much annual leave do I get?', 'When are expenses paid?', 'Who approves leave?'] });
      return send({ candidates: [{ content: { parts: [{ text: summary }] } }] }, SUMMARY_MS);
    }
    send({ models: [] }); // the warm-up's model list
  });
}).listen(port, () => console.log('fake gemini on', port));
