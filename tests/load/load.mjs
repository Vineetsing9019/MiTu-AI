// MiTu load test: how many requests a second the server itself handles, and how long they take.
// No AI is called (start MiTu without a key), so this measures MiTu's own work, not Gemini's.
//
//   MITU_RATE_LIMIT=1000000 GEMINI_API_KEY= java -jar target/mitu-ai-1.0.0.jar     (the rate limit off for the test)
//   node tests/load/load.mjs [base url] [seconds per run] [concurrency list]
//   node tests/load/load.mjs http://localhost:8080 10 1,20,50
//
// Prints a Markdown table (for the README) and saves the raw numbers to tests/load/last-run.json.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = (process.argv[2] || process.env.BASE || 'http://localhost:8080').replace(/\/$/, '');
const SECONDS = Number(process.argv[3] || 10);
const LEVELS = (process.argv[4] || '1,20,50').split(',').map(Number);
const WARMUP_MS = 2000;
const USER = 'loadtest-0001'; // a workspace of its own, so the test never touches anyone's documents

const HANDBOOK = [
  'Annual leave: every employee gets 24 days of paid annual leave each year, booked through the HR portal.',
  'Sick leave: up to 12 days a year on full pay; a doctor\'s note is needed after 3 days in a row.',
  'Expenses: travel claims are paid within 10 working days of approval by your manager.',
  'Working hours: the core hours are 10:00 to 16:00; the rest of the day is flexible.',
  'Remote work: up to 3 days a week from home, agreed with your team lead.',
  'Notice period: 30 days during probation, 60 days after confirmation.',
  'Training: each employee has a budget of 25,000 rupees a year for courses and books.',
  'Laptops: replaced every 3 years; report a broken laptop to IT the same day.',
].join('\n\n');
const QUESTIONS = [
  'How many days of annual leave do I get?', 'When are travel claims paid?', 'What are the core hours?',
  'How many days can I work from home?', 'What is the notice period after confirmation?',
  'How much is the training budget?', 'When is a doctor\'s note needed?', 'How often are laptops replaced?',
];

// node:http with keep-alive and no Nagle delay. (fetch on Windows adds ~15 ms to every reused connection,
// which would be measured as MiTu's time.)
const url = new URL(BASE);
const lib = url.protocol === 'https:' ? https : http;
const agent = new lib.Agent({ keepAlive: true, maxSockets: 256 });
function send(method, pathname, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = lib.request({ host: url.hostname, port: url.port, path: pathname, method, headers: { 'X-Mitu-User': USER, ...headers }, agent }, (res) => {
      res.resume(); // read the whole body, as a browser would
      res.on('end', () => resolve(res.statusCode));
      res.on('error', reject);
    });
    req.on('socket', (sock) => sock.setNoDelay(true));
    req.on('error', reject);
    req.end(body);
  });
}
const SCENARIOS = [
  { name: 'Chat page (GET /, gzip)', run: () => send('GET', '/', { 'Accept-Encoding': 'gzip' }) },
  { name: 'Status (GET /api/status)', run: () => send('GET', '/api/status') },
  { name: 'Document list (GET /api/documents)', run: () => send('GET', '/api/documents') },
  {
    name: 'Question answered from a document, no AI (POST /api/chat)',
    run: (i) => send('POST', '/api/chat', { 'Content-Type': 'application/json' },
      JSON.stringify({ question: QUESTIONS[i % QUESTIONS.length], sessionId: `load-${i}` })),
  },
];

async function one(scenario, i, lat, counts) {
  const t0 = performance.now();
  try {
    const status = await scenario.run(i);
    lat.push(performance.now() - t0);
    if (status >= 200 && status < 300) counts.ok++;
    else { counts.bad++; counts.statuses[status] = (counts.statuses[status] || 0) + 1; }
  } catch (e) {
    counts.bad++;
    counts.statuses[e.code || e.name] = (counts.statuses[e.code || e.name] || 0) + 1;
  }
}

/** `concurrency` workers send requests back to back for `ms`; returns latencies and counts. */
async function blast(scenario, concurrency, ms) {
  const lat = [];
  const counts = { ok: 0, bad: 0, statuses: {} };
  const end = performance.now() + ms;
  let n = 0;
  const started = performance.now();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (performance.now() < end) await one(scenario, n++, lat, counts);
  }));
  return { lat, counts, seconds: (performance.now() - started) / 1000 };
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : NaN);
const ms = (v) => (v < 10 ? v.toFixed(1) : Math.round(v).toString());

async function setup() {
  const status = await fetch(`${BASE}/api/status`).then((r) => r.json()).catch(() => null);
  if (!status) throw new Error(`MiTu is not answering at ${BASE}`);
  if (status.aiOn) console.warn('Note: this server has an AI key, so chat questions call Gemini. Start it without one to measure MiTu alone.');
  const form = new FormData();
  form.append('file', new Blob([HANDBOOK], { type: 'text/plain' }), 'handbook.txt');
  const up = await fetch(`${BASE}/api/documents`, { method: 'POST', headers: { 'X-Mitu-User': USER }, body: form });
  if (!up.ok) throw new Error(`Upload failed (${up.status}). Is MITU_RATE_LIMIT high enough for a load test?`);
  return status;
}

const status = await setup();
console.log(`MiTu at ${BASE} · ${SECONDS} s per run · concurrency ${LEVELS.join(', ')} · ${os.cpus().length} CPU threads, ${os.cpus()[0].model.trim()}`);
const rows = [];
for (const sc of SCENARIOS) {
  for (const c of LEVELS) {
    await blast(sc, c, WARMUP_MS); // warm-up: the JIT compiles the hot paths first
    const { lat, counts, seconds } = await blast(sc, c, SECONDS * 1000);
    lat.sort((a, b) => a - b);
    const row = {
      scenario: sc.name, concurrency: c, requests: counts.ok + counts.bad, perSecond: Math.round((counts.ok + counts.bad) / seconds),
      p50: pct(lat, 50), p95: pct(lat, 95), p99: pct(lat, 99), max: lat.at(-1), errors: counts.bad, statuses: counts.statuses,
    };
    rows.push(row);
    console.log(`${sc.name} ×${c}: ${row.perSecond}/s, p50 ${ms(row.p50)} ms, p95 ${ms(row.p95)} ms, p99 ${ms(row.p99)} ms, errors ${row.errors}${row.errors ? ' ' + JSON.stringify(row.statuses) : ''}`);
  }
}

const table = [
  '| What | At once | Requests/s | p50 | p95 | p99 | Errors |',
  '|---|---:|---:|---:|---:|---:|---:|',
  ...rows.map((r) => `| ${r.scenario} | ${r.concurrency} | ${r.perSecond.toLocaleString('en-IN')} | ${ms(r.p50)} ms | ${ms(r.p95)} ms | ${ms(r.p99)} ms | ${r.errors} |`),
].join('\n');
console.log(`\n${table}\n`);
const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'last-run.json');
fs.writeFileSync(file, JSON.stringify({ base: BASE, when: new Date().toISOString(), seconds: SECONDS, cpu: os.cpus()[0].model.trim(), threads: os.cpus().length, server: { aiOn: status.aiOn, storage: status.storage }, rows }, null, 2));
console.log(`Raw numbers: ${file}`);
agent.destroy();
