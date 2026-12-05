/* MiTu's usage and speed page (5 Dec 2026): headline tiles, questions per day (columns), how fast answers
   come (first word vs whole answer, two lines on one axis), where answers came from and why answers got a 👎
   (ranked bars). Every chart has a hover and keyboard tooltip and a table view. Plain SVG, no chart library.
   Names and labels go in with textContent only. */
(() => {
  const $ = (s) => document.querySelector(s);
  try { const t = localStorage.getItem('mitu-theme'); if (t) document.documentElement.dataset.theme = t; } catch { /* private mode */ }

  const NS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
  }
  function h(tag, cls, text, parent) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  function label(parent, x, y, text, cls, anchor = 'middle') {
    const t = svg('text', { x, y, class: cls, 'text-anchor': anchor }, parent);
    t.textContent = text;
    return t;
  }

  const MODES = { ai: 'From your documents', general: 'General knowledge and chat', web: 'From the web', offline: 'Offline (no AI key)', unknown: 'Other' };
  const int = (n) => Number(n).toLocaleString('en-IN');
  const secs = (ms) => (ms == null ? '–' : `${(ms / 1000).toFixed(1)} s`);
  const day = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const short = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const dayNum = (iso) => String(Number(iso.slice(8, 10)));

  // ---------- one tooltip for the whole page: the value first, then what it is ----------
  const tip = $('#tip');
  function showTip(rect, title, rows) {
    tip.replaceChildren();
    if (title) h('div', 'sp-tip-title', title, tip);
    for (const r of rows) {
      const row = h('div', 'sp-tip-row', null, tip);
      if (r.key) h('i', `sp-key ${r.key}`, null, row);
      h('b', null, r.value, row);
      if (r.label) h('span', null, r.label, row);
    }
    tip.hidden = false;
    const w = tip.offsetWidth;
    const ht = tip.offsetHeight;
    const x = Math.max(8, Math.min(rect.left + rect.width / 2 - w / 2, innerWidth - w - 8));
    let y = rect.top - ht - 8;
    if (y < 8) y = rect.bottom + 8;
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  }
  const hideTip = () => { tip.hidden = true; };
  // A tooltip opened by keyboard focus follows its chart through a scroll (the browser scrolls a focused part
  // into view right after focusing it); one opened by the pointer goes away.
  let focused = null;
  addEventListener('scroll', () => {
    const r = focused && document.activeElement?.getBoundingClientRect();
    if (r && r.bottom > 0 && r.top < innerHeight) focused(); else hideTip();
  }, { passive: true });
  /** Pointer and keyboard both open the tooltip: show() on enter or focus, hide() on leave or blur. A finger
      "leaves" the moment it lifts, so a tap keeps its tooltip until the next tap somewhere else. */
  function wire(el, show, hide) {
    el.addEventListener('pointerenter', show);
    el.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') hide(); });
    el.addEventListener('focus', () => { focused = show; show(); });
    el.addEventListener('blur', () => { focused = null; hide(); });
  }

  /** Clean tick values from 0 to at least max: steps of 1, 2, 2.5 or 5 times a power of ten. */
  function ticks(max, whole) {
    const top = max > 0 ? max : 1;
    const raw = top / 3;
    const pow = 10 ** Math.floor(Math.log10(raw));
    let step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw);
    if (whole) step = Math.max(1, Math.ceil(step));
    const out = [];
    for (let v = 0; v < top + step - 1e-9; v += step) out.push(Number(v.toFixed(4)));
    return out;
  }
  const tickText = (v, step) => (step < 1 ? v.toFixed(1) : int(v));

  /** Frame shared by both day charts: hairline grid, y ticks, day numbers along the bottom. */
  function frame(box, days, maxValue, whole, right) {
    box.replaceChildren();
    const W = Math.max(280, box.clientWidth);
    const H = 236;
    const m = { l: 36, r: right, t: 20, b: 26 };
    const pw = W - m.l - m.r;
    const ph = H - m.t - m.b;
    const t = ticks(maxValue, whole);
    const top = t[t.length - 1];
    const s = svg('svg', { width: W, height: H }, box);
    const band = pw / days.length;
    const f = { s, W, H, m, pw, ph, band, x: (i) => m.l + band * i + band / 2, y: (v) => m.t + ph - (v / top) * ph };
    for (const v of t) {
      svg('line', { x1: m.l, x2: W - m.r, y1: f.y(v), y2: f.y(v), class: v === 0 ? 'sp-base' : 'sp-grid' }, s);
      label(s, m.l - 6, f.y(v) + 4, tickText(v, t[1] - t[0]), 'sp-tick', 'end');
    }
    const every = band >= 22 ? 1 : 2;
    days.forEach((d, i) => {
      if ((days.length - 1 - i) % every === 0) label(s, f.x(i), H - 8, dayNum(d.date), 'sp-tick');
    });
    return f;
  }

  // ---------- questions per day: columns ----------
  function questions(days) {
    const box = $('#qChart');
    const vals = days.map((d) => d.questions);
    const max = Math.max(...vals);
    if (!max) {
      box.replaceChildren(h('p', 'sp-empty', 'No questions yet in the last 14 days. Ask MiTu something and come back.'));
      return;
    }
    const f = frame(box, days, max, true, 8);
    const s = f.s;
    s.setAttribute('role', 'group');
    s.setAttribute('aria-label', `Questions per day, last 14 days. Busiest day: ${int(max)}.`);
    const bw = Math.min(24, f.band * 0.62);
    const busiest = vals.indexOf(max);
    days.forEach((d, i) => {
      const v = vals[i];
      const x0 = f.x(i) - bw / 2;
      const y0 = f.y(0);
      const yt = f.y(v);
      let col = null;
      if (v > 0) {
        const r = Math.min(4, y0 - yt, bw / 2);
        col = svg('path', { d: `M${x0},${y0} V${yt + r} Q${x0},${yt} ${x0 + r},${yt} H${x0 + bw - r} Q${x0 + bw},${yt} ${x0 + bw},${yt + r} V${y0} Z`, class: 'sp-col' }, s);
      }
      // Selective labels: the busiest day and today.
      if (v > 0 && (i === busiest || i === days.length - 1)) label(s, f.x(i), yt - 6, int(v), 'sp-val');
      const hit = svg('rect', { x: f.m.l + f.band * i, y: f.m.t, width: f.band, height: f.ph, class: 'sp-hit', tabindex: '0', role: 'img', 'aria-label': `${day(d.date)}: ${int(v)} question${v === 1 ? '' : 's'}` }, s);
      const on = () => {
        s.classList.add('hovering');
        col?.classList.add('on');
        const b = s.getBoundingClientRect();
        showTip({ left: b.left + x0, width: bw, top: b.top + yt - 18, bottom: b.top + y0 }, day(d.date), [{ value: int(v), label: v === 1 ? 'question' : 'questions' }]);
      };
      const off = () => { s.classList.remove('hovering'); col?.classList.remove('on'); hideTip(); };
      wire(hit, on, off);
    });
  }

  // ---------- how fast: first word (the point) and whole answer (context), one axis in seconds ----------
  const SPEED = [
    { key: 'firstWordMs', name: 'First word', cls: 'accent' },
    { key: 'answerMs', name: 'Whole answer', cls: 'muted' },
  ];
  function speed(days) {
    const box = $('#sChart');
    const legend = $('#sLegend');
    const all = days.flatMap((d) => SPEED.map((sr) => d[sr.key])).filter((v) => v != null);
    legend.replaceChildren();
    if (!all.length) {
      box.replaceChildren(h('p', 'sp-empty', 'No answers timed yet in the last 14 days.'));
      return;
    }
    for (const sr of SPEED) {
      const item = h('span', 'sp-leg', null, legend);
      h('i', `sp-key ${sr.cls}`, null, item);
      item.append(sr.name);
    }
    const f = frame(box, days, Math.max(...all) / 1000, false, 56);
    const s = f.s;
    s.setAttribute('role', 'group');
    s.setAttribute('aria-label', 'Average seconds to the first word and to the whole answer, per day');
    const ends = [];
    for (const sr of SPEED) {
      // A day without answers breaks the line instead of drawing a made-up value.
      let path = '';
      let pen = false;
      days.forEach((d, i) => {
        const v = d[sr.key];
        if (v == null) { pen = false; return; }
        path += `${pen ? 'L' : 'M'}${f.x(i)},${f.y(v / 1000)} `;
        pen = true;
      });
      svg('path', { d: path.trim(), class: `sp-line ${sr.cls}` }, s);
      const has = (i) => i >= 0 && i < days.length && days[i][sr.key] != null;
      const roomy = f.band >= 28; // on a phone a dot every 17px hides the line between them
      days.forEach((d, i) => {
        const lone = !has(i - 1) && !has(i + 1);
        const last = !days.slice(i + 1).some((n) => n[sr.key] != null);
        if (has(i) && (roomy || lone || last)) svg('circle', { cx: f.x(i), cy: f.y(d[sr.key] / 1000), r: 4, class: `sp-dot ${sr.cls}` }, s);
      });
      const last = days.map((d) => d[sr.key]).findLastIndex((v) => v != null);
      if (last >= 0) ends.push({ x: f.x(last), y: f.y(days[last][sr.key] / 1000), text: secs(days[last][sr.key]) });
    }
    // End labels only when they don't collide; the legend and the tooltip always carry the values.
    const apart = ends.length < 2 || Math.abs(ends[0].y - ends[1].y) >= 14;
    if (apart) for (const e of ends) label(s, e.x + 8, e.y + 4, e.text, 'sp-val', 'start');

    const cross = svg('line', { y1: f.m.t, y2: f.m.t + f.ph, class: 'sp-cross', visibility: 'hidden' }, s);
    const pad = svg('rect', { x: f.m.l, y: f.m.t, width: f.pw, height: f.ph, class: 'sp-hit', tabindex: '0', role: 'img', 'aria-label': 'Speed per day: use the arrow keys to move between days' }, s);
    let at = days.length - 1;
    const show = (i) => {
      at = Math.max(0, Math.min(days.length - 1, i));
      const x = f.x(at);
      cross.setAttribute('x1', x);
      cross.setAttribute('x2', x);
      cross.setAttribute('visibility', 'visible');
      const b = s.getBoundingClientRect();
      const ys = SPEED.map((sr) => days[at][sr.key]).filter((v) => v != null).map((v) => f.y(v / 1000));
      const top = ys.length ? Math.min(...ys) : f.m.t;
      showTip({ left: b.left + x - 1, width: 2, top: b.top + top, bottom: b.top + f.m.t + f.ph }, day(days[at].date),
        SPEED.map((sr) => ({ key: sr.cls, value: secs(days[at][sr.key]), label: sr.name })));
    };
    const hide = () => { cross.setAttribute('visibility', 'hidden'); hideTip(); };
    const pick = (e) => show(Math.round((e.clientX - s.getBoundingClientRect().left - f.m.l - f.band / 2) / f.band));
    wire(pad, () => show(at), hide);
    pad.addEventListener('pointermove', pick);
    pad.addEventListener('pointerdown', pick); // a tap shows the day tapped, not the last one shown
    pad.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); show(at + (e.key === 'ArrowLeft' ? -1 : 1)); }
    });
  }

  // ---------- ranked bars: one hue, largest first, the number at the end of each row ----------
  function ranked(box, entries, unit, empty) {
    box.replaceChildren();
    const rows = entries.filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
    if (!rows.length) { h('p', 'sp-empty', empty, box); return; }
    const max = rows[0][1];
    const total = rows.reduce((a, [, n]) => a + n, 0);
    for (const [name, n] of rows) {
      const pct = Math.round((100 * n) / total);
      const row = h('div', 'sp-hrow', null, box);
      row.tabIndex = 0;
      row.setAttribute('aria-label', `${name}: ${int(n)} ${unit}, ${pct}%`);
      const head = h('div', 'sp-hhead', null, row);
      h('span', 'sp-hname', name, head);
      h('b', 'sp-hval', int(n), head);
      const bar = h('div', 'sp-hbar', null, row);
      bar.style.width = `${Math.max(1.5, (100 * n) / max)}%`;
      const on = () => showTip(bar.getBoundingClientRect(), name, [{ value: `${int(n)} ${unit}`, label: `${pct}% of all` }]);
      wire(row, on, hideTip);
    }
  }

  // ---------- tables: every number without hovering ----------
  function table(box, head, rows) {
    const t = h('table');
    const tr = h('tr', null, null, h('thead', null, null, t));
    head.forEach((c) => h('th', null, c, tr));
    const body = h('tbody', null, null, t);
    rows.forEach((r) => { const row = h('tr', null, null, body); r.forEach((c) => h('td', null, c, row)); });
    box.replaceChildren(t);
  }

  function tile(value, name, note) {
    const t = h('div', 'sp-kpi');
    h('b', null, value, t);
    h('span', null, name, t);
    if (note) h('small', null, note, t);
    return t;
  }

  function uptime(min) {
    if (min < 60) return `${min} min`;
    if (min < 48 * 60) return `${Math.floor(min / 60)} h ${min % 60} min`;
    return `${Math.floor(min / 1440)} days`;
  }

  let data = null;
  function render() {
    if (!data) return;
    const s = data;
    const days = s.days;
    const sum = (k) => days.reduce((a, d) => a + d[k], 0);
    const up = sum('up');
    const down = sum('down');
    const today = days[days.length - 1];
    $('#range').textContent = `${short(days[0].date)} – ${short(today.date)} · updates every 30 s`;
    $('#kpis').replaceChildren(
      tile(int(sum('questions')), 'questions', `today: ${int(today.questions)}`),
      tile(secs(s.firstWordAvgMs), 'to the first word', 'average, streamed'),
      tile(secs(s.answerAvgMs), 'to the whole answer', 'average'),
      tile(up + down ? `${Math.round((100 * up) / (up + down))}%` : '–', 'rated helpful', up + down ? `👍 ${int(up)} · 👎 ${int(down)}` : 'no ratings yet'),
      tile(int(sum('uploads')), 'documents uploaded', `${int(s.documents)} kept now`),
      tile(s.readySeconds >= 0 ? `${s.readySeconds} s` : '–', 'server start',
        s.cds === 'on' ? 'Class Data Sharing on' : s.cds === 'off' ? 'Class Data Sharing not used' : 'Java ' + s.javaVersion),
      tile(s.storage === 'postgres' ? 'Postgres' : 'Disk', 'storage',
        !s.saving ? 'database unreachable: not saving' : s.storage === 'postgres' ? 'kept across restarts' : 'cleared when the free server restarts'),
      tile(`${s.answerCacheHitRate}%`, 'answers from cache', 'repeated first questions, since start'),
      tile(uptime(s.uptimeMinutes), 'up without a restart', s.aiOn ? (s.breakerOpen ? 'AI resting after errors' : 'AI healthy') : 'AI off'),
    );
    $('#qSub').textContent = `Busiest day: ${int(Math.max(...days.map((d) => d.questions)))} · today: ${int(today.questions)}`;
    questions(days);
    table($('#qTable'), ['Day', 'Questions', 'Uploads', '👍', '👎'],
      days.slice().reverse().map((d) => [day(d.date), int(d.questions), int(d.uploads), int(d.up), int(d.down)]));
    speed(days);
    table($('#sTable'), ['Day', 'First word', 'Whole answer'], days.slice().reverse().map((d) => [day(d.date), secs(d.firstWordMs), secs(d.answerMs)]));
    ranked($('#mBars'), Object.entries(s.modes).map(([k, n]) => [MODES[k] || k, n]), 'answers', 'No answers yet in the last 14 days.');
    ranked($('#rBars'), Object.entries(s.reasons), 'times', 'No 👎 in the last 14 days.');
  }

  async function load() {
    const main = $('#main');
    main.classList.add('loading'); // the old numbers stay, dimmed, until the new ones come
    try {
      const r = await fetch('/api/stats', { cache: 'no-store' });
      if (!r.ok) throw new Error(`error ${r.status}`);
      data = await r.json();
      render();
    } catch (e) {
      if (!data) $('#kpis').replaceChildren(h('p', 'sp-empty', `Could not load the numbers (${e.message}). MiTu may be waking up: try again in a minute.`));
    } finally {
      main.classList.remove('loading');
      main.setAttribute('aria-busy', 'false');
    }
  }

  let resize;
  addEventListener('resize', () => { clearTimeout(resize); resize = setTimeout(render, 150); });
  load();
  setInterval(() => { if (document.visibilityState === 'visible') load(); }, 30_000);
})();
