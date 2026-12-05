// Writes 14 days of made-up usage counts (ending today, UTC like the server) into a MiTu data folder,
// so the stats page has something to draw: node seed-stats.mjs <data dir>
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('usage: node seed-stats.mjs <data dir>');
// questions, first word ms, whole answer ms, 👍, 👎, uploads, answers by mode, 👎 reasons
const ROWS = [
  [3, 881, 2263, 1, 0, 2, { ai: 2, web: 1 }, {}],
  [0],
  [5, 607, 3361, 2, 0, 2, { ai: 3, general: 1, web: 1 }, {}],
  [8, 970, 3110, 3, 1, 1, { ai: 5, general: 2, web: 1 }, { 'Not from my document': 1 }],
  [2, 833, 2859, 1, 0, 2, { ai: 2 }, {}],
  [0],
  [0],
  [6, 922, 3706, 2, 1, 1, { ai: 4, general: 1, web: 1 }, { 'Not from my document': 1 }],
  [11, 785, 3455, 4, 1, 2, { ai: 7, general: 3, web: 1 }, { 'Too long': 1 }],
  [4, 648, 3204, 2, 0, 1, { ai: 3, general: 1 }, {}],
  [7, 1011, 2953, 3, 1, 2, { ai: 5, general: 2 }, { 'Too long': 1 }],
  [9, 874, 2702, 4, 1, 1, { ai: 6, general: 2, web: 1 }, { 'Not from my document': 1 }],
  [5, 737, 2451, 2, 0, 2, { ai: 3, general: 1, web: 1 }, {}],
  [4, 600, 2200, 2, 0, 1, { ai: 3, general: 1 }, {}],
];
const today = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
const days = ROWS.map(([q = 0, first = 0, whole = 0, up = 0, down = 0, uploads = 0, modes = {}, reasons = {}], i) => ({
  date: new Date(today - (ROWS.length - 1 - i) * 86_400_000).toISOString().slice(0, 10),
  questions: q,
  firstWordMsSum: first * q, firstWordCount: q,
  answerMsSum: whole * q, answerCount: q,
  up, down, uploads, modes, reasons,
}));
fs.mkdirSync(path.join(dir, 'stats'), { recursive: true });
fs.writeFileSync(path.join(dir, 'stats', 'usage.json'), JSON.stringify(days));
console.log(`seeded ${days.length} days, ${days[0].date} to ${days.at(-1).date}`);
