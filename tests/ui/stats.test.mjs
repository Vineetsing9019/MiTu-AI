// The usage and speed page. Needs MiTu with the counts from seed-stats.mjs (run.sh does both).
import { launch, checks, out, sleep } from './common.mjs';

const BASE = process.env.BASE || 'http://localhost:8084';
const { check, done } = checks('Stats page');

const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 860 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const val = (fn, ...a) => page.evaluate(fn, ...a);
const tipBox = () => val(() => {
  const t = document.querySelector('#tip');
  if (t.hidden) return null;
  const r = t.getBoundingClientRect();
  return { text: t.textContent, left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: innerWidth, vh: innerHeight };
});
const inView = (b) => b && b.left >= 0 && b.right <= b.vw && b.top >= 0 && b.bottom <= b.vh;

await page.goto(BASE + '/', { waitUntil: 'networkidle0' });
await val(() => localStorage.removeItem('mitu-theme'));
await page.goto(BASE + '/stats.html', { waitUntil: 'networkidle0' });
await page.waitForSelector('#kpis .sp-kpi');

// ---- headline tiles ----
const tiles = await val(() => [...document.querySelectorAll('#kpis .sp-kpi')].map((t) => t.innerText.replace(/\s+/g, ' ')));
check('1 Nine headline tiles', tiles.length === 9, tiles.join(' | '));
check('1b No "undefined" or "NaN" anywhere', !/undefined|NaN/.test(await val(() => document.body.innerText)));
check('1c Server start shows seconds', tiles.some((t) => /^\d+(\.\d)? s server start/.test(t)), tiles.find((t) => /server start/.test(t)));
check('1d Range line under the title', /–/.test(await val(() => document.querySelector('#range').textContent)), await val(() => document.querySelector('#range').textContent));

// ---- questions per day ----
const q = await val(() => ({
  hits: document.querySelectorAll('#qChart .sp-hit').length,
  cols: document.querySelectorAll('#qChart .sp-col').length,
  labels: [...document.querySelectorAll('#qChart .sp-val')].map((t) => t.textContent),
  ticks: [...document.querySelectorAll('#qChart .sp-tick')].length,
}));
check('2 Questions chart: one hover band per day (14)', q.hits === 14, JSON.stringify(q));
check('2b Only one or two numbers written on the columns', q.labels.length >= 1 && q.labels.length <= 2, q.labels.join(','));
const colRect = await val(() => { const r = document.querySelectorAll('#qChart .sp-hit')[5].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
await page.mouse.move(colRect.x, colRect.y);
await sleep(100);
let tb = await tipBox();
check('2c Hovering a day shows its tooltip', tb && /question/.test(tb.text), tb?.text);
check('2d The other columns fade while one is hovered', await val(() => document.querySelector('#qChart svg').classList.contains('hovering')));
check('2e Tooltip stays on screen', inView(tb), JSON.stringify(tb));
await page.screenshot({ path: out('s-hover-col.png') });
await page.mouse.move(5, 5);
await sleep(80);
check('2f Moving away hides it', !(await tipBox()));

// keyboard: focus the first day band
await val(() => document.querySelectorAll('#qChart .sp-hit')[0].focus());
await sleep(80);
tb = await tipBox();
check('2g Keyboard focus on a day shows the tooltip too', tb && /question/.test(tb.text), tb?.text);
await val(() => document.activeElement.blur());

// ---- speed ----
const sp = await val(() => ({
  lines: document.querySelectorAll('#sChart .sp-line').length,
  legend: [...document.querySelectorAll('#sLegend .sp-leg')].map((l) => l.textContent),
  dots: document.querySelectorAll('#sChart .sp-dot').length,
  ends: [...document.querySelectorAll('#sChart .sp-val')].map((t) => t.textContent),
}));
check('3 Speed chart: two lines with a legend', sp.lines === 2 && sp.legend.join() === 'First word,Whole answer', JSON.stringify(sp));
await val(() => document.querySelector('#sChart').scrollIntoView({ block: 'center' }));
await sleep(150); // let the scroll event pass first
const pad = await val(() => { const r = document.querySelector('#sChart .sp-hit').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
await page.mouse.move(pad.x + pad.w * 0.3, pad.y + pad.h / 2);
await sleep(100);
tb = await tipBox();
check('3b Hovering the speed chart shows both values for that day', tb && /First word/.test(tb.text) && /Whole answer/.test(tb.text), tb?.text);
check('3c Crosshair shows', await val(() => document.querySelector('#sChart .sp-cross').getAttribute('visibility') === 'visible'));
await page.screenshot({ path: out('s-hover-speed.png') });
await page.mouse.move(5, 5);
await val(() => document.querySelector('#sChart .sp-hit').focus());
await sleep(80);
await val(() => scrollTo(0, 0)); // focus scrolls the chart back into view: the tooltip must survive that
await val(() => document.querySelector('#sChart .sp-hit').focus());
await sleep(150);
const before = (await tipBox())?.text;
await page.keyboard.press('ArrowLeft');
await sleep(80);
const after = (await tipBox())?.text;
check('3d Arrow keys move between days', before && after && before !== after, `${before} -> ${after}`);
await val(() => document.activeElement.blur());

// ---- ranked bars ----
const rb = await val(() => ({
  modes: [...document.querySelectorAll('#mBars .sp-hrow')].map((r) => r.innerText.replace(/\s+/g, ' ')),
  reasons: [...document.querySelectorAll('#rBars .sp-hrow')].map((r) => r.innerText.replace(/\s+/g, ' ')),
}));
check('4 Where answers came from: largest first', rb.modes.length === 3 && /documents/.test(rb.modes[0]), rb.modes.join(' | '));
check('4b Why 👎: two reasons', rb.reasons.length === 2, rb.reasons.join(' | '));
await val(() => document.querySelector('#mBars').scrollIntoView({ block: 'center' }));
await sleep(150);
const row = await val(() => { const r = document.querySelector('#mBars .sp-hrow').getBoundingClientRect(); return { x: r.x + 40, y: r.y + r.height / 2 }; });
await page.mouse.move(row.x, row.y);
await sleep(80);
tb = await tipBox();
check('4c Hovering a bar shows the count and %', tb && /%/.test(tb.text), tb?.text);
await page.mouse.move(5, 5);

// ---- tables ----
await val(() => document.querySelectorAll('details.sp-table').forEach((d) => { d.open = true; }));
const rowsN = await val(() => [...document.querySelectorAll('details.sp-table tbody')].map((b) => b.rows.length));
check('5 Both tables list all 14 days', rowsN.join() === '14,14', rowsN.join());
await page.screenshot({ path: out('s-desktop.png'), fullPage: true });
await val(() => document.querySelectorAll('details.sp-table').forEach((d) => { d.open = false; }));

// ---- dark ----
await val(() => localStorage.setItem('mitu-theme', 'dark'));
await page.goto(BASE + '/stats.html', { waitUntil: 'networkidle0' });
await page.waitForSelector('#kpis .sp-kpi');
const dark = await val(() => ({ theme: document.documentElement.dataset.theme, bg: getComputedStyle(document.body).backgroundColor, col: getComputedStyle(document.querySelector('#qChart .sp-col')).fill }));
check('6 Dark theme follows the chat page setting', dark.theme === 'dark' && dark.bg !== 'rgb(255, 255, 255)', JSON.stringify(dark));
await page.screenshot({ path: out('s-desktop-dark.png'), fullPage: true });

// ---- phone ----
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
await val(() => localStorage.removeItem('mitu-theme'));
await page.goto(BASE + '/stats.html', { waitUntil: 'networkidle0' });
await page.waitForSelector('#kpis .sp-kpi');
const ph = await val(() => ({ sw: document.scrollingElement.scrollWidth, cw: innerWidth, svgW: document.querySelector('#qChart svg').getAttribute('width'), every: document.querySelectorAll('#qChart .sp-tick').length }));
check('7 Phone: nothing wider than the screen', ph.sw <= ph.cw, JSON.stringify(ph));
const tap = await val(() => { const r = document.querySelectorAll('#qChart .sp-hit')[13].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
await page.touchscreen.tap(tap.x, tap.y);
await sleep(120);
tb = await tipBox();
check('7b Phone: tapping a day shows its tooltip on screen', tb && inView(tb), JSON.stringify(tb));
// the speed chart: a tap shows the day tapped; a second tap moves it
await val(() => document.querySelector('#sChart').scrollIntoView({ block: 'center' }));
await sleep(150);
const sp2 = await val(() => { const r = document.querySelector('#sChart .sp-hit').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
const dayAt = (k) => sp2.x + (k + 0.5) * (sp2.w / 14);
await page.touchscreen.tap(dayAt(2), sp2.y + sp2.h / 2);
await sleep(150);
const t1 = (await tipBox())?.text || '';
await page.touchscreen.tap(dayAt(9), sp2.y + sp2.h / 2);
await sleep(150);
const t2 = (await tipBox())?.text || '';
const named = await val(async () => (await (await fetch('/api/stats')).json()).days.map((d) => new Date(`${d.date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })));
check('7c Phone: tapping the speed chart shows the day tapped, then the next one tapped', t1.includes(named[2]) && t2.includes(named[9]), `${t1} | ${t2}`);
const dots = await val(() => ({ dots: document.querySelectorAll('#sChart .sp-dot').length }));
check('7d Phone: only the last and lone days keep a dot (4: 22 Nov and 5 Dec, both lines)', dots.dots === 4, JSON.stringify(dots));
await page.screenshot({ path: out('s-phone-speed.png') });
await val(() => scrollTo(0, 0));
await sleep(100);
await page.screenshot({ path: out('s-phone.png'), fullPage: true });

// ---- empty and failing server ----
const zero = await val(async () => {
  const s = await (await fetch('/api/stats')).json();
  s.days = s.days.map((d) => ({ ...d, questions: 0, firstWordMs: null, answerMs: null, up: 0, down: 0, uploads: 0 }));
  s.modes = {}; s.reasons = {}; s.firstWordAvgMs = null; s.answerAvgMs = null;
  return s;
});
await page.setRequestInterception(true);
let mode = 'empty';
page.on('request', (r) => {
  if (!r.url().endsWith('/api/stats')) return r.continue();
  if (mode === 'empty') return r.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(zero) });
  return r.respond({ status: 503, contentType: 'application/json', body: '{}' });
});
await page.goto(BASE + '/stats.html', { waitUntil: 'networkidle0' });
const empties = await val(() => [...document.querySelectorAll('.sp-empty')].map((e) => e.textContent));
check('8 A quiet fortnight says so in words (4 charts), no blank boxes', empties.length === 4, empties.join(' | '));
check('8b ...and the tiles show a dash, not 0.0 s', !/NaN|undefined|0\.0 s/.test(await val(() => document.querySelector('#kpis').innerText)));
await page.screenshot({ path: out('s-empty.png'), fullPage: true });
const errorsBefore = errors.length;
mode = 'fail';
await page.goto(BASE + '/stats.html', { waitUntil: 'networkidle0' });
check('8c A failing server gives a plain message', /Could not load the numbers/.test(await val(() => document.querySelector('#kpis').textContent)));

const real = errors.filter((e, i) => !(i >= errorsBefore && /status of 503/.test(e))); // the 503 is the one we sent on purpose
check('9 No page or console errors', real.length === 0, real.join(' || '));
await browser.close();
done();
