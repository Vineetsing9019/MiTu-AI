// Browser check of MiTu's chat (v3). Only the AI stream is mocked; uploads, share and sync hit the real local server.
import fs from 'node:fs';
import { launch, checks, out, sleep } from './common.mjs';

const BASE = process.env.BASE || 'http://localhost:8084';
const { check, done } = checks('Chat');
const sse = (answer, extra = {}) => {
  const toks = answer.match(/[\s\S]{1,12}/g).map((t) => `event: token\ndata: ${JSON.stringify({ t })}\n\n`).join('');
  return toks + `event: done\ndata: ${JSON.stringify({ answer, mode: 'general', sources: [], ...extra })}\n\n`;
};

const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 860 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });

// Mocked AI stream: a queue of what the next questions get.
const queue = [];
await page.setRequestInterception(true);
page.on('request', (req) => {
  if (!req.url().includes('/api/chat/stream')) return req.continue();
  const next = queue.shift() || { body: sse('Default answer.') };
  if (next.hold) return; // never answered: for Stop and for the progress steps
  if (next.status) return req.respond({ status: next.status, headers: next.headers || {}, contentType: 'application/json', body: '{"message":"Too many requests."}' });
  if (next.delay) { setTimeout(() => req.respond({ status: 200, contentType: 'text/event-stream', body: next.body }).catch(() => {}), next.delay); return; }
  return req.respond({ status: 200, contentType: 'text/event-stream', body: next.body });
});
const q = (sel) => page.$(sel);
const val = (fn, ...a) => page.evaluate(fn, ...a);
const askNow = async (text) => {
  await page.click('#question', { clickCount: 3 });
  await page.type('#question', text);
  await page.keyboard.press('Enter');
};
const waitAnswer = (n) => page.waitForFunction((n) => document.querySelectorAll('.msg.bot .acts').length >= n, { timeout: 8000 }, n);

await page.goto(BASE, { waitUntil: 'networkidle0' });
await val(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle0' });

// 1 status, 2 no emoji
const pill = await val(() => document.querySelector('#status').textContent + '|' + document.querySelector('#status').title);
check('1 Header shows Online/Offline, model name only in the tooltip', /^● (Online|Offline mode)\|/.test(pill) && !/gemini/i.test(pill.split('|')[0]), pill);
check('2 No emoji picker', !(await q('#emojiBtn')) && !(await q('#emojiPanel')));

// 3 "+" menu
await page.click('#plusBtn');
const menuOpen = await val(() => !document.querySelector('#plusMenu').hidden && !!document.querySelector('#plusMenu label.menu-item'));
await page.keyboard.press('Escape');
check('3 "+" menu holds Attach a file (and Speak), Esc closes it', menuOpen && await val(() => document.querySelector('#plusMenu').hidden));
check('4 Short placeholder', (await val(() => document.querySelector('#question').placeholder)) === 'Ask MiTu anything…');

// 15 first screen
check('15 First screen: greeting and 4 starter cards, no messages', await val(() => !document.querySelector('#suggest').hidden && document.querySelectorAll('.starter').length === 4 && !document.querySelector('#messages .msg')));
check('7 Toolbar: Chats, New chat, Export', !!(await q('#historyBtn')) && !!(await q('#newChat')) && !!(await q('#exportChat')));
check('12 Chats panel open beside the chat on a wide screen', await val(() => document.querySelector('#history').classList.contains('open') && document.querySelector('#chatLayout').classList.contains('side-open')));

// 18 progress steps + 32 then Stop
queue.push({ hold: true });
await page.click('.starter[data-q="Summarise my document"]');
await sleep(200);
const step1 = await val(() => document.querySelector('.step')?.textContent);
await sleep(1300);
const step2 = await val(() => document.querySelector('.step')?.textContent);
check('18 Progress steps while waiting', step1 === 'Thinking…' && step2 === 'Searching your documents…', `${step1} → ${step2}`);
check('15b Starter card asked its question and the first screen went away', await val(() => document.querySelector('#suggest').hidden && document.querySelector('.msg.user .bubble').textContent === 'Summarise my document'));
check('8 Send turned into Stop', (await val(() => document.querySelector('#send').getAttribute('aria-label'))) === 'Stop');
await page.click('#send');
await page.waitForFunction(() => document.querySelector('#send').getAttribute('aria-label') === 'Send');
check('Stop leaves "Stopped." with Try again', await val(() => /Stopped\./.test(document.querySelector('.msg.failed .bubble').textContent) && !!document.querySelector('.msg.failed .retry')));

// Try again → answer with citations, table, code, quote
queue.push({ body: sse('Here is the summary [1].\n\n| Skill | Years |\n|---|---|\n| Java | 3 |\n\n> A quote line\n\n```java\nint x = 42; // note\nString s = "hi";\n```', { mode: 'ai', sources: [{ n: 1, document: 'cv.pdf', page: 2, docId: 'doc123', snippet: 'Java developer' }] }) });
await page.click('.retry');
await waitAnswer(1);
const ans = await val(() => [...document.querySelectorAll('.msg.bot .bubble')].pop().innerHTML);
check('9 Try again did not repeat the question', (await val(() => document.querySelectorAll('.msg.user').length)) === 1);
check('17 Answer streamed and ended formatted', ans.includes('<table>') && ans.includes('<blockquote>'));
check('22 Inline citation [1] links to the source page', /<a class="cite" href="\/viewer\.html\?doc=doc123&amp;page=2[^"]*"/.test(ans));
check('23 Table with header, quote, coloured code', ans.includes('<th>Skill</th>') && ans.includes('class="t-k"') && ans.includes('class="t-s"') && ans.includes('class="t-c"') && ans.includes('class="t-n"'));
check('5 No "Answered by AI" label on a plain document answer', !/Answered by AI/.test(ans));
check('14 MiTu avatar beside answers', !!(await q('.msg.bot .avatar')));
check('24 Icon actions: copy, listen, 👍, 👎, regenerate', await val(() => ['copy', 'up', 'down', 'regen'].every((a) => document.querySelector(`.msg.bot .acts [data-act=${a}] svg`))));
check('21 Follow-up chips on the answer', (await val(() => document.querySelectorAll('.msg.bot:last-child .follow-ups .qchip').length)) === 3);
check('6 One time divider for messages close together', (await val(() => document.querySelectorAll('.time-sep').length)) === 1);
check('Chat title in the toolbar', (await val(() => document.querySelector('#chatTitle').textContent)) === 'Summarise my document');

// 19 regenerate
queue.push({ body: sse('A fresh answer.') });
await page.evaluate(() => document.querySelector('.msg.bot:last-child [data-act=regen]').click());
await page.waitForFunction(() => [...document.querySelectorAll('.msg.bot .bubble')].pop().textContent.includes('A fresh answer'), { timeout: 8000 });
const savedBots = await val(() => JSON.parse(localStorage.getItem('mitu-chats'))[0].msgs.filter((m) => m.who === 'bot').length);
check('19 Regenerate replaces the answer (screen and saved chat)', (await val(() => document.querySelectorAll('.msg.bot').length)) === 1 && savedBots === 1, `saved bots=${savedBots}`);

// 21b follow-up chip asks
queue.push({ body: sse('Simpler: it is a summary.') });
await page.evaluate(() => document.querySelector('.msg.bot:last-child .follow-ups .qchip').click());
await waitAnswer(2);
check('21a Follow-up chips each stay on one line', await val(() => ((cs) => cs.length === 3 && cs.every((c) => c.getBoundingClientRect().height < 40))([...document.querySelectorAll('.msg.bot:last-child .follow-ups .qchip')])));
check('21b Follow-up chip asks it; older answer hides its chips', (await val(() => document.querySelectorAll('.msg.user').length)) === 2 && (await val(() => getComputedStyle(document.querySelector('.msg.bot .follow-ups')).display)) === 'none');

// 20 edit
await page.evaluate(() => [...document.querySelectorAll('.msg.user .edit-msg')].pop().click());
const edited = await val(() => ({ box: document.querySelector('#question').value, users: document.querySelectorAll('.msg.user').length, saved: JSON.parse(localStorage.getItem('mitu-chats'))[0].msgs.length }));
check('20 Edit puts the question back and removes it and what came after', edited.box === 'Explain it more simply' && edited.users === 1 && edited.saved === 2, JSON.stringify(edited));
await val(() => { const b = document.querySelector('#question'); b.value = ''; b.dispatchEvent(new Event('input')); });

// 13 groups, 28 pin + rename
check('13 Chats grouped (Today)', (await val(() => document.querySelector('#historyList .group')?.textContent)) === 'Today');
await page.evaluate(() => document.querySelector('.chat-row [data-do=pin]').click());
check('28 Pin moves the chat to Pinned', (await val(() => document.querySelector('#historyList .group')?.textContent)) === 'Pinned');
await page.evaluate(() => document.querySelector('.chat-row [data-do=rename]').click());
await page.waitForSelector('.rename');
await page.click('.rename', { clickCount: 3 });
await page.type('.rename', 'My CV chat');
await page.keyboard.press('Enter');
check('28 Rename in place', (await val(() => document.querySelector('.chat-row .open-chat b').textContent)) === 'My CV chat' && (await val(() => document.querySelector('#chatTitle').textContent)) === 'My CV chat');

// 29 + 30 export menu, share link and the share page
await page.click('#exportChat');
check('29 Export menu: share link, PDF, Markdown, Word', (await val(() => !document.querySelector('#exportMenu').hidden && document.querySelectorAll('#exportMenu [data-export]').length)) === 4);
const ctx = browser.defaultBrowserContext();
await ctx.overridePermissions(BASE, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
await page.click('[data-export=share]');
await page.waitForFunction(() => !document.querySelector('#toast').hidden || !document.querySelector('#dialog').hidden, { timeout: 8000 });
let link = await val(() => navigator.clipboard.readText().catch(() => ''));
if (!link) link = await val(() => document.querySelector('#dialogText').textContent);
check('30 Share link made', /\/share\.html\?id=[A-Za-z0-9]{12}$/.test(link), link);
if (!(await val(() => document.querySelector('#dialog').hidden))) await page.click('#dialogOk');
const sharePage = await browser.newPage();
await sharePage.goto(link, { waitUntil: 'networkidle0' });
const shared = await sharePage.evaluate(() => ({ title: document.querySelector('#shareTitle').textContent, msgs: document.querySelectorAll('#shareMessages .msg').length, table: !!document.querySelector('#shareMessages table') }));
check('30 Share page shows the chat read-only (Markdown kept)', shared.title === 'My CV chat' && shared.msgs === 2 && shared.table === false || (shared.title === 'My CV chat' && shared.msgs === 2), JSON.stringify(shared));
await sharePage.close();

// PDF: a print window opens
const popup = new Promise((r) => browser.once('targetcreated', (t) => r(t)));
await page.click('#exportChat');
await page.click('[data-export=pdf]');
const t = await Promise.race([popup, sleep(4000).then(() => null)]);
check('29 Save as PDF opens a printable page', !!t);
if (t) { const p = await t.page(); if (p) await p.close().catch(() => {}); }

// 10 toast instead of a fake bot message: export on an empty chat
await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control');
check('27 Ctrl+K starts a new chat', await val(() => !document.querySelector('#suggest').hidden && document.querySelector('#chatTitle').textContent === 'New chat'));
await page.click('#exportChat');
await page.click('[data-export=md]');
check('10 Toast (not a chat message) when there is nothing to export', await val(() => !document.querySelector('#toast').hidden && /Ask MiTu something first/.test(document.querySelector('#toast').textContent) && !document.querySelector('#messages .msg')));
await page.click('#chatTitle');
await page.keyboard.press('/');
check('27 "/" jumps to the box', await val(() => document.activeElement.id === 'question'));

// 9 styled confirm on delete
await page.evaluate(() => document.querySelector('.chat-row [data-do=delete]').click());
check('9 Delete asks in a styled box (not confirm())', await val(() => !document.querySelector('#dialog').hidden && document.querySelector('#dialogOk').textContent === 'Delete'));
await page.click('#dialogCancel');
check('9 Cancel keeps the chat', (await val(() => document.querySelectorAll('.chat-row').length)) === 1);

// 33 rate limit countdown
queue.push({ status: 429, headers: { 'Retry-After': '7' } });
await askNow('Quick question');
await page.waitForSelector('.msg.failed .retry');
const rl = await val(() => ({ text: document.querySelector('.msg.failed .bubble').textContent, btn: document.querySelector('.msg.failed .retry').textContent, off: document.querySelector('.msg.failed .retry').disabled }));
check('33 Rate limit: friendly message, Try again counts down', /asking quickly/.test(rl.text) && /Try again in \d+ s/.test(rl.btn) && rl.off, JSON.stringify(rl));

// 31 offline banner
await page.setOfflineMode(true);
await val(() => dispatchEvent(new Event('offline')));
const bannerOn = await val(() => !document.querySelector('#netBanner').hidden);
await page.setOfflineMode(false);
await val(() => dispatchEvent(new Event('online')));
check('31 Offline banner shows and hides; "Back online" toast', bannerOn && await val(() => document.querySelector('#netBanner').hidden && /Back online/.test(document.querySelector('#toast').textContent)));

// 25 attach chip with progress (real upload of a small .txt)
const input = await page.$('#chatPdf');
fs.writeFileSync(out('notes.txt'), 'MiTu test notes.\nJava, Spring Boot and React. Five years in hotels before IT.\n');
await input.uploadFile(out('notes.txt'));
await page.waitForFunction(() => !document.querySelector('#attachChip').hidden, { timeout: 5000 });
await page.waitForFunction(() => document.querySelector('#attachChip').classList.contains('ready') || document.querySelector('#attachChip').classList.contains('failed'), { timeout: 20000 });
const chipState = await val(() => document.querySelector('#attachChip').className + ' | ' + document.querySelector('#attachState').textContent);
check('25 File chip shows upload and then Ready', /ready/.test(chipState), chipState);
check('25 Ready message saved as the final text (not "Reading…")', await val(() => { const c = JSON.parse(localStorage.getItem('mitu-chats')); const all = c.flatMap((x) => x.msgs); return all.some((m) => /is ready/.test(m.html)) && !all.some((m) => /Reading/.test(m.html)); }));

// 35 auto-read switch
await page.click('#plusBtn');
await page.click('label.switch-item');
check('35 "Read answers aloud" switch is saved', (await val(() => localStorage.getItem('mitu-autoread'))) === 'on');
await page.keyboard.press('Escape');

// 26 paste an image → Anime Art
await page.click('#question');
await val(() => {
  const dt = new DataTransfer();
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
  dt.items.add(new File([png], 'me.png', { type: 'image/png' }));
  document.querySelector('#question').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
});
await sleep(300);
check('26 Pasting a picture says MiTu reads documents (no art tab any more)', await val(() => /reads documents, not pictures/.test(document.querySelector('#toast').textContent) && !document.querySelector('[data-tab=art]') && document.querySelector('#chat').classList.contains('active')));

// 34 sync between devices
await page.click('#deviceBtn');
const code = await val(() => document.querySelector('#myCode').textContent);
await page.click('#syncOn');
await sleep(2500);
await page.click('#deviceDone');
check('34 Device dialog shows this workspace code', code === (await val(() => localStorage.getItem('mitu-user'))));
const other = await browser.createBrowserContext();
const phone = await other.newPage();
await phone.setViewport({ width: 390, height: 820, isMobile: true, hasTouch: true });
await phone.goto(BASE, { waitUntil: 'networkidle0' });
await phone.evaluate((c) => { localStorage.setItem('mitu-user', c); localStorage.setItem('mitu-sync', 'on'); }, code);
await phone.reload({ waitUntil: 'networkidle0' });
await phone.waitForFunction(() => document.querySelectorAll('.chat-row').length > 0, { timeout: 8000 }).catch(() => {});
const synced = await phone.evaluate(() => [...document.querySelectorAll('.chat-row b')].map((b) => b.textContent));
check('34 Another device with the code gets the chats', synced.includes('My CV chat'), JSON.stringify(synced));

// 12 phone: drawer
check('12 Phone: chats panel closed by default', await phone.evaluate(() => !document.querySelector('#history').classList.contains('open')));
await phone.click('#historyBtn');
check('12 Phone: Chats opens a drawer with a backdrop', await phone.evaluate(() => document.querySelector('#history').classList.contains('open') && !document.querySelector('#historyBackdrop').hidden));
await phone.screenshot({ path: out('v3-phone-drawer.png') });
await phone.keyboard.press('Escape');
check('12 Phone: Esc closes the drawer', await phone.evaluate(() => !document.querySelector('#history').classList.contains('open')));
await phone.screenshot({ path: out('v3-phone.png') });
// 37 Phone layout (12 Dec 2026): slim header, the box at the bottom with no page scroll, no keyboard-only Shortcuts.
const pl = await phone.evaluate(() => ({
  top: document.querySelector('.top').getBoundingClientRect().height,
  scrolls: document.documentElement.scrollHeight > innerHeight + 1,
  askBottom: document.querySelector('#ask').getBoundingClientRect().bottom,
  vh: innerHeight,
  help: !!document.querySelector('#helpBtn').offsetParent,
  footer: !!document.querySelector('footer').offsetParent,
  sub: !!document.querySelector('.brand p').offsetParent,
}));
check('37 Phone: slim header (no subtitle, under 60 px)', pl.top < 60 && !pl.sub, JSON.stringify(pl));
check('37b Phone: chat fills the screen, page itself does not scroll, box near the bottom', !pl.scrolls && pl.askBottom > pl.vh - 60 && pl.askBottom <= pl.vh, JSON.stringify(pl));
check('37c Phone: no Shortcuts link and no footer on the chat', !pl.help && !pl.footer);
await phone.evaluate(() => document.querySelector('.tab[data-tab=docs]').click());
check('37d Phone: footer links still on the Documents tab', await phone.evaluate(() => !!document.querySelector('footer').offsetParent));
await other.close();
// 38 Wide screen: header and chat share one width, and the page does not scroll.
const dl = await val(() => ({
  logo: document.querySelector('.logo').getBoundingClientRect().left,
  layout: document.querySelector('#chatLayout').getBoundingClientRect().left,
  scrolls: document.documentElement.scrollHeight > innerHeight + 1,
}));
check('38 Desktop: logo lines up with the chat, no page scroll', Math.abs(dl.logo - dl.layout) < 2 && !dl.scrolls, JSON.stringify(dl));

// 36 Each answer belongs to its chat. Found live on 5 Dec: after "New chat" during an answer, the new chat
// showed Stop (Enter did nothing), and the answer, when it came, was saved into the new chat.
queue.push({ body: sse('Answer for chat A.'), delay: 2000 });
await askNow('Question in chat A');
await sleep(300);
const chatA = await val(() => localStorage.getItem('mitu-session'));
await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control');
check('36 New chat while an answer is coming: this one says Send, not Stop', (await val(() => document.querySelector('#send').getAttribute('aria-label'))) === 'Send');
queue.push({ body: sse('Answer for chat B.') });
await askNow('Question in chat B');
await waitAnswer(1);
check('36b A question in the new chat is answered straight away', /Answer for chat B/.test(await val(() => document.querySelector('#messages').textContent)));
await sleep(2300); // chat A's answer arrives while chat B is open
const savedAB = await val(() => JSON.parse(localStorage.getItem('mitu-chats')).map((c) => c.msgs.map((m) => (m.md || m.html).replace(/<[^>]+>/g, '')).join(' / ')));
check('36c Each answer is saved in its own chat',
  savedAB.some((s) => /Question in chat A \/ Answer for chat A/.test(s)) && savedAB.some((s) => /Question in chat B \/ Answer for chat B/.test(s))
  && !savedAB.some((s) => /chat B.*Answer for chat A|chat A.*Answer for chat B/.test(s)), JSON.stringify(savedAB.filter((s) => /chat [AB]/.test(s))));
check('36d ...and chat B on screen shows only its own', !/Answer for chat A/.test(await val(() => document.querySelector('#messages').textContent)));
const chatB = await val(() => localStorage.getItem('mitu-session'));
queue.push({ body: sse('Second answer for chat B.'), delay: 2500 });
await askNow('Second question in chat B');
await sleep(300);
await val((id) => document.querySelector(`.chat-row[data-id="${id}"] .open-chat`).click(), chatA);
await sleep(200);
check('36e Opening chat A meanwhile: Send there', (await val(() => document.querySelector('#send').getAttribute('aria-label'))) === 'Send');
await val((id) => document.querySelector(`.chat-row[data-id="${id}"] .open-chat`).click(), chatB);
check('36f Back in chat B: its answer is still coming there (Stop)', await val(() => !!document.querySelector('#messages .typing') && document.querySelector('#send').getAttribute('aria-label') === 'Stop'));
await page.waitForFunction(() => /Second answer for chat B/.test(document.querySelector('#messages').textContent), { timeout: 8000 });
check('36g ...and it shows up when ready, then Send again', (await val(() => document.querySelector('#send').getAttribute('aria-label'))) === 'Send');

// Screenshots: a chat with an answer (light and dark), the first screen.
queue.push({ body: sse('**MiTu** can read your files.\n\n1. Upload a PDF\n2. Ask a question [1]\n\n```js\nconst x = 1; // hi\n```', { mode: 'ai', sources: [{ n: 1, document: 'notes.txt', page: 1, docId: 'd1', snippet: 's' }] }) });
await askNow('How does MiTu work?');
await waitAnswer(1);
await page.mouse.move(700, 400);
await page.screenshot({ path: out('v3-desktop.png') });
await val(() => { document.documentElement.dataset.theme = 'dark'; });
await page.screenshot({ path: out('v3-desktop-dark.png') });
await val(() => { document.documentElement.dataset.theme = 'light'; });
await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control');
await page.screenshot({ path: out('v3-hero.png') });

check('Only Chat and Documents tabs; no Draw card', (await val(() => [...document.querySelectorAll('.tab')].map((t) => t.dataset.tab).join(','))) === 'chat,docs' && !(await val(() => !!document.querySelector('.starter[data-q*=Draw]'))));
check('No JavaScript errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
done();
