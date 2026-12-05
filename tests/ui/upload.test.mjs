// Item 7: an upload can be asked about at once; the summary and question chips arrive by themselves.
// Needs MiTu against the fake Gemini (run.sh starts both): its embeddings take 4 s, its summary 1.5 s.
import { launch, checks, out, sleep } from './common.mjs';

const BASE = process.env.BASE || 'http://localhost:8085';
const { check, done } = checks('Upload: ask at once, summary later');

const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 860 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const val = (fn, ...a) => page.evaluate(fn, ...a);

await page.goto(BASE + '/', { waitUntil: 'networkidle0' });
await val(() => localStorage.clear());
await page.goto(BASE + '/', { waitUntil: 'networkidle0' });

const upload = (name, text) => val((n, t) => { uploadPdf(new File([t], n, { type: 'text/plain' }), true); }, name, text);
const t0 = Date.now();
await upload('handbook.txt', 'Annual leave: every employee gets 24 days of paid annual leave each year.\n\nExpenses: travel claims are paid within 10 working days of approval.');
await page.waitForSelector('#messages .reading[data-doc]', { timeout: 5000 });
const shownAfter = Date.now() - t0;
check('1 "Ready, ask me now" shows at once (before the AI has read it)', shownAfter < 2500, `${shownAfter} ms`);
check('1b It says it is still reading for a summary', /reading it for a summary/.test(await val(() => document.querySelector('#messages .reading').textContent)));

// Ask straight away, while the AI is still reading it.
await page.type('#question', 'When are travel expenses paid?');
await page.keyboard.press('Enter');
// Wait for the finished answer (its buttons), not its first words: the source links come with the end.
await page.waitForFunction(() => document.querySelectorAll('#messages .msg.bot').length >= 2 && !document.querySelector('#messages .typing') && !!document.querySelector('#messages .msg.bot:last-child .acts'), { timeout: 15000 });
const stillReading = await val(() => !!document.querySelector('#messages .reading'));
const cites = await val(() => [...document.querySelectorAll('#messages .msg.bot:last-child a')].map((a) => a.textContent + ' ' + a.getAttribute('href')).join(' | '));
check('2 A question asked during the reading is answered from the document', /handbook\.txt/.test(cites), cites.slice(0, 120));
check('2b ...and that was before the reading had finished', stillReading);

// The summary and the chips replace the note by themselves.
await page.waitForFunction(() => !document.querySelector('#messages .reading'), { timeout: 20000 });
const extra = await val(() => { const m = [...document.querySelectorAll('#messages .msg.bot')].find((r) => r.textContent.includes('handbook.txt" is ready')); return { summary: m.querySelector('.summary')?.textContent, chips: m.querySelectorAll('.qchip').length }; });
check('3 The summary arrives in the same message', extra.summary === 'A staff handbook about leave and expenses.', extra.summary);
check('3b With 3 "try asking" chips', extra.chips === 3);
await page.screenshot({ path: out('u-ready.png') });

// The Documents list shows meaning search once it is done.
const badge = await val(async () => (await (await fetch('/api/documents', { headers: { 'X-Mitu-User': localStorage.getItem('mitu-user') } })).json()).map((d) => `${d.name}:${d.pending}:${d.smartSearch}`).join());
check('4 The document is finished with meaning search', badge === 'handbook.txt:false:true', badge);

// The saved chat keeps the summary.
await page.reload({ waitUntil: 'networkidle0' });
const saved = await val(() => ({ reading: !!document.querySelector('#messages .reading'), summary: [...document.querySelectorAll('#messages .summary')].map((s) => s.textContent).join() }));
check('5 After a reload the chat shows the summary, not the note', !saved.reading && saved.summary.includes('A staff handbook'), JSON.stringify(saved));

// A reload in the middle of the reading still ends with the summary.
await upload('notes.txt', 'Office hours are 9 to 6. The canteen opens at noon.');
await page.waitForSelector('#messages .reading[data-doc]', { timeout: 5000 });
await sleep(300);
await page.reload({ waitUntil: 'networkidle0' });
check('6 Reloaded while reading: the note is still there', await val(() => !!document.querySelector('#messages .reading')));
await page.waitForFunction(() => !document.querySelector('#messages .reading'), { timeout: 20000 });
check('6b ...and is replaced by the summary by itself', await val(() => [...document.querySelectorAll('#messages .msg.bot')].some((r) => r.textContent.includes('notes.txt') && r.querySelectorAll('.qchip').length === 3)));

// The chips work.
await val(() => [...document.querySelectorAll('#messages .qchip')].pop().click());
await page.waitForFunction(() => document.querySelector('#messages .msg.user:last-of-type')?.textContent.includes('Who approves leave?'), { timeout: 5000 }).catch(() => {});
check('7 Tapping a chip asks it', await val(() => [...document.querySelectorAll('#messages .msg.user')].some((m) => m.textContent.includes('Who approves leave?'))));
check('8 No JavaScript errors', errors.length === 0, errors.join(' | '));

await browser.close();
done();
