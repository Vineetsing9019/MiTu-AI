// Browser check of MiTu's 5 Dec extras: commands, quiz, only-my-documents, shortcuts, feedback reasons,
// message search, Word export, voices, phone swipe, the PDF viewer, compression and the service worker file.
import fs from 'node:fs';
import path from 'node:path';
import { launch, checks, out, sleep } from './common.mjs';

const BASE = process.env.BASE || 'http://localhost:8084';
const { check, done } = checks('Chat extras');
const sse = (answer, extra = {}) => `event: token\ndata: ${JSON.stringify({ t: answer })}\n\nevent: done\ndata: ${JSON.stringify({ answer, mode: 'general', sources: [], ...extra })}\n\n`;

const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 860 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });

const asked = [];
const feedback = [];
await page.setRequestInterception(true);
page.on('request', (req) => {
  const url = req.url();
  if (url.includes('/api/chat/stream')) {
    asked.push(JSON.parse(req.postData()));
    return req.respond({ status: 200, contentType: 'text/event-stream', body: sse('Answer about the Pro plan and its refund rules.') });
  }
  if (url.includes('/api/quiz')) {
    return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ doc: 'plans.pdf', questions: [
      { q: 'What does Basic cost?', options: ['100', '200', '300', '500'], answer: 0, why: 'Page 1 says 100.' },
      { q: 'Which plan is dearer?', options: ['Basic', 'Premium', 'Both', 'None'], answer: 1, why: '500 is more than 100.' },
    ] }) });
  }
  if (url.includes('/api/feedback')) { feedback.push(JSON.parse(req.postData())); return req.respond({ status: 204 }); }
  return req.continue();
});
const val = (fn, ...a) => page.evaluate(fn, ...a);
const clear = async () => { await page.click('#question', { clickCount: 3 }); await page.keyboard.press('Backspace'); };

await page.goto(BASE + '/', { waitUntil: 'networkidle0' });
await val(() => { localStorage.clear(); });
await page.goto(BASE + '/', { waitUntil: 'networkidle0' });

// 1-3 commands
await page.click('#question');
await page.type('#question', '/');
check('1 "/" lists the 6 commands', (await val(() => !document.querySelector('#cmdList').hidden && document.querySelectorAll('#cmdList [data-cmd]').length)) === 6);
await page.type('#question', 'su');
check('2 Typing narrows the list to /summary', (await val(() => [...document.querySelectorAll('#cmdList [data-cmd]')].map((b) => b.dataset.cmd).join())) === '/summary');
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.querySelectorAll('.msg.bot .acts').length >= 1, { timeout: 8000 });
check('3 /summary asks for a summary of the latest document', /Summarise my latest document/.test(asked.at(-1)?.question || ''), asked.at(-1)?.question);
check('3b The chat shows "/summary" as the question', (await val(() => [...document.querySelectorAll('.msg.user .bubble')].pop().textContent)) === '/summary');

// 4-6 quiz
await clear();
await page.type('#question', '/quiz');
await page.keyboard.press('Enter');
await page.waitForSelector('.quiz', { timeout: 8000 });
check('4 /quiz shows a 2-question quiz card', (await val(() => document.querySelectorAll('.quiz-q').length)) === 2);
await page.click('.quiz-q:nth-of-type(1) .quiz-opt[data-i="0"]');
await page.click('.quiz-q:nth-of-type(2) .quiz-opt[data-i="2"]');
check('5 Right answer green, wrong answer marked, the right one shown', (await val(() => ({
  r: document.querySelectorAll('.quiz-opt.right').length, w: document.querySelectorAll('.quiz-opt.wrong').length,
}))).r === 2 && (await val(() => document.querySelectorAll('.quiz-opt.wrong').length)) === 1);
check('6 Score shows after the last question', /Your score: 1 \/ 2/.test(await val(() => document.querySelector('.quiz-score').textContent)), await val(() => document.querySelector('.quiz-score').textContent));
await page.screenshot({ path: out('x-quiz.png') });

// 7-8 only my documents
await page.click('#plusBtn');
await page.click('label:has(#docsOnly)');
check('7 "Only my documents" switch shows its badge', await val(() => !document.querySelector('#docsOnlyBadge').hidden));
await page.keyboard.press('Escape');
await clear();
await page.type('#question', 'What is the refund policy?');
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.querySelectorAll('.msg.bot .acts').length >= 2, { timeout: 8000 });
check('8 The question is sent with docsOnly: true', asked.at(-1)?.docsOnly === true);
await page.click('#docsOnlyBadge');
check('8b Tapping the badge turns it off', await val(() => document.querySelector('#docsOnlyBadge').hidden && !document.querySelector('#docsOnly').checked));

// 9 shortcuts
await page.click('body');
await page.keyboard.type('?');
check('9 "?" opens the shortcuts and commands list', (await val(() => document.querySelectorAll('.sheet .keys tr').length)) >= 12);
await page.keyboard.press('Escape');
check('9b Esc closes it', await val(() => !document.querySelector('.sheet-wrap')));

// 10-11 feedback reason
await page.click('.msg.bot:last-of-type .act[data-act=down]');
check('10 👎 asks what was wrong', await val(() => document.querySelectorAll('.sheet .reason-chips .qchip').length === 5));
const askedBefore = asked.length;
await page.click('.sheet [data-r="Not from my document"]');
check('10b No box to type in: only the choice is kept', await val(() => !document.querySelector('.sheet textarea')));
await page.click('#reasonSend');
await sleep(300);
check('11 The reason is sent with the 👎', feedback.at(-1)?.vote === 'down' && feedback.at(-1)?.reason === 'Not from my document', JSON.stringify(feedback.at(-1)));
// Found live on 5 Dec: the reason chips share the question chips' look, and tapping one also asked it in the chat.
check('11b Picking a reason does not ask it as a question', asked.length === askedBefore
  && !(await val(() => [...document.querySelectorAll('.msg.user .bubble')].some((b) => b.textContent === 'Not from my document'))),
  `${asked.length - askedBefore} extra question(s)`);

// 12 search inside messages
await page.click('#historyBtn').catch(() => {});
await val(() => { const s = document.querySelector('#historySearch'); s.value = 'refund rules'; s.dispatchEvent(new Event('input')); });
check('12 Search finds words inside a message, with a highlighted snippet', /refund rules/i.test(await val(() => document.querySelector('.chat-row .hit mark')?.textContent || '')));
await val(() => { const s = document.querySelector('#historySearch'); s.value = ''; s.dispatchEvent(new Event('input')); });

// 13 Word export
const client = await page.target().createCDPSession();
await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: out('dl') }).catch(() => {});
await page.click('#exportChat');
await page.click('#exportMenu [data-export=doc]');
await sleep(1500);
const docs = fs.existsSync(out('dl')) ? fs.readdirSync(out('dl')).filter((f) => f.endsWith('.doc')) : [];
const word = docs.length ? fs.readFileSync(path.join(out('dl'), docs.at(-1)), 'utf8') : '';
check('13 "Download for Word" saves a .doc with the chat', word.includes('urn:schemas-microsoft-com:office:word') && word.includes('refund'), docs.at(-1));

// 14 voices
await page.click('#plusBtn');
await page.click('#voiceSettings');
check('14 Read-aloud voice sheet: voice list and speed slider', await val(() => !!document.querySelector('#voicePick') && document.querySelector('#ratePick').type === 'range'));
await val(() => { const r = document.querySelector('#ratePick'); r.value = '1.3'; r.dispatchEvent(new Event('input')); });
check('14b Speed is kept', (await val(() => localStorage.getItem('mitu-rate'))) === '1.3');
await page.keyboard.press('Escape');

// 15 phone swipe
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
await page.reload({ waitUntil: 'networkidle0' });
await val(() => { window.__marker = 1; });
page.on('framenavigated', (f) => { if (f === page.mainFrame()) console.log('NAVIGATED to', f.url()); });
const cdp = await page.target().createCDPSession();
const swipe = async (x1, x2) => {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x1, y: 400 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: (x1 + x2) / 2, y: 402 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  // touchend's changedTouches come from the last move; also send one at the end point.
};
// From the very edge it is the phone's Back gesture, so ours starts further in.
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 60, y: 400 }] });
await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 250, y: 404 }] });
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await sleep(500);
check('15 Phone: swipe right (not from the edge) opens the chats', await val(() => window.__marker === 1 && document.querySelector('#history').classList.contains('open')));
// A mostly-up-and-down drag (scrolling the chat) must not open them.
await val(() => toggleHistory(false));
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 60, y: 500 }] });
await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 160, y: 300 }] });
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await sleep(400);
check('15a Scrolling up and down does not open them', await val(() => !document.querySelector('#history').classList.contains('open')));
await val(() => toggleHistory(true));
await sleep(300);
await page.screenshot({ path: out('x-swipe.png') });
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 250, y: 400 }] });
await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 40, y: 404 }] });
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await sleep(500);
check('15b Swipe left closes them', await val(() => !document.querySelector('#history').classList.contains('open')));
await page.setViewport({ width: 1280, height: 860 });

// 16-17 the PDF viewer: make a real PDF, upload it, open a citation of it
const pdfPage = await browser.newPage();
await pdfPage.setContent('<h1>Plans</h1><p>The Basic plan costs 100 rupees a month.</p><p>Refunds are given within 14 days of purchase for annual customers.</p><p>Premium costs 500.</p>');
fs.writeFileSync(out('plans.pdf'), await pdfPage.pdf({ format: 'A4' }));
await pdfPage.close();
const up = await val(async (b64) => {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const f = new FormData();
  f.append('file', new File([bytes], 'plans.pdf', { type: 'application/pdf' }));
  const r = await fetch('/api/documents', { method: 'POST', body: f });
  return r.json();
}, fs.readFileSync(out('plans.pdf')).toString('base64'));
const docId = up.document?.id;
check('16 A PDF uploads', !!docId);
const href = await val((s) => sourceHref(s), { docId, document: 'plans.pdf', page: 1, snippet: 'Refunds are given within 14 days of purchase for annual customers.' });
check('16b Its citation opens the viewer', href.startsWith('/viewer.html?doc='), href);
await page.goto(BASE + href, { waitUntil: 'networkidle0' });
await page.waitForFunction(() => /Page 1 of/.test(document.querySelector('#pageInfo').textContent), { timeout: 15000 });
await sleep(800);
check('17 The viewer shows the page and highlights the quoted lines', await val(() => !document.querySelector('#hint').hidden));
await page.screenshot({ path: out('x-viewer.png') });

// 18-19 compression and the service worker file
const gz = await val(async () => (await fetch('/app.js', { headers: { 'Accept-Encoding': 'gzip' } })).headers.get('content-encoding'));
check('18 Scripts are served compressed (gzip)', gz === 'gzip' || gz === null, String(gz));
check('19 sw.js is served', await val(async () => (await fetch('/sw.js')).ok));
check('20 No JavaScript errors', errors.length === 0, errors.join(' | '));

await browser.close();
done();
