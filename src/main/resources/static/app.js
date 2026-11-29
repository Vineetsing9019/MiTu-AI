/* MiTu AI – web page logic: chat, documents and anime art. */
const $ = (s) => document.querySelector(s);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  remove(k) { try { localStorage.removeItem(k); } catch { /* private mode */ } },
};

/* Your private workspace: a random id kept in this browser and sent with every API call
   (X-Mitu-User header). The server only shows, searches and opens this id's documents. */
const userId = store.get('mitu-user') || newId();
store.set('mitu-user', userId);
const nativeFetch = window.fetch.bind(window);
window.fetch = (url, opts = {}) => {
  if (typeof url === 'string' && url.startsWith('/api/')) {
    opts = { ...opts, headers: { ...(opts.headers || {}), 'X-Mitu-User': userId } };
  }
  return nativeFetch(url, opts);
};

// ---------- theme (light / dark / device) ----------
const themeBtn = $('#theme');
const savedTheme = store.get('mitu-theme');
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
themeBtn?.addEventListener('click', () => {
  const now = document.documentElement.dataset.theme;
  const dark = now === 'dark' || (!now && matchMedia('(prefers-color-scheme: dark)').matches);
  const next = dark ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  store.set('mitu-theme', next);
});

// ---------- tabs ----------
document.querySelectorAll('.tab').forEach((t) =>
  t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
    document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === t.dataset.tab));
    store.set('mitu-tab', t.dataset.tab);
  })
);
const savedTab = store.get('mitu-tab');
if (savedTab) document.querySelector(`.tab[data-tab="${savedTab}"]`)?.click();

// ---------- status ----------
let aiOn = false;
async function loadStatus() {
  try {
    const s = await (await fetch('/api/status')).json();
    aiOn = s.aiOn;
    const pill = $('#status');
    pill.textContent = s.aiOn ? `● AI on · ${s.chatModel}` : '● Offline mode (no API key)';
    pill.className = 'pill ' + (s.aiOn ? 'on' : 'off');
    renderStyles(s.styles);
  } catch {
    $('#status').textContent = 'Server not reachable';
  }
}

// ---------- API helper ----------
/* Calls the server and returns its JSON. Turns every kind of failure into a sentence a person
   understands: Render's free plan sleeps and restarts, and then answers with an HTML page
   (502/503) instead of JSON. */
const OFFLINE_TEXT = "You're offline. Connect to the internet, then send your message again.";
const UNREACHABLE_TEXT = "Can't reach MiTu right now. Check your internet, or wait a moment: the server may be waking up.";

/* Turns any network failure into a sentence the user understands. */
function networkError(e) {
  return new Error(navigator.onLine === false ? OFFLINE_TEXT : UNREACHABLE_TEXT);
}

async function api(url, options = {}) {
  let res;
  try {
    res = await fetch(url, options);
  } catch (e) {
    throw networkError(e);
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : {}; } catch { /* not JSON: a proxy or error page */ }
  if (res.ok && data) return data;
  if (data && data.message) throw new Error(data.message);
  if ([502, 503, 504].includes(res.status)) throw new Error('MiTu is waking up or updating. Please try again in about a minute.');
  if (res.status === 413) throw new Error('That file is too big (20 MB max).');
  throw new Error(`Something went wrong (error ${res.status}). Please try again.`);
}

// ---------- chat ----------
let sessionId = store.get('mitu-session') || newId();
store.set('mitu-session', sessionId);
function newId() {
  return crypto.randomUUID ? crypto.randomUUID() : 'u' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/* Answers are plain text with a little Markdown: headings, bullets, numbered lists, **bold**, _italic_,
   `inline code`, fenced ``` code blocks (with a Copy button) and links. Everything is escaped first. */
function markdown(text) {
  const lines = esc(text).split('\n');
  let html = '', list = null, code = null;
  const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const raw of lines) {
    if (/^\s*```/.test(raw)) {
      if (code !== null) { html += `${code}</code></pre>`; code = null; }
      else { closeList(); code = '<pre class="code"><button type="button" class="copy-code">Copy code</button><code>'; }
      continue;
    }
    if (code !== null) { code += raw + '\n'; continue; }
    const line = raw
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]*[^\s<).,!?;:])/g,'$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>')
      .replace(/(^|\s)_([^_]+)_(?=\s|$|[.,!?])/g, '$1<i>$2</i>');
    const head = line.match(/^\s*#{1,6}\s+(.*)/);
    if (head) { closeList(); html += `<p class="h"><b>${head[1]}</b></p>`; continue; }
    const num = line.match(/^\s*\d+\.\s+(.*)/);
    const bullet = line.match(/^\s*[-*•]\s+(.*)/);
    if (num || bullet) {
      const kind = num ? 'ol' : 'ul';
      if (list !== kind) { closeList(); html += `<${kind}>`; list = kind; }
      html += `<li>${(num || bullet)[1]}</li>`;
      continue;
    }
    closeList();
    if (line.trim()) html += `<p>${line}</p>`;
  }
  if (code !== null) html += `${code}</code></pre>`;
  closeList();
  return html;
}

/* The chat only follows new text while you are near the bottom, so reading an older answer isn't
   interrupted. A user's own message always scrolls into view. */
const messagesBox = () => $('#messages');
const nearBottom = () => { const m = messagesBox(); return m.scrollHeight - m.scrollTop - m.clientHeight < 80; };
function follow(force = false) {
  if (force || nearBottom()) messagesBox().scrollTop = messagesBox().scrollHeight;
  $('#jump').hidden = nearBottom();
}
const clock = (t) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

function addMsg(who, html, save = true, t = Date.now()) {
  const row = document.createElement('div');
  row.className = `msg ${who}`;
  row.innerHTML = `<div class="bubble">${html}</div><time class="stamp" datetime="${new Date(t).toISOString()}">${clock(t)}</time>`;
  $('#messages').appendChild(row);
  follow(who === 'user');
  if (save && !html.includes('class="typing"')) saveMsg(who, html, t);
  return row;
}

/* ---------- chat history ----------
   Every conversation is kept in this browser (localStorage), newest first, so a refresh
   doesn't lose it and an old chat can be opened again from "Chat history".
   Only finished messages are saved: the newest 20 chats, each with its last 60 messages.
   Each chat keeps its own sessionId, so the server still remembers it for follow-ups. */
const CHATS_KEY = 'mitu-chats';
const MAX_CHATS = 20;
const MAX_MSGS = 60;
const welcomeHtml = $('#messages').innerHTML;

function loadChats() {
  try { return JSON.parse(store.get(CHATS_KEY) || '[]'); } catch { return []; }
}
function saveChats(list) {
  store.set(CHATS_KEY, JSON.stringify(list.slice(0, MAX_CHATS)));
}
const hasQuestion = (chat) => chat.msgs.some((m) => m.who === 'user');

// Message HTML to plain text, without loading any images it contains.
function plainText(html) {
  return new DOMParser().parseFromString(html, 'text/html').body.textContent.trim();
}
// A chat is named after its first question.
function titleFrom(msgs) {
  const first = msgs.find((m) => m.who === 'user');
  const t = first ? plainText(first.html) : 'New chat';
  return t.length > 60 ? t.slice(0, 57) + '…' : t;
}

function saveMsg(who, html, t = Date.now()) {
  const list = loadChats();
  let chat = list.find((c) => c.id === sessionId);
  if (chat) list.splice(list.indexOf(chat), 1);
  else chat = { id: sessionId, msgs: [] };
  chat.msgs = [...chat.msgs, { who, html, t }].slice(-MAX_MSGS);
  chat.title = titleFrom(chat.msgs);
  chat.updated = Date.now();
  saveChats([chat, ...list]); // the chat just used moves to the top
  renderHistory();
}

// The older version kept a single chat under 'mitu-chat': move it into the list once.
(function moveOldChat() {
  const old = store.get('mitu-chat');
  if (old === null) return;
  try {
    const msgs = JSON.parse(old);
    const list = loadChats();
    if (msgs.length && !list.some((c) => c.id === sessionId)) {
      saveChats([{ id: sessionId, title: titleFrom(msgs), updated: Date.now(), msgs }, ...list]);
    }
  } catch { /* broken old data: skip it */ }
  store.remove('mitu-chat');
})();

function showChat(id) {
  sessionId = id;
  store.set('mitu-session', id);
  const chat = loadChats().find((c) => c.id === id);
  $('#messages').innerHTML = '';
  if (chat?.msgs.length) for (const m of chat.msgs) addMsg(m.who, m.html, false, m.t || Date.now());
  else $('#messages').innerHTML = welcomeHtml;
  $('#suggest').hidden = !!chat && hasQuestion(chat);
  follow(true);
  renderHistory();
}
function restoreChat() { showChat(sessionId); }

function startNewChat() {
  // A chat with no question in it isn't worth keeping.
  saveChats(loadChats().filter((c) => c.id !== sessionId || hasQuestion(c)));
  sessionId = newId();
  store.set('mitu-session', sessionId);
  $('#messages').innerHTML = '';
  $('#suggest').hidden = false;
  addMsg('bot', 'New chat started. Ask me anything about your documents ✨');
  renderHistory();
}

function when(time) {
  return new Date(time).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
function renderHistory() {
  const ul = $('#historyList');
  const all = loadChats().filter(hasQuestion);
  const q = ($('#historySearch')?.value || '').trim().toLowerCase();
  const chats = all.filter((c) => !q || c.title.toLowerCase().includes(q));
  $('#historyBtn').textContent = `🕘 Chat history (${all.length})`;
  if (!chats.length) {
    ul.innerHTML = all.length
      ? `<li class="empty">No chat matches “${esc(q)}”.</li>`
      : '<li class="empty">No saved chats yet. Ask MiTu something and it will appear here.</li>';
    return;
  }
  ul.innerHTML = chats.map((c) => {
    const n = c.msgs.filter((m) => m.who === 'user').length;
    return `<li class="${c.id === sessionId ? 'current' : ''}">
      <button type="button" class="open-chat" data-id="${esc(c.id)}">
        <b>${esc(c.title)}</b><small>${esc(when(c.updated))} · ${n} question${n === 1 ? '' : 's'}</small>
      </button>
      <button type="button" class="del-chat" data-id="${esc(c.id)}" aria-label="Delete chat: ${esc(c.title)}" title="Delete this chat">✕</button>
    </li>`;
  }).join('');
}

function toggleHistory(open) {
  $('#history').hidden = !open;
  $('#historyBtn').setAttribute('aria-expanded', String(open));
}
$('#historyBtn').addEventListener('click', () => toggleHistory($('#history').hidden));
$('#historyList').addEventListener('click', (e) => {
  const open = e.target.closest('.open-chat');
  const del = e.target.closest('.del-chat');
  if (open) {
    showChat(open.dataset.id);
    toggleHistory(false);
  } else if (del) {
    if (!confirm('Delete this chat? This cannot be undone.')) return;
    const id = del.dataset.id;
    saveChats(loadChats().filter((c) => c.id !== id));
    fetch(`/api/chat/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {}); // the server forgets it too
    if (id === sessionId) startNewChat();
    else renderHistory();
  }
});

/* Streams an answer: the server sends Server-Sent Events while the AI writes ("token" events with new
   text), then one "done" event with the full reply and its sources. EventSource only does GET, so the
   stream is read from fetch() by hand. */
async function streamAsk(question, bubble, signal) {
  let res;
  try {
    res = await fetch('/api/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ question, sessionId }),
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e; // the user pressed Stop
    throw networkError(e);
  }
  if (!res.ok || !res.body || !(res.headers.get('Content-Type') || '').includes('event-stream')) {
    const text = await res.text().catch(() => '');
    let d = null;
    try { d = JSON.parse(text); } catch { /* not JSON */ }
    if (d && d.message) throw new Error(d.message);
    if ([502, 503, 504].includes(res.status)) throw new Error('MiTu is waking up or updating. Please try again in about a minute.');
    throw new Error(`Something went wrong (error ${res.status}). Please try again.`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '', text = '', live = null, done = null;
  for (;;) {
    const { value, done: end } = await reader.read();
    if (end) break;
    buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let cut;
    while ((cut = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, cut);
      buf = buf.slice(cut + 2);
      let event = 'message', data = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).replace(/^ /, '');
      }
      if (!data) continue;
      const payload = JSON.parse(data);
      if (event === 'token') {
        text += payload.t;
        if (!live) { bubble.innerHTML = '<p class="live"></p>'; live = bubble.firstChild; }
        live.textContent = /^\W*IMAGE\W*:/i.test(text) ? '🎨 Painting your picture…' : text;
        follow();
      } else if (event === 'done') {
        done = payload;
      } else if (event === 'error') {
        throw new Error(payload.message);
      }
    }
  }
  if (!done) throw new Error(UNREACHABLE_TEXT);
  done.streamed = !!live;
  return done;
}

/* Answers that didn't stream (offline mode) still appear word by word for about a second. */
function reveal(bubble, text) {
  return new Promise((resolve) => {
    const plain = document.createElement('p');
    bubble.innerHTML = '';
    bubble.appendChild(plain);
    const words = text.split(/(\s+)/);
    const step = Math.max(1, Math.ceil(words.length / 60));
    let i = 0;
    const timer = setInterval(() => {
      i += step;
      plain.textContent = words.slice(0, i).join('');
      follow();
      if (i >= words.length) { clearInterval(timer); resolve(); }
    }, 18);
  });
}

/* While an answer is coming, the Send button becomes Stop. Enter does nothing until it finishes. */
let busy = false, stopper = null;
function updateSend() { $('#send').disabled = !busy && !$('#question').value.trim(); }
function setBusy(on) {
  busy = on;
  $('#send').textContent = on ? 'Stop' : 'Send';
  $('#send').title = on ? 'Stop the answer' : '';
  updateSend();
}
// The question of the chat's last message from you (for Try again, and ↑ in the empty box).
function lastQuestion() {
  const chat = loadChats().find((c) => c.id === sessionId);
  const last = chat && [...chat.msgs].reverse().find((m) => m.who === 'user');
  return last ? plainText(last.html) : '';
}

async function ask(question, retry = false) {
  if (!retry) addMsg('user', esc(question));
  $('#suggest').hidden = true;
  const typing = addMsg('bot', '<span class="typing"><span></span><span></span><span></span></span>', false);
  const ctrl = new AbortController();
  stopper = ctrl;
  setBusy(true);
  try {
    const bubble = typing.querySelector('.bubble');
    const data = await streamAsk(question, bubble, ctrl.signal);
    if (!data.streamed && data.answer.length < 4000) await reveal(bubble, data.answer);
    let html = markdown(data.answer);
    if (data.sources?.length) {
      html += '<div class="sources">' + data.sources
        .map((s) => {
          const label = `[${s.n}] ${esc(s.document)} · p.${s.page}`;
          if (!s.docId) return `<span class="source" title="${esc(s.snippet)}">${label}</span>`;
          const page = /\.pdf$/i.test(s.document) ? '#page=' + s.page : '';
          const href = `/api/documents/${encodeURIComponent(s.docId)}/file?u=${encodeURIComponent(userId)}${page}`;
          return `<a class="source" href="${href}" target="_blank" rel="noopener" title="${esc(s.snippet)}\n\nTap to open the file at this page">${label} ↗</a>`;
        })
        .join('') + '</div>';
    }
    if (data.image) {
      html += `<div class="gen"><div class="gen-busy"><div class="spinner"></div>Painting your picture… (about 10 s)</div>
        <img alt="Picture made by MiTu" src="${esc(data.image)}"></div>
        <a class="secondary small-btn" href="${esc(data.image)}" target="_blank" rel="noopener">Open full size</a>`;
    }
    if (data.web?.length) {
      html += '<div class="sources">' + data.web
        .map((w) => `<a class="source web" href="${esc(w.url)}" target="_blank" rel="noopener noreferrer">🌐 ${esc(w.title)}</a>`)
        .join('') + '</div>';
    }
    const label = {
      ai: data.web?.length ? 'Answered by AI from your documents and the web' : 'Answered by AI from your documents',
      web: 'Answered by AI with a web search',
      general: 'Answered by AI',
      image: 'Picture made with AI (free: Pollinations.ai)',
      offline: 'Offline answer: best matching passages',
    };
    html += `<div class="acts" data-mode="${esc(data.mode)}">
      <button type="button" class="act" data-act="copy" title="Copy this answer">📋 Copy</button>
      ${'speechSynthesis' in window ? '<button type="button" class="act" data-act="listen" title="Read this answer aloud">🔊 Listen</button>' : ''}
      <button type="button" class="act" data-act="up" aria-label="Good answer" title="Good answer">👍</button>
      <button type="button" class="act" data-act="down" aria-label="Bad answer" title="Bad answer">👎</button>
    </div>`;
    html += `<span class="mode">${label[data.mode] || ''}</span>`;
    bubble.innerHTML = html;
    saveMsg('bot', html);
    const img = bubble.querySelector('.gen img');
    if (img) {
      const genBusy = bubble.querySelector('.gen-busy');
      img.addEventListener('load', () => { genBusy.remove(); follow(); });
      img.addEventListener('error', () => { genBusy.textContent = '⚠ The free picture service is busy. Ask me again in a moment.'; img.remove(); });
    }
  } catch (e) {
    const stopped = e.name === 'AbortError';
    typing.classList.add('failed');
    typing.querySelector('.bubble').innerHTML =
      `${stopped ? '⏹ Stopped.' : '⚠ ' + esc(e.message)} <button type="button" class="act retry">↻ Try again</button>`;
  } finally {
    stopper = null;
    setBusy(false);
    follow(true);
    $('#question').focus();
  }
}

/* Copy an answer, or rate it 👍 / 👎 (counted on the server, shown in "Under the hood"). */
$('#messages').addEventListener('click', async (e) => {
  const cc = e.target.closest('.copy-code');
  if (cc) {
    try {
      await navigator.clipboard.writeText(cc.parentElement.querySelector('code').textContent.replace(/\n$/, ''));
      cc.textContent = '✓ Copied';
    } catch {
      cc.textContent = 'Copy failed';
    }
    setTimeout(() => { cc.textContent = 'Copy code'; }, 1500);
    return;
  }
  const b = e.target.closest('.act');
  if (!b) return;
  if (b.classList.contains('retry')) { b.closest('.msg').remove(); ask(lastQuestion(), true); return; }
  const bubble = b.closest('.bubble');
  if (b.dataset.act === 'listen') { speakAnswer(bubble, b); return; }
  if (b.dataset.act === 'copy') {
    const clone = bubble.cloneNode(true);
    clone.querySelectorAll('.acts, .sources, .mode, .gen, .small-btn, .copy-code').forEach((x) => x.remove());
    try {
      await navigator.clipboard.writeText(clone.innerText.trim());
      b.textContent = '✓ Copied';
    } catch {
      b.textContent = 'Copy failed';
    }
    setTimeout(() => { b.textContent = '📋 Copy'; }, 1500);
    return;
  }
  fetch('/api/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ vote: b.dataset.act, mode: b.parentElement.dataset.mode }),
  }).catch(() => {});
  b.parentElement.querySelectorAll('[data-act=up], [data-act=down]').forEach((x) => { x.disabled = true; });
  b.classList.add('chosen');
  b.title = 'Thanks for the feedback!';
});

/* 🔊 Listen reads an answer aloud in the browser (no server, no cost). Tapping again stops it. */
function speakAnswer(bubble, btn) {
  const synth = window.speechSynthesis;
  if (synth.speaking) { synth.cancel(); btn.textContent = '🔊 Listen'; return; }
  const clone = bubble.cloneNode(true);
  clone.querySelectorAll('.acts, .sources, .mode, .gen, .copy-code').forEach((x) => x.remove());
  const u = new SpeechSynthesisUtterance(clone.innerText.trim());
  u.lang = 'en-IN';
  u.onend = u.onerror = () => { btn.textContent = '🔊 Listen'; };
  btn.textContent = '■ Stop';
  synth.speak(u);
}

/* Suggested questions (after an upload, or in the Documents tab): tap one to ask it. */
document.addEventListener('click', (e) => {
  const q = e.target.closest('.qchip');
  if (!q) return;
  document.querySelector('.tab[data-tab="chat"]').click();
  ask(q.textContent);
});

/* Export the open chat as a Markdown file. */
function messageText(html) {
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  body.querySelectorAll('.acts, .mode, .gen-busy').forEach((x) => x.remove());
  return body.textContent.replace(/\s+\n/g, '\n').trim();
}
$('#exportChat').addEventListener('click', () => {
  const chat = loadChats().find((c) => c.id === sessionId);
  if (!chat || !hasQuestion(chat)) { addMsg('bot', 'Ask me something first, then you can export the chat 🙂', false); return; }
  const md = `# ${chat.title}\n\n_Exported from MiTu AI on ${new Date().toLocaleString()}_\n\n`
    + chat.msgs.map((m) => `**${m.who === 'user' ? 'You' : 'MiTu'}:** ${messageText(m.html)}`).join('\n\n') + '\n';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
  a.download = `mitu-chat-${new Date().toISOString().slice(0, 10)}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});

$('#ask').addEventListener('submit', (e) => {
  e.preventDefault();
  if (busy) { stopper?.abort(); return; } // only the Stop button gets here while an answer is coming
  const q = $('#question').value.trim();
  if (!q) return;
  $('#question').value = '';
  store.remove('mitu-draft');
  autoGrow();
  updateSend();
  ask(q);
});
$('#question').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!busy) $('#ask').requestSubmit(); return; }
  // ↑ in an empty box brings back your last question, to edit and send again.
  if (e.key === 'ArrowUp' && !$('#question').value) {
    const q = lastQuestion();
    if (q) { e.preventDefault(); $('#question').value = q; autoGrow(); updateSend(); }
  }
});
function autoGrow() { const t = $('#question'); t.style.height = 'auto'; t.style.height = Math.min(160, t.scrollHeight) + 'px'; }
/* Character count from 1800 characters, a draft kept in this browser, and the Send button only when there is text. */
function onTyping() {
  const box = $('#question');
  const n = box.value.length;
  $('#count').hidden = n < 1800;
  $('#count').textContent = `${n}/2000`;
  if (box.value) store.set('mitu-draft', box.value); else store.remove('mitu-draft');
  autoGrow();
  updateSend();
}
$('#question').addEventListener('input', onTyping);
// An unsent draft comes back after a refresh.
if (store.get('mitu-draft')) $('#question').value = store.get('mitu-draft');
onTyping();

// ---------- emoji picker ----------
const EMOJI = ['😊', '😀', '😂', '🥰', '😎', '🤔', '👍', '👏', '🙏', '🎉', '🔥', '✨', '💡', '📚', '💼', '🎓', '📄', '🖼️', '🎨', '🚀', '✅', '❤️', '😅', '🤝', '💪', '🌟', '☕', '🙌', '😮', '😢', '👀', '🧠', '🇮🇳'];
const emojiBtn = $('#emojiBtn');
const emojiPanel = $('#emojiPanel');
if (emojiBtn && emojiPanel) {
  emojiPanel.innerHTML = EMOJI.map((e) => `<button type="button" aria-label="${e}">${e}</button>`).join('');
  const setOpen = (open) => { emojiPanel.hidden = !open; emojiBtn.setAttribute('aria-expanded', String(open)); };
  emojiBtn.addEventListener('click', (e) => { e.stopPropagation(); setOpen(emojiPanel.hidden); });
  emojiPanel.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const box = $('#question');
    const start = box.selectionStart ?? box.value.length;
    const end = box.selectionEnd ?? start;
    box.value = box.value.slice(0, start) + b.textContent + box.value.slice(end);
    const pos = start + b.textContent.length;
    box.setSelectionRange(pos, pos);
    box.focus();
    autoGrow();
  });
  document.addEventListener('click', (e) => { if (!emojiPanel.contains(e.target) && e.target !== emojiBtn) setOpen(false); });
}

const mic = $('#mic');
const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
if (mic && Speech) {
  const rec = new Speech();
  rec.lang = 'en-IN';
  rec.interimResults = true;
  rec.continuous = false;
  let base = '';
  rec.onresult = (e) => {
    let text = '';
    for (const r of e.results) text += r[0].transcript;
    $('#question').value = (base + ' ' + text).trim();
    autoGrow();
  };
  rec.onend = () => { mic.classList.remove('listening'); mic.setAttribute('aria-pressed', 'false'); };
  rec.onerror = () => { mic.classList.remove('listening'); };
  mic.addEventListener('click', () => {
    if (mic.classList.contains('listening')) { rec.stop(); return; }
    base = $('#question').value;
    mic.classList.add('listening');
    mic.setAttribute('aria-pressed', 'true');
    rec.start();
  });
} else if (mic) {
  mic.hidden = true;
}
$('#suggest').addEventListener('click', (e) => { if (e.target.tagName === 'BUTTON') ask(e.target.textContent); });
// The old chat stays in the history (and in the server's memory), so it can be continued later.
$('#newChat').addEventListener('click', startNewChat);

// ---------- chat extras: jump to latest, Esc, history search, drop a file ----------
$('#messages').addEventListener('scroll', () => { $('#jump').hidden = nearBottom(); });
$('#jump').addEventListener('click', () => { follow(true); $('#question').focus(); });

// Esc closes the emoji picker and the chat history.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  toggleHistory(false);
  const panel = $('#emojiPanel');
  if (panel) panel.hidden = true;
});

$('#historySearch').addEventListener('input', renderHistory);

// Drop a PDF, Word, .txt or .md file onto the chat to attach it, as the 📎 button does.
const chatPanel = $('#chat');
chatPanel.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); chatPanel.classList.add('drop'); } });
chatPanel.addEventListener('dragleave', (e) => { if (!chatPanel.contains(e.relatedTarget)) chatPanel.classList.remove('drop'); });
chatPanel.addEventListener('drop', (e) => {
  e.preventDefault();
  chatPanel.classList.remove('drop');
  const file = e.dataTransfer?.files?.[0];
  if (file) uploadPdf(file, true);
});

// ---------- documents ----------
async function loadDocs() {
  const list = $('#docList');
  try {
    const docs = await api('/api/documents');
    if (!docs.length) { list.innerHTML = '<li class="empty">No documents yet.</li>'; return; }
    list.innerHTML = '';
    for (const d of docs) {
      const li = document.createElement('li');
      const open = `/api/documents/${encodeURIComponent(d.id)}/file?u=${encodeURIComponent(userId)}`;
      li.innerHTML = `<span>📄</span><a class="doc-name" href="${open}" target="_blank" rel="noopener" title="Open ${esc(d.name)}">${esc(d.name)}</a>
        <span class="doc-meta">${d.pages} page${d.pages === 1 ? '' : 's'} · ${d.chunks} chunk${d.chunks === 1 ? "" : "s"}</span>
        <span class="badge">${d.smartSearch ? 'Hybrid AI search' : 'Keyword search'}${d.ocr ? ' · OCR' : ''}</span>
        <button class="icon-btn" title="Remove">✕</button>
        ${d.summary || d.questions?.length ? `<div class="doc-extra">
          ${d.summary ? `<p class="summary">${esc(d.summary)}</p>` : ''}
          ${questionChips(d.questions)}
        </div>` : ''}`;
      li.querySelector('button').addEventListener('click', async () => {
        if (!confirm(`Remove "${d.name}" from MiTu?`)) return;
        await fetch(`/api/documents/${d.id}`, { method: 'DELETE' });
        loadDocs();
      });
      list.appendChild(li);
    }
  } catch {
    list.innerHTML = '<li class="empty">Could not load documents.</li>';
  }
}

/* Uploads a PDF. Shows progress in the Documents tab, and in the chat when attached from there. */
async function uploadPdf(file, fromChat = false) {
  if (!file) return;
  const note = (t) => { $('#uploading').hidden = false; $('#uploading').textContent = t; };
  if (!/\.(pdf|docx|txt|md)$/i.test(file.name)) {
    const msg = 'Please choose a PDF, Word (.docx), .txt or .md file.';
    fromChat ? addMsg('bot', '⚠ ' + msg) : note('⚠ ' + msg);
    return;
  }
  const status = fromChat ? addMsg('bot', `📄 Reading <b>${esc(file.name)}</b>…`) : null;
  note(`Reading and indexing "${file.name}"… (scanned PDFs take a little longer)`);
  const form = new FormData();
  form.append('file', file);
  try {
    const res = await api('/api/documents', { method: 'POST', body: form });
    const data = res.document;
    const done = res.duplicate
      ? `✅ "${data.name}" was already uploaded, so it's ready straight away.`
      : `✅ "${data.name}" is ready: ${data.pages} page${data.pages === 1 ? '' : 's'}, ${data.chunks} chunk${data.chunks === 1 ? "" : "s"}${data.ocr ? ' (scanned pages read with AI OCR)' : ''}.`;
    note(done + ' Ask about it in Chat.');
    if (status) {
      status.querySelector('.bubble').innerHTML = esc(done)
        + (data.summary ? `<p class="summary">${esc(data.summary)}</p>` : '')
        + (data.questions?.length ? '<p class="h">Try asking:</p>' + questionChips(data.questions) : ' Ask me anything about it 👇');
    }
    loadDocs();
  } catch (e) {
    note('⚠ ' + e.message);
    if (status) status.querySelector('.bubble').textContent = '⚠ ' + e.message;
  }
}
function questionChips(qs) {
  return qs?.length ? '<div class="qchips">' + qs.map((q) => `<button type="button" class="qchip">${esc(q)}</button>`).join('') + '</div>' : '';
}

// ---------- under the hood: live stats ----------
let statsTimer = null;
async function loadStats() {
  try {
    const s = await api('/api/stats');
    const tile = (n, label) => `<div class="tile"><b>${n}</b><span>${label}</span></div>`;
    $('#statsGrid').innerHTML = [
      tile(s.questions, 'questions answered'),
      tile(s.avgAnswerMs ? (s.avgAnswerMs / 1000).toFixed(1) + ' s' : '–', 'average answer time'),
      tile(s.cacheHitRate + '%', 'question embeddings from cache'),
      tile(`👍 ${s.thumbsUp} · 👎 ${s.thumbsDown}`, 'answer ratings'),
      tile(s.documents, 'documents indexed (all visitors)'),
      tile(s.uptimeMinutes + ' min', 'server uptime'),
      tile('Java ' + s.javaVersion, 'virtual threads'),
      tile(!s.aiOn ? 'Offline' : s.breakerOpen ? 'Resting' : 'Healthy', 'AI circuit breaker'),
    ].join('');
  } catch (e) {
    $('#statsGrid').textContent = '⚠ ' + e.message;
  }
}
$('#statsBtn').addEventListener('click', () => {
  const panel = $('#statsPanel');
  panel.hidden = !panel.hidden;
  $('#statsBtn').setAttribute('aria-expanded', String(!panel.hidden));
  clearInterval(statsTimer);
  if (!panel.hidden) {
    loadStats();
    statsTimer = setInterval(loadStats, 5000);
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
});

// Reset each input after use, so choosing the same file again still uploads it.
$('#pdf').addEventListener('change', (e) => { uploadPdf(e.target.files[0]); e.target.value = ''; });
$('#chatPdf').addEventListener('change', (e) => { uploadPdf(e.target.files[0], true); e.target.value = ''; });
dropZone($('#drop'), uploadPdf);
dropZone($('#ask'), (f) => uploadPdf(f, true));

function dropZone(el, onFile) {
  el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('over'); });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', (e) => { e.preventDefault(); el.classList.remove('over'); onFile(e.dataTransfer.files[0]); });
}

// ---------- anime art ----------
let style = 'ANIME';
let artMode = 'ai'; // 'ai' = AI repaint on the server, 'face' = the real photo through the in-browser filter
document.querySelectorAll('.mode-btn').forEach((b) => b.addEventListener('click', () => {
  artMode = b.dataset.mode;
  document.querySelectorAll('.mode-btn').forEach((x) => {
    x.classList.toggle('active', x === b);
    x.setAttribute('aria-checked', String(x === b));
  });
}));
let photoFile = null;

function renderStyles(styles) {
  const box = $('#styles');
  box.innerHTML = '';
  for (const s of styles) {
    const b = document.createElement('button');
    b.className = 'style' + (s.id === style ? ' active' : '');
    b.textContent = s.label;
    b.addEventListener('click', () => {
      style = s.id;
      box.querySelectorAll('.style').forEach((x) => x.classList.toggle('active', x === b));
    });
    box.appendChild(b);
  }
}

/* Every photo (gallery, drop or camera) is redrawn as a JPEG of at most 1600 px, so big phone
   photos upload fast and any format the browser can show is accepted. */
async function choosePhoto(file) {
  if (!file) return;
  $('#artNote').textContent = '';
  let jpeg;
  try {
    const img = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
    jpeg = new File([blob], (file.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
  } catch {
    $('#artNote').textContent = "This browser can't open that picture. Try a JPG or PNG photo.";
    return;
  }
  photoFile = jpeg;
  $('#before').src = URL.createObjectURL(jpeg);
  $('#after').removeAttribute('src');
  $('#download').hidden = true;
  $('#makeArt').disabled = false;
}

// ---------- camera ----------
let camStream = null;
function closeCamera() {
  camStream?.getTracks().forEach((t) => t.stop());
  camStream = null;
  $('#cam').hidden = true;
}
$('#useCamera').addEventListener('click', async () => {
  // Phones: the camera app via the file input. Laptops: a live webcam preview.
  const phone = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (phone || !navigator.mediaDevices?.getUserMedia) { $('#cameraInput').click(); return; }
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 } }, audio: false });
    $('#camVideo').srcObject = camStream;
    $('#cam').hidden = false;
  } catch {
    $('#artNote').textContent = 'Camera blocked or not found. Allow camera access in the browser (🔒 next to the address), or choose a photo instead.';
  }
});
$('#camCancel').addEventListener('click', closeCamera);
$('#cam').addEventListener('click', (e) => { if (e.target.id === 'cam') closeCamera(); });
$('#camSnap').addEventListener('click', () => {
  const v = $('#camVideo');
  if (v.videoWidth < 16) { $('#artNote').textContent = 'The camera is still starting. Try again in a second.'; return; }
  const c = document.createElement('canvas');
  c.width = v.videoWidth;
  c.height = v.videoHeight;
  const ctx = c.getContext('2d');
  ctx.translate(c.width, 0); // save it the way the user saw it (mirrored, like a selfie)
  ctx.scale(-1, 1);
  ctx.drawImage(v, 0, 0);
  c.toBlob((blob) => { closeCamera(); choosePhoto(new File([blob], 'camera.jpg', { type: 'image/jpeg' })); }, 'image/jpeg', 0.92);
});
$('#cameraInput').addEventListener('change', (e) => { choosePhoto(e.target.files[0]); e.target.value = ''; });
$('#photo').addEventListener('change', (e) => { choosePhoto(e.target.files[0]); e.target.value = ''; });
dropZone($('#photoDrop'), choosePhoto);

$('#makeArt').addEventListener('click', async () => {
  if (!photoFile) return;
  $('#makeArt').disabled = true;
  $('#artBusy').hidden = false;
  $('#artNote').textContent = '';
  try {
    let blob = null;
    if (aiOn && artMode === 'ai') {
      const form = new FormData();
      form.append('photo', photoFile);
      form.append('style', style);
      let res;
      try {
        res = await fetch('/api/art', { method: 'POST', body: form });
      } catch (e) {
        throw networkError(e);
      }
      if (res.ok) {
        blob = await res.blob();
        $('#artNote').textContent = res.headers.get('X-Mitu-Engine') === 'free'
          ? '✨ Free AI art: Gemini described your photo, then Pollinations.ai painted it in this style. (A new painting of the scene, not an edit of your exact photo.)'
          : '✨ Painted by the AI image model from your photo.';
      } else {
        const err = await res.json().catch(() => ({}));
        $('#artNote').textContent = `${err.message || 'AI art failed.'} Used MiTu's offline filter instead.`;
      }
    }
    if (!blob) {
      blob = await offlineArt(photoFile, style);
      if (artMode === 'face') $('#artNote').textContent = '🙂 Your real photo, styled in the browser: your face stays exactly the same.';
      else if (!aiOn) $('#artNote').textContent = "Made with MiTu's offline filter. Add a Gemini key for full AI art.";
    }
    const url = URL.createObjectURL(blob);
    $('#after').src = url;
    $('#download').href = url;
    $('#download').hidden = false;
  } catch (e) {
    $('#artNote').textContent = '⚠ ' + e.message;
  } finally {
    $('#artBusy').hidden = true;
    $('#makeArt').disabled = false;
  }
});

/* Offline art: image processing in the browser, so the feature works with no AI key.
   Smooths the photo, reduces it to flat colour bands, warms and brightens it, then
   draws ink outlines found with a Sobel edge detector. */
async function offlineArt(file, styleId) {
  const img = await createImageBitmap(file);
  const max = 1024;
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  if (styleId === 'PIXEL') {
    const small = document.createElement('canvas');
    const pw = 96, ph = Math.max(1, Math.round(96 * h / w));
    small.width = pw; small.height = ph;
    small.getContext('2d').drawImage(img, 0, 0, pw, ph);
    const sctx = small.getContext('2d');
    const d = sctx.getImageData(0, 0, pw, ph);
    posterize(d.data, 5); saturate(d.data, 1.3, 1.05);
    sctx.putImageData(d, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(small, 0, 0, w, h);
    return toBlob(canvas);
  }

  ctx.drawImage(img, 0, 0, w, h);
  const src = ctx.getImageData(0, 0, w, h);
  const gray = toGray(src.data, w, h);
  const out = new ImageData(new Uint8ClampedArray(src.data), w, h);
  const p = {
    ANIME: { blur: 5, radius: 3, levels: 8, sat: 1.3, light: 1.1, edge: 14, ink: 0.8, warm: 8 },
    WATERCOLOR: { blur: 6, radius: 3, levels: 10, sat: 1.15, light: 1.12, edge: 0, ink: 0, warm: 6 },
    COMIC: { blur: 4, radius: 2, levels: 4, sat: 1.6, light: 1.0, edge: 10, ink: 1, warm: 0 },
  }[styleId] || { blur: 5, radius: 3, levels: 8, sat: 1.3, light: 1.1, edge: 14, ink: 0.8, warm: 8 };

  if (styleId === 'SKETCH') {
    const soft = new ImageData(new Uint8ClampedArray(src.data), w, h);
    boxBlur(soft.data, w, h, 1);
    const edges = sobel(toGray(soft.data, w, h), w, h);
    for (let i = 0; i < w * h; i++) {
      const v = 255 - Math.min(255, edges[i] * 6);
      const shade = 0.75 * v + 0.25 * (gray[i] > 140 ? 255 : gray[i] + 60);
      const n = (Math.random() - 0.5) * 14;
      out.data[i * 4] = out.data[i * 4 + 1] = out.data[i * 4 + 2] = shade + n;
    }
  } else {
    // Smooth first (flat painted areas), then find outlines on the smooth picture so noise
    // and skin texture don't turn into lines.
    for (let k = 0; k < p.blur; k++) boxBlur(out.data, w, h, p.radius);
    const smoothEdges = sobel(toGray(out.data, w, h), w, h);
    posterize(out.data, p.levels);
    saturate(out.data, p.sat, p.light, p.warm);
    if (p.edge) {
      const edges = smoothEdges;
      for (let i = 0; i < w * h; i++) {
        if (edges[i] > p.edge) {
          const a = p.ink * Math.min(1, (edges[i] - p.edge) / 20 + 0.35);
          for (let c = 0; c < 3; c++) out.data[i * 4 + c] = out.data[i * 4 + c] * (1 - a) + 30 * a;
        }
      }
    }
    if (styleId === 'WATERCOLOR') {
      for (let i = 0; i < out.data.length; i += 4) {
        const n = (Math.random() - 0.5) * 18;
        out.data[i] += n; out.data[i + 1] += n; out.data[i + 2] += n;
      }
    }
  }
  ctx.putImageData(out, 0, 0);
  return toBlob(canvas);
}

function toBlob(canvas) { return new Promise((r) => canvas.toBlob(r, 'image/png')); }
function toGray(d, w, h) {
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  return g;
}
function sobel(g, w, h) {
  const e = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = -g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1] + g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1];
      const gy = -g[i - w - 1] - 2 * g[i - w] - g[i - w + 1] + g[i + w - 1] + 2 * g[i + w] + g[i + w + 1];
      e[i] = Math.sqrt(gx * gx + gy * gy) / 4;
    }
  }
  return e;
}
function boxBlur(d, w, h, r) {
  const tmp = new Uint8ClampedArray(d.length);
  for (let pass = 0; pass < 2; pass++) {
    const from = pass === 0 ? d : tmp, to = pass === 0 ? tmp : d;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let rs = 0, gs = 0, bs = 0, n = 0;
        for (let k = -r; k <= r; k++) {
          const xx = pass === 0 ? Math.min(w - 1, Math.max(0, x + k)) : x;
          const yy = pass === 0 ? y : Math.min(h - 1, Math.max(0, y + k));
          const j = (yy * w + xx) * 4;
          rs += from[j]; gs += from[j + 1]; bs += from[j + 2]; n++;
        }
        const i = (y * w + x) * 4;
        to[i] = rs / n; to[i + 1] = gs / n; to[i + 2] = bs / n; to[i + 3] = from[i + 3];
      }
    }
  }
}
function posterize(d, levels) {
  if (!levels) return;
  const step = 255 / (levels - 1);
  for (let i = 0; i < d.length; i += 4) for (let c = 0; c < 3; c++) d[i + c] = Math.round(d[i + c] / step) * step;
}
function saturate(d, sat, light, warm = 0) {
  for (let i = 0; i < d.length; i += 4) {
    const avg = (d[i] + d[i + 1] + d[i + 2]) / 3;
    d[i] = (avg + (d[i] - avg) * sat) * light + warm;
    d[i + 1] = (avg + (d[i + 1] - avg) * sat) * light + warm * 0.4;
    d[i + 2] = (avg + (d[i + 2] - avg) * sat) * light - warm * 0.3;
  }
}

restoreChat();
loadStatus();
loadDocs();
