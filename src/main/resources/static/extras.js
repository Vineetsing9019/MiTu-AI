/* MiTu extras (5 Dec 2026): quick commands, quiz me, "only my documents", read-aloud voices with a
   pause/stop bar, Word export, the "?" shortcuts list, phone swipes and keyboard room, feedback reasons,
   and the offline app shell. Loaded after app.js and uses its helpers ($, esc, ask, addMsg, toast…). */

// ---------- quick commands: type "/" in the box ----------
const COMMANDS = [
  { cmd: '/summary', hint: 'Summarise my latest document', q: 'Summarise my latest document in 5 short bullet points, with the key numbers and names.' },
  { cmd: '/simple', hint: 'Explain the last answer simply', q: 'Explain your last answer again in very simple words, as if to a 12-year-old, with one everyday example.' },
  { cmd: '/notes', hint: 'Study notes from my document', q: 'Make short study notes from my latest document: headings, key points and definitions, easy to revise.' },
  { cmd: '/quiz', hint: 'Quiz me on my document (5 MCQs)', run: () => startQuiz() },
  { cmd: '/compare', hint: 'Compare my two newest documents', q: 'Compare my two newest documents.' },
  { cmd: '/help', hint: 'Show keyboard shortcuts and commands', run: () => openShortcuts() },
];

/** Runs "/summary" and friends; returns true when the text was a command. */
function runCommand(text) {
  const word = text.trim().split(/\s+/)[0].toLowerCase();
  const c = COMMANDS.find((x) => x.cmd === word);
  if (!c) return false;
  hideCommandList();
  if (c.run) c.run();
  else ask(c.q, true); // the chat already shows "/summary"; the full request goes to MiTu
  return true;
}

const cmdList = document.createElement('div');
cmdList.id = 'cmdList';
cmdList.className = 'menu cmd-list';
cmdList.setAttribute('role', 'listbox');
cmdList.hidden = true;
$('#ask').appendChild(cmdList);
let cmdPick = 0;
function hideCommandList() { cmdList.hidden = true; }
function showCommandList() {
  const v = $('#question').value;
  if (!v.startsWith('/') || /\s/.test(v)) return hideCommandList();
  const found = COMMANDS.filter((c) => c.cmd.startsWith(v.toLowerCase()));
  if (!found.length) return hideCommandList();
  cmdPick = Math.min(cmdPick, found.length - 1);
  cmdList.innerHTML = found.map((c, i) => `<button type="button" class="menu-item${i === cmdPick ? ' picked' : ''}" role="option" aria-selected="${i === cmdPick}" data-cmd="${c.cmd}">
      <b>${c.cmd}</b><small>${esc(c.hint)}</small></button>`).join('');
  cmdList.hidden = false;
}
$('#question').addEventListener('input', () => { cmdPick = 0; showCommandList(); });
$('#question').addEventListener('keydown', (e) => {
  if (cmdList.hidden) return;
  const items = [...cmdList.querySelectorAll('[data-cmd]')];
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    e.stopImmediatePropagation();
    cmdPick = (cmdPick + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    showCommandList();
  } else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    pickCommand(items[cmdPick].dataset.cmd);
  } else if (e.key === 'Escape') {
    e.stopImmediatePropagation();
    hideCommandList();
  }
}, true);
cmdList.addEventListener('click', (e) => { const b = e.target.closest('[data-cmd]'); if (b) pickCommand(b.dataset.cmd); });
function pickCommand(cmd) {
  $('#question').value = '';
  store.remove('mitu-draft');
  onTyping();
  hideCommandList();
  if (busy) { toast('Wait for this answer to finish'); return; }
  addMsg('user', esc(cmd));
  runCommand(cmd);
}

// ---------- quiz me ----------
async function startQuiz() {
  const chatId = sessionId; // the quiz goes to this chat, even if another one is open when it is ready
  $('#suggest').hidden = true;
  const row = addMsg('bot', '<span class="typing"><span></span><span></span><span></span></span><span class="step">Making a quiz from your document…</span>', false);
  const bubble = row.querySelector('.bubble');
  try {
    const quiz = await api('/api/quiz', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ count: 5 }) });
    bubble.innerHTML = quizHtml(quiz);
    row.dataset.quiz = JSON.stringify(quiz);
    saveMsg('bot', bubble.innerHTML, Number(row.dataset.t), `Quiz on ${quiz.doc}`, chatId);
  } catch (e) {
    bubble.innerHTML = `<span>${esc(e.message)}</span>`;
  }
  if (chatId === sessionId) follow(true);
}
function quizHtml(quiz) {
  return `<div class="quiz" data-score="0" data-done="0" data-total="${quiz.questions.length}">
    <p class="quiz-title"><b>Quiz:</b> ${esc(quiz.doc)} · ${quiz.questions.length} questions</p>
    ${quiz.questions.map((q, i) => `<fieldset class="quiz-q" data-answer="${q.answer}">
      <legend>${i + 1}. ${esc(q.q)}</legend>
      ${q.options.map((o, j) => `<button type="button" class="quiz-opt" data-i="${j}">${String.fromCharCode(65 + j)}. ${esc(o)}</button>`).join('')}
      <p class="quiz-why" hidden>${esc(q.why || '')}</p>
    </fieldset>`).join('')}
    <p class="quiz-score" hidden></p>
  </div>`;
}
$('#messages').addEventListener('click', (e) => {
  const opt = e.target.closest('.quiz-opt');
  if (!opt) return;
  const q = opt.closest('.quiz-q');
  if (q.dataset.picked) return;
  const right = Number(q.dataset.answer);
  const pick = Number(opt.dataset.i);
  q.dataset.picked = String(pick);
  q.querySelectorAll('.quiz-opt').forEach((b) => {
    b.disabled = true;
    if (Number(b.dataset.i) === right) b.classList.add('right');
  });
  if (pick !== right) opt.classList.add('wrong');
  q.querySelector('.quiz-why').hidden = !q.querySelector('.quiz-why').textContent;
  const quiz = q.closest('.quiz');
  quiz.dataset.done = String(Number(quiz.dataset.done) + 1);
  if (pick === right) quiz.dataset.score = String(Number(quiz.dataset.score) + 1);
  if (quiz.dataset.done === quiz.dataset.total) {
    const s = Number(quiz.dataset.score);
    const n = Number(quiz.dataset.total);
    const line = quiz.querySelector('.quiz-score');
    line.hidden = false;
    line.textContent = `Your score: ${s} / ${n} ${s === n ? '🏆 Perfect!' : s >= n * 0.6 ? '👏 Well done!' : '📖 Read it once more and try /quiz again.'}`;
  }
  // Keep the answered quiz in the saved chat.
  const row = q.closest('.msg');
  const t = Number(row.dataset.t);
  updateChat(sessionId, (c) => { const m = c.msgs.find((x) => x.who === 'bot' && x.t === t); if (m) m.html = row.querySelector('.bubble').innerHTML; });
});

// ---------- "Only my documents" (in the + menu) ----------
settings.docsOnly = store.get('mitu-docs-only') === 'on';
const docsOnly = $('#docsOnly');
if (docsOnly) {
  docsOnly.checked = settings.docsOnly;
  docsOnly.addEventListener('change', () => {
    settings.docsOnly = docsOnly.checked;
    store.set('mitu-docs-only', docsOnly.checked ? 'on' : 'off');
    $('#docsOnlyBadge').hidden = !docsOnly.checked;
    toast(docsOnly.checked ? 'MiTu answers only from your documents' : 'MiTu can use general knowledge and the web again');
  });
  $('#docsOnlyBadge').hidden = !settings.docsOnly;
  $('#docsOnlyBadge').addEventListener('click', () => { docsOnly.click(); });
}

// ---------- read aloud: voice, speed, and a pause / stop bar ----------
const speechBar = document.createElement('div');
speechBar.className = 'speech-bar';
speechBar.hidden = true;
speechBar.innerHTML = `<span>${ICON.speaker} Reading aloud</span>
  <button type="button" class="small-btn" data-sp="pause">Pause</button>
  <button type="button" class="small-btn" data-sp="stop">Stop</button>`;
document.body.appendChild(speechBar);
speechBar.addEventListener('click', (e) => {
  const b = e.target.closest('[data-sp]');
  if (!b) return;
  const synth = window.speechSynthesis;
  if (b.dataset.sp === 'stop') { synth.cancel(); speechBar.hidden = true; return; }
  if (synth.paused) { synth.resume(); b.textContent = 'Pause'; } else { synth.pause(); b.textContent = 'Resume'; }
});
/** Sets the chosen voice and speed on an utterance and shows the bar while it plays (used by app.js). */
function voiceUp(u) {
  const name = store.get('mitu-voice');
  const v = name && speechSynthesis.getVoices().find((x) => x.name === name);
  if (v) { u.voice = v; u.lang = v.lang; }
  u.rate = Number(store.get('mitu-rate')) || 1;
  speechBar.hidden = false;
  speechBar.querySelector('[data-sp=pause]').textContent = 'Pause';
  const end = u.onend;
  u.onend = u.onerror = (ev) => { speechBar.hidden = true; end?.(ev); };
}
function openVoices() {
  const voices = speechSynthesis.getVoices().filter((v) => /^(en|hi|mr)/i.test(v.lang));
  const cur = store.get('mitu-voice') || '';
  const rate = Number(store.get('mitu-rate')) || 1;
  const box = sheet('Read-aloud voice', `
    <label class="field">Voice
      <select id="voicePick"><option value="">Browser default</option>${voices.map((v) => `<option ${v.name === cur ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}</select>
    </label>
    <label class="field">Speed <output id="rateOut">${rate.toFixed(1)}×</output>
      <input id="ratePick" type="range" min="0.6" max="1.6" step="0.1" value="${rate}">
    </label>
    <div class="sheet-acts"><button type="button" class="small-btn" id="voiceTest">Test</button><button type="button" class="primary-btn" data-close>Done</button></div>`);
  box.querySelector('#ratePick').addEventListener('input', (e) => { box.querySelector('#rateOut').textContent = Number(e.target.value).toFixed(1) + '×'; store.set('mitu-rate', e.target.value); });
  box.querySelector('#voicePick').addEventListener('change', (e) => store.set('mitu-voice', e.target.value));
  box.querySelector('#voiceTest').addEventListener('click', () => {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance('Hi, I am MiTu. This is how I sound.');
    u.lang = 'en-IN';
    voiceUp(u);
    speechSynthesis.speak(u);
  });
}
$('#voiceSettings')?.addEventListener('click', () => { setMenu(plusBtn, plusMenu, false); openVoices(); });
if (!('speechSynthesis' in window)) $('#voiceSettings')?.setAttribute('hidden', '');

// ---------- a small sheet (dialog) for voices, shortcuts and feedback ----------
function sheet(title, inner) {
  document.querySelector('.sheet-wrap')?.remove();
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="sheet-head"><h2>${esc(title)}</h2><button type="button" class="round ghost" data-close aria-label="Close">${ICON.x}</button></div>${inner}</div>`;
  const close = () => { wrap.remove(); $('#question').focus(); };
  wrap.close = close;
  wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('[data-close]')) close(); });
  wrap.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  document.body.appendChild(wrap);
  wrap.querySelector('select, input, button:not([data-close])')?.focus();
  return wrap;
}

// Esc closes an open sheet wherever the focus is.
document.addEventListener('keydown', (e) => {
  const open = document.querySelector('.sheet-wrap');
  if (e.key === 'Escape' && open) { e.stopImmediatePropagation(); open.close(); }
}, true);

// ---------- "?" lists every shortcut and command ----------
function openShortcuts() {
  const keys = [
    ['Enter', 'Send'], ['Shift + Enter', 'New line'], ['↑ in an empty box', 'Your last question again'],
    ['Ctrl + K', 'New chat'], ['/', 'Jump to the box (or start a command)'], ['Esc', 'Close a menu or the chats'], ['?', 'This list'],
  ];
  sheet('Shortcuts and commands', `<table class="keys">${keys.map(([k, d]) => `<tr><td><kbd>${esc(k)}</kbd></td><td>${esc(d)}</td></tr>`).join('')}</table>
    <p class="h">Commands (type in the box)</p>
    <table class="keys">${COMMANDS.map((c) => `<tr><td><kbd>${c.cmd}</kbd></td><td>${esc(c.hint)}</td></tr>`).join('')}</table>`);
}
document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
  if (e.key === '?' && !typing && !e.ctrlKey && !e.metaKey) { e.preventDefault(); openShortcuts(); }
});
$('#helpBtn')?.addEventListener('click', openShortcuts);

// ---------- 👎 asks what was wrong ----------
// Only the choice is kept (counted on the stats page), so there is no box to type in: nobody would read it.
const REASONS = ['Wrong answer', 'Not from my document', 'Too long', 'Hard to understand', 'Too slow'];
function askReason(btn, mode) {
  const box = sheet('What was wrong?', `<div class="reason-chips">${REASONS.map((r) => `<button type="button" class="qchip" data-r="${esc(r)}">${esc(r)}</button>`).join('')}</div>
    <p class="sheet-note">Only your choice is counted. Your question and the answer are not kept.</p>
    <div class="sheet-acts"><button type="button" class="small-btn" data-close>Skip</button><button type="button" class="primary-btn" id="reasonSend">Send</button></div>`);
  let picked = '';
  box.querySelector('.reason-chips').addEventListener('click', (e) => {
    const c = e.target.closest('[data-r]');
    if (!c) return;
    picked = c.dataset.r;
    box.querySelectorAll('[data-r]').forEach((x) => x.classList.toggle('chosen', x === c));
  });
  const send = (reason) => {
    fetch('/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vote: 'down', mode, reason }) }).catch(() => {});
  };
  box.querySelector('#reasonSend').addEventListener('click', () => {
    send(picked);
    box.remove();
    toast('Thanks, that helps MiTu get better');
  });
  // Skip still counts the 👎.
  box.querySelector('.sheet-acts [data-close]').addEventListener('click', () => send(''), { once: true });
  btn.parentElement.querySelectorAll('[data-act=up], [data-act=down]').forEach((x) => { x.disabled = true; });
  btn.classList.add('chosen');
}

// ---------- Save as Word ----------
function exportWord() {
  const chat = openChat();
  if (!chat) return;
  const body = chat.msgs.map((m) => {
    const doc = new DOMParser().parseFromString(m.html, 'text/html').body;
    doc.querySelectorAll('.acts, .follow-ups, .copy-code, .small-btn, button').forEach((x) => x.remove());
    return `<h3 style="color:${m.who === 'user' ? '#555' : '#6d5dfc'}">${m.who === 'user' ? 'You' : 'MiTu'}</h3>${doc.innerHTML}`;
  }).join('<hr>');
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
    <head><meta charset="utf-8"><title>${esc(chat.title)}</title><style>body{font-family:Calibri,Arial,sans-serif;font-size:11pt}pre{background:#f3f1ff;padding:6pt}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:3pt 6pt}</style></head>
    <body><h1>${esc(chat.title)}</h1><p style="color:#777">MiTu AI · ${esc(new Date().toLocaleString())}</p>${body}</body></html>`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿', html], { type: 'application/msword' }));
  a.download = `mitu-chat-${new Date().toISOString().slice(0, 10)}.doc`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------- phone: swipe right for the chats, swipe left to close them, and room above the keyboard ----------
// A swipe from the very edge is the phone's own Back gesture (iPhone Safari, Android), so ours starts
// further in: anywhere in the left half, but not on a box that scrolls sideways or takes typing.
const SWIPE_EDGE = 24;
const NO_SWIPE = 'input, textarea, select, pre, .table-wrap, .tabs, .code-row, .cmd-list, .sheet-wrap, .speech-bar';
let swipe = null;
document.addEventListener('touchstart', (e) => {
  swipe = null;
  if (!isPhone() || e.touches.length !== 1 || e.target.closest?.(NO_SWIPE)) return;
  const t = e.touches[0];
  const open = historyOpen();
  if (open || (t.clientX > SWIPE_EDGE && t.clientX < innerWidth / 2)) swipe = { x: t.clientX, y: t.clientY, open };
}, { passive: true });
document.addEventListener('touchend', (e) => {
  if (!swipe) return;
  const t = e.changedTouches[0];
  const dx = t.clientX - swipe.x;
  const dy = Math.abs(t.clientY - swipe.y);
  const { open } = swipe;
  swipe = null;
  if (Math.abs(dx) < 70 || dy > Math.abs(dx) / 2 || String(getSelection?.() || '')) return; // far, mostly sideways, not selecting text
  if (dx > 0 && !open) toggleHistory(true);
  else if (dx < 0 && open) toggleHistory(false);
}, { passive: true });
document.addEventListener('touchcancel', () => { swipe = null; }, { passive: true });
if (window.visualViewport) {
  const room = () => {
    const kb = Math.max(0, window.innerHeight - visualViewport.height - visualViewport.offsetTop);
    document.documentElement.style.setProperty('--kb', kb + 'px');
    if (kb > 80 && document.activeElement === $('#question')) follow(true);
  };
  visualViewport.addEventListener('resize', room);
  visualViewport.addEventListener('scroll', room);
}

// ---------- the app shell is kept on the device, so MiTu opens instantly (and offline) ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
