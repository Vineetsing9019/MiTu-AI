/* MiTu AI – web page logic: chat, documents and anime art. */
const $ = (s) => document.querySelector(s);

/* One line-icon set for every button the script draws (same style as the icons in index.html). */
const svg = (d) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const ICON = {
  send: svg('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  stop: svg('<rect x="7" y="7" width="10" height="10" rx="2"/>'),
  copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h9"/>'),
  check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  up: svg('<path d="M7 11v9H4v-9zM7 11l4-7a2 2 0 0 1 3 2l-1 4h6a2 2 0 0 1 2 2.3l-1.2 6A2 2 0 0 1 17.8 20H7"/>'),
  down: svg('<path d="M17 13V4h3v9zM17 13l-4 7a2 2 0 0 1-3-2l1-4H5a2 2 0 0 1-2-2.3l1.2-6A2 2 0 0 1 6.2 4H17"/>'),
  speaker: svg('<path d="M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>'),
  retry: svg('<path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4"/>'),
  edit: svg('<path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/>'),
  pin: svg('<path d="M9 4h6l-1 6 4 3H6l4-3zM12 13v7"/>'),
  more: svg('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'),
  x: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
};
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
    // Just "Online"; the model's name is only in the tooltip.
    pill.textContent = s.aiOn ? '● Online' : '● Offline mode';
    pill.title = s.aiOn ? `AI on · ${s.chatModel}` : 'No API key: answers come straight from your documents';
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

/* The chat only follows new text while you are near the bottom, so reading an older answer isn't
   interrupted. A user's own message always scrolls into view. */
const messagesBox = () => $('#messages');
const nearBottom = () => { const m = messagesBox(); return m.scrollHeight - m.scrollTop - m.clientHeight < 80; };
function follow(force = false) {
  if (force || nearBottom()) messagesBox().scrollTop = messagesBox().scrollHeight;
  $('#jump').hidden = nearBottom();
}
const clock = (t) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

/* Times show as a small divider when 5 minutes or more have passed (like WhatsApp), not under
   every message. Answers have MiTu's avatar; your messages have an edit button. */
const GAP = 5 * 60 * 1000;
function timeLabel(t) {
  const d = new Date(t);
  const today = new Date().toDateString() === d.toDateString();
  return today ? clock(t) : d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
function addMsg(who, html, save = true, t = Date.now()) {
  const box = $('#messages');
  const prev = [...box.querySelectorAll('.msg[data-t]')].pop();
  if (!prev || t - Number(prev.dataset.t) >= GAP) {
    box.insertAdjacentHTML('beforeend', `<div class="time-sep"><time class="stamp" datetime="${new Date(t).toISOString()}">${timeLabel(t)}</time></div>`);
  }
  const row = document.createElement('div');
  row.className = `msg ${who}`;
  row.dataset.t = String(t);
  row.innerHTML = who === 'bot'
    ? `<div class="avatar" aria-hidden="true">M</div><div class="bubble">${html}</div>`
    : `<button type="button" class="edit-msg" aria-label="Edit and send again" title="Edit">${ICON.edit}</button><div class="bubble">${html}</div>`;
  box.appendChild(row);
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
// A new chat shows the first screen (#suggest: greeting and starter cards), not a message.
const setTitle = (t) => { $('#chatTitle').textContent = t || 'New chat'; };

function loadChats() {
  try { return JSON.parse(store.get(CHATS_KEY) || '[]'); } catch { return []; }
}
function saveChats(list) {
  // Pinned chats are never trimmed; the others keep the newest up to MAX_CHATS in all.
  const pinned = list.filter((c) => c.pinned);
  const rest = list.filter((c) => !c.pinned).slice(0, Math.max(0, MAX_CHATS - pinned.length));
  store.set(CHATS_KEY, JSON.stringify([...pinned, ...rest]));
  schedulePush();
}

/* ---------- sync between devices (opt-in) ----------
   With sync on, this workspace's chats are also kept on the server (PUT /api/sync), and a phone or laptop
   using the same workspace code gets them (GET /api/sync). Each chat keeps the copy with the newest
   "updated" time; a deleted chat leaves a small marker so it doesn't come back from another device. */
const sync = { on: store.get('mitu-sync') === 'on', timer: 0 };
function deletedChats() { try { return JSON.parse(store.get('mitu-deleted') || '{}'); } catch { return {}; } }
function markDeleted(id) {
  const d = deletedChats();
  d[id] = Date.now();
  const newest = Object.entries(d).sort((a, b) => b[1] - a[1]).slice(0, 100); // keep the last 100 markers
  store.set('mitu-deleted', JSON.stringify(Object.fromEntries(newest)));
}
function schedulePush() {
  if (!sync.on) return;
  clearTimeout(sync.timer);
  sync.timer = setTimeout(pushChats, 1500);
}
async function pushChats() {
  const tombs = Object.entries(deletedChats()).map(([id, updated]) => ({ id, deleted: true, updated }));
  try {
    await api('/api/sync', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chats: [...loadChats(), ...tombs] }) });
  } catch { /* offline or asleep: the next change tries again */ }
}
async function pullChats() {
  if (!sync.on) return;
  let remote;
  try { remote = (await api('/api/sync')).chats; } catch { return; }
  if (!Array.isArray(remote)) return;
  const local = loadChats();
  const gone = deletedChats();
  const byId = new Map(local.map((c) => [c.id, c]));
  const before = JSON.stringify(byId.get(sessionId)?.msgs?.length ?? 0);
  for (const r of remote) {
    if (!r || typeof r.id !== 'string') continue;
    const mine = byId.get(r.id);
    if (r.deleted) {
      if (mine && (mine.updated || 0) <= r.updated) byId.delete(r.id);
      if (!gone[r.id] || gone[r.id] < r.updated) { gone[r.id] = r.updated; }
      continue;
    }
    if ((gone[r.id] || 0) >= (r.updated || 0)) continue; // deleted here after that copy was made
    if (!mine || (r.updated || 0) > (mine.updated || 0)) byId.set(r.id, r);
  }
  store.set('mitu-deleted', JSON.stringify(gone));
  saveChats([...byId.values()].sort((a, b) => (b.updated || 0) - (a.updated || 0)));
  renderHistory();
  // The open chat got new messages from another device: show them (not while an answer is coming).
  if (!busy && JSON.stringify(byId.get(sessionId)?.msgs?.length ?? 0) !== before) showChat(sessionId);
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

// `md` is an answer's original Markdown: share links and exports use it, so lists and code keep their shape.
function saveMsg(who, html, t = Date.now(), md) {
  const list = loadChats();
  let chat = list.find((c) => c.id === sessionId);
  if (chat) list.splice(list.indexOf(chat), 1);
  else chat = { id: sessionId, msgs: [] };
  chat.msgs = [...chat.msgs, md ? { who, html, t, md } : { who, html, t }].slice(-MAX_MSGS);
  if (!chat.renamed) chat.title = titleFrom(chat.msgs);
  if (who === 'user') setTitle(chat.title);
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
  $('#suggest').hidden = !!chat && hasQuestion(chat);
  setTitle(chat && hasQuestion(chat) ? chat.title : '');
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
  setTitle('');
  renderHistory();
  if (isPhone()) toggleHistory(false);
  $('#question').focus();
}

function when(time) {
  return new Date(time).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
// Chats are grouped like most chat apps: Pinned, Today, Yesterday, Last 7 days, Older.
function groupOf(c) {
  if (c.pinned) return 'Pinned';
  const day = 864e5;
  const start = new Date(); start.setHours(0, 0, 0, 0);
  if (c.updated >= start.getTime()) return 'Today';
  if (c.updated >= start.getTime() - day) return 'Yesterday';
  if (c.updated >= start.getTime() - 6 * day) return 'Last 7 days';
  return 'Older';
}
function renderHistory() {
  const ul = $('#historyList');
  const all = loadChats().filter(hasQuestion);
  const q = ($('#historySearch')?.value || '').trim().toLowerCase();
  const chats = all.filter((c) => !q || c.title.toLowerCase().includes(q));
  const badge = $('#historyCount');
  badge.textContent = all.length;
  badge.hidden = !all.length;
  if (!chats.length) {
    ul.innerHTML = all.length
      ? `<li class="empty">No chat matches “${esc(q)}”.</li>`
      : '<li class="empty">No chats yet. Ask MiTu something and it will appear here.</li>';
    return;
  }
  const order = ['Pinned', 'Today', 'Yesterday', 'Last 7 days', 'Older'];
  const sorted = [...chats].sort((a, b) => order.indexOf(groupOf(a)) - order.indexOf(groupOf(b)) || b.updated - a.updated);
  let last = '';
  ul.innerHTML = sorted.map((c) => {
    const g = groupOf(c);
    const head = g !== last ? `<li class="group">${g}</li>` : '';
    last = g;
    const n = c.msgs.filter((m) => m.who === 'user').length;
    return `${head}<li class="chat-row ${c.id === sessionId ? 'current' : ''}" data-id="${esc(c.id)}">
      <button type="button" class="open-chat">
        <b>${esc(c.title)}</b><small>${esc(when(c.updated))} · ${n} question${n === 1 ? '' : 's'}</small>
      </button>
      <span class="row-tools">
        <button type="button" class="row-tool" data-do="pin" aria-label="${c.pinned ? 'Unpin' : 'Pin'} chat: ${esc(c.title)}" title="${c.pinned ? 'Unpin' : 'Pin to the top'}">${ICON.pin}</button>
        <button type="button" class="row-tool" data-do="rename" aria-label="Rename chat: ${esc(c.title)}" title="Rename">${ICON.edit}</button>
        <button type="button" class="row-tool" data-do="delete" aria-label="Delete chat: ${esc(c.title)}" title="Delete">${ICON.x}</button>
      </span>
    </li>`;
  }).join('');
}

/* The chats panel sits beside the chat on a wide screen (open unless you closed it) and slides in
   over the chat on a phone (closed until you open it). */
const isPhone = () => matchMedia('(max-width: 899px)').matches;
function toggleHistory(open) {
  $('#history').classList.toggle('open', open);
  $('#chatLayout').classList.toggle('side-open', open && !isPhone());
  $('#historyBackdrop').hidden = !(open && isPhone());
  $('#historyBtn').setAttribute('aria-expanded', String(open));
  if (!isPhone()) store.set('mitu-side', open ? 'open' : 'closed');
  if (open && isPhone()) $('#historySearch').focus();
}
const historyOpen = () => $('#history').classList.contains('open');
toggleHistory(!isPhone() && store.get('mitu-side') !== 'closed');
$('#historyBtn').addEventListener('click', () => toggleHistory(!historyOpen()));
$('#closeHistory').addEventListener('click', () => toggleHistory(false));
$('#historyBackdrop').addEventListener('click', () => toggleHistory(false));
matchMedia('(max-width: 899px)').addEventListener('change', () => toggleHistory(!isPhone() && store.get('mitu-side') !== 'closed'));

function updateChat(id, change) {
  const list = loadChats();
  const chat = list.find((c) => c.id === id);
  if (!chat) return;
  change(chat);
  saveChats(list);
  renderHistory();
}
// Rename in place: the title becomes a text box; Enter or leaving it saves, Esc cancels.
function renameChat(row) {
  const id = row.dataset.id;
  const chat = loadChats().find((c) => c.id === id);
  if (!chat) return;
  const box = document.createElement('input');
  box.className = 'rename';
  box.value = chat.title;
  box.maxLength = 80;
  box.setAttribute('aria-label', 'New name for this chat');
  row.querySelector('.open-chat').replaceWith(box);
  box.focus();
  box.select();
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    const name = box.value.trim();
    if (save && name) {
      updateChat(id, (c) => { c.title = name; c.renamed = true; });
      if (id === sessionId) setTitle(name);
    } else renderHistory();
  };
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.stopPropagation(); finish(false); }
  });
  box.addEventListener('blur', () => finish(true));
}
$('#historyList').addEventListener('click', async (e) => {
  const row = e.target.closest('.chat-row');
  if (!row) return;
  const id = row.dataset.id;
  const tool = e.target.closest('.row-tool');
  if (!tool) {
    if (e.target.closest('.open-chat')) {
      showChat(id);
      if (isPhone()) toggleHistory(false);
    }
    return;
  }
  if (tool.dataset.do === 'pin') updateChat(id, (c) => { c.pinned = !c.pinned; });
  else if (tool.dataset.do === 'rename') renameChat(row);
  else if (tool.dataset.do === 'delete') {
    const ok = await confirmBox('Delete this chat?', 'It will be removed from this browser. This can’t be undone.', 'Delete');
    if (!ok) return;
    markDeleted(id);
    saveChats(loadChats().filter((c) => c.id !== id));
    fetch(`/api/chat/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {}); // the server forgets it too
    if (id === sessionId) startNewChat();
    else renderHistory();
    toast('Chat deleted');
  }
});

/* A styled confirm box (instead of the browser's confirm()) and short toasts. */
function confirmBox(title, text, okLabel = 'OK') {
  return new Promise((resolve) => {
    const d = $('#dialog');
    $('#dialogTitle').textContent = title;
    $('#dialogText').textContent = text;
    $('#dialogOk').textContent = okLabel;
    d.hidden = false;
    $('#dialogCancel').focus();
    const close = (answer) => {
      d.hidden = true;
      $('#dialogOk').onclick = $('#dialogCancel').onclick = d.onclick = d.onkeydown = null;
      resolve(answer);
    };
    $('#dialogOk').onclick = () => close(true);
    $('#dialogCancel').onclick = () => close(false);
    d.onclick = (e) => { if (e.target === d) close(false); };
    d.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(false); } };
  });
}
let toastTimer = 0;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  t.classList.remove('show');
  void t.offsetWidth; // restart the animation
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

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
    if (res.status === 429) {
      const err = new Error("You're asking quickly. Give MiTu a moment.");
      err.retryAfter = Math.min(60, Math.max(5, Number(res.headers.get('Retry-After')) || 20));
      throw err;
    }
    let d = null;
    try { d = JSON.parse(text); } catch { /* not JSON */ }
    if (d && d.message) throw new Error(d.message);
    if ([502, 503, 504].includes(res.status)) throw new Error('MiTu is waking up or updating. Please try again in about a minute.');
    throw new Error(`Something went wrong (error ${res.status}). Please try again.`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '', text = '', live = null, done = null, frame = 0;
  // Draw the answer as formatted text while it streams, at most once per frame, with a blinking caret.
  const draw = () => {
    frame = 0;
    live.innerHTML = /^\W*IMAGE\W*:/i.test(text) ? '<p>🎨 Painting your picture…</p>' : markdown(text) + '<span class="caret"></span>';
    const lastBlock = live.lastElementChild?.previousElementSibling;
    if (lastBlock && /^(P|LI)$/.test(lastBlock.tagName)) lastBlock.appendChild(live.lastElementChild); // caret at the end of the text
    follow();
  };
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
        if (!live) { bubble.innerHTML = '<div class="live"></div>'; live = bubble.firstChild; }
        if (!frame) frame = requestAnimationFrame(draw);
      } else if (event === 'timing') {
        window.mituTiming = payload; // where this answer's time went (see it in the browser console)
      } else if (event === 'done') {
        done = payload;
      } else if (event === 'error') {
        throw new Error(payload.message);
      }
    }
  }
  if (frame) cancelAnimationFrame(frame);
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
    const step = Math.max(1, Math.ceil(words.length / 20)); // about a third of a second, not a full second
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
  const send = $('#send');
  send.innerHTML = on ? ICON.stop : ICON.send;
  send.setAttribute('aria-label', on ? 'Stop' : 'Send');
  send.title = on ? 'Stop the answer' : 'Send';
  send.classList.toggle('stopping', on);
  updateSend();
}
// The question of the chat's last message from you (for Try again, and ↑ in the empty box).
function lastQuestion() {
  const chat = loadChats().find((c) => c.id === sessionId);
  const last = chat && [...chat.msgs].reverse().find((m) => m.who === 'user');
  return last ? plainText(last.html) : '';
}

/* What MiTu is doing while you wait. The free server sleeps when nobody uses it, so after a few
   seconds with no answer the step says it is waking up, with a countdown. */
function startSteps(typing, question) {
  const step = typing.querySelector('.step');
  const art = /\b(draw|paint|picture|image|anime)\b/i.test(question);
  const plan = [
    [0, art ? 'Getting the brushes ready…' : 'Thinking…'],
    [1200, art ? 'Painting your picture…' : 'Searching your documents…'],
    [3500, 'Writing the answer…'],
  ];
  const timers = plan.map(([ms, text]) => setTimeout(() => { if (step.isConnected) step.textContent = text; }, ms));
  const started = Date.now();
  const wake = setInterval(() => {
    const s = Math.round((Date.now() - started) / 1000);
    if (s >= 8 && step.isConnected) step.textContent = `Waking up MiTu's server… about ${Math.max(5, 60 - s)} s`;
  }, 1000);
  return () => { timers.forEach(clearTimeout); clearInterval(wake); };
}

// Answer text says "[2]" where it used passage 2: those become small links to the same page as the source chip.
function linkCitations(html, sources) {
  const byN = new Map((sources || []).map((s) => [String(s.n), s]));
  // Code (blocks and inline) and existing links are left exactly as they are.
  return html.replace(/(<pre[\s\S]*?<\/pre>|<code>[\s\S]*?<\/code>|<a\b[\s\S]*?<\/a>)|\[(\d{1,2})\]/g, (m, keep, n) => {
    if (keep) return keep;
    const s = byN.get(n);
    if (!s) return m;
    const href = s.docId ? sourceHref(s) : '';
    const tip = esc(`${s.document} · p.${s.page}\n\n${s.snippet || ''}`);
    return href
      ? `<a class="cite" href="${href}" target="_blank" rel="noopener" title="${tip}">${n}</a>`
      : `<span class="cite" title="${tip}">${n}</span>`;
  });
}
function sourceHref(s) {
  const page = /\.pdf$/i.test(s.document) ? '#page=' + s.page : '';
  return `/api/documents/${encodeURIComponent(s.docId)}/file?u=${encodeURIComponent(userId)}${page}`;
}

// Answers in a conversation offer three ways to go on (only the newest answer shows them).
const FOLLOW_UPS = ['Explain it more simply', 'Give me an example', 'Sum it up in 3 bullet points'];

let lastFailedOffline = false; // a question that failed because the internet was down is retried when it is back

async function ask(question, retry = false) {
  if (!retry) addMsg('user', esc(question));
  $('#suggest').hidden = true;
  const typing = addMsg('bot', '<span class="typing"><span></span><span></span><span></span></span><span class="step"></span>', false);
  const stopSteps = startSteps(typing, question);
  const ctrl = new AbortController();
  stopper = ctrl;
  lastFailedOffline = false;
  setBusy(true);
  try {
    const bubble = typing.querySelector('.bubble');
    const data = await streamAsk(question, bubble, ctrl.signal);
    stopSteps();
    if (!data.streamed && data.answer.length < 4000) await reveal(bubble, data.answer);
    let html = linkCitations(markdown(data.answer), data.sources);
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
    // A label only where it tells you something: answers from the web, offline answers and pictures.
    const label = {
      ai: data.web?.length ? 'Also used a web search' : '',
      web: 'Answered with a web search',
      image: 'Picture made with AI (free: Pollinations.ai)',
      offline: 'Offline answer: the best matching passages',
    }[data.mode] || '';
    html += `<div class="acts" data-mode="${esc(data.mode)}">
      <button type="button" class="act" data-act="copy" aria-label="Copy" title="Copy">${ICON.copy}</button>
      ${'speechSynthesis' in window ? `<button type="button" class="act" data-act="listen" aria-label="Read aloud" title="Read aloud">${ICON.speaker}</button>` : ''}
      <button type="button" class="act" data-act="up" aria-label="Good answer" title="Good answer">${ICON.up}</button>
      <button type="button" class="act" data-act="down" aria-label="Bad answer" title="Bad answer">${ICON.down}</button>
      <button type="button" class="act" data-act="regen" aria-label="Regenerate" title="Regenerate this answer">${ICON.retry}</button>
      ${label ? `<span class="mode">${label}</span>` : ''}
    </div>`;
    if (data.mode !== 'image' && data.mode !== 'offline') {
      html += `<div class="follow-ups">${FOLLOW_UPS.map((q) => `<button type="button" class="qchip">${q}</button>`).join('')}</div>`;
    }
    bubble.innerHTML = html;
    saveMsg('bot', html, Number(typing.dataset.t), data.answer); // same time as the row, so Regenerate can find it
    const img = bubble.querySelector('.gen img');
    if (img) {
      const genBusy = bubble.querySelector('.gen-busy');
      img.addEventListener('load', () => { genBusy.remove(); follow(); });
      img.addEventListener('error', () => { genBusy.textContent = '⚠ The free picture service is busy. Ask me again in a moment.'; img.remove(); });
    }
    if (settings.autoRead && 'speechSynthesis' in window) speakAnswer(bubble, bubble.querySelector('[data-act=listen]'));
  } catch (e) {
    stopSteps();
    const stopped = e.name === 'AbortError';
    lastFailedOffline = !stopped && navigator.onLine === false;
    typing.classList.add('failed');
    typing.querySelector('.bubble').innerHTML = `<span>${stopped ? 'Stopped.' : esc(e.message)}</span>
      <button type="button" class="act retry">${ICON.retry} Try again</button>`;
    if (e.retryAfter) countdownRetry(typing, e.retryAfter);
  } finally {
    stopper = null;
    setBusy(false);
    follow(true);
    $('#question').focus();
  }
}

/* "Too many questions" (429): the Try again button counts down and then works again. */
function countdownRetry(row, seconds) {
  const b = row.querySelector('.retry');
  let left = seconds;
  b.disabled = true;
  const tick = () => {
    if (!b.isConnected) return clearInterval(timer);
    if (left <= 0) { clearInterval(timer); b.disabled = false; b.innerHTML = `${ICON.retry} Try again`; return; }
    b.textContent = `Try again in ${left--} s`;
  };
  const timer = setInterval(tick, 1000);
  tick();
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
  const edit = e.target.closest('.edit-msg');
  if (edit) { editQuestion(edit.closest('.msg')); return; }
  const b = e.target.closest('.act');
  if (!b) return;
  if (busy && (b.classList.contains('retry') || b.dataset.act === 'regen')) return;
  if (b.classList.contains('retry')) { b.closest('.msg').remove(); ask(lastQuestion(), true); return; }
  const bubble = b.closest('.bubble');
  if (b.dataset.act === 'listen') { speakAnswer(bubble, b); return; }
  if (b.dataset.act === 'regen') {
    // Forget this answer (on screen and in the saved chat) and ask the same question again.
    const row = b.closest('.msg');
    const t = Number(row.dataset.t);
    const chat = loadChats().find((c) => c.id === sessionId);
    if (chat) updateChat(sessionId, (c) => { c.msgs = c.msgs.filter((m) => !(m.who === 'bot' && m.t === t)); });
    row.remove();
    ask(lastQuestion(), true);
    return;
  }
  if (b.dataset.act === 'copy') {
    const clone = bubble.cloneNode(true);
    clone.querySelectorAll('.acts, .sources, .mode, .gen, .small-btn, .copy-code, .follow-ups').forEach((x) => x.remove());
    try {
      await navigator.clipboard.writeText(clone.innerText.trim());
      b.innerHTML = ICON.check;
      toast('Copied');
    } catch {
      toast('Copy didn’t work in this browser');
    }
    setTimeout(() => { b.innerHTML = ICON.copy; }, 1500);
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
  const idle = () => { if (btn) { btn.innerHTML = ICON.speaker; btn.classList.remove('chosen'); } };
  if (synth.speaking) { synth.cancel(); idle(); return; }
  const clone = bubble.cloneNode(true);
  clone.querySelectorAll('.acts, .sources, .mode, .gen, .copy-code, .follow-ups').forEach((x) => x.remove());
  const u = new SpeechSynthesisUtterance(clone.innerText.trim());
  u.lang = 'en-IN';
  u.onend = u.onerror = idle;
  if (btn) { btn.innerHTML = ICON.stop; btn.classList.add('chosen'); }
  synth.speak(u);
}

/* Edit a question you sent: it goes back into the box, and it and everything after it leave the chat. */
function editQuestion(row) {
  if (busy) return;
  const t = Number(row.dataset.t);
  const text = row.querySelector('.bubble').textContent;
  updateChat(sessionId, (c) => {
    const i = c.msgs.findIndex((m) => m.who === 'user' && m.t === t);
    if (i >= 0) c.msgs = c.msgs.slice(0, i);
  });
  let r = row;
  while (r) { const next = r.nextElementSibling; r.remove(); r = next; }
  const lastLeft = $('#messages').lastElementChild;
  if (lastLeft?.classList.contains('time-sep')) lastLeft.remove();
  const box = $('#question');
  box.value = text;
  onTyping();
  box.focus();
  box.setSelectionRange(text.length, text.length);
  if (!$('#messages').querySelector('.msg')) $('#suggest').hidden = false;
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
  body.querySelectorAll('.acts, .mode, .gen-busy, .follow-ups, .copy-code, .sources').forEach((x) => x.remove());
  body.querySelectorAll('li').forEach((li) => li.prepend('- '));
  body.querySelectorAll('p, li, pre, blockquote, tr, br').forEach((el) => el.append('\n'));
  return body.textContent.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
// The text of a saved message: an answer's own Markdown when kept, else its text.
const msgText = (m) => m.md || messageText(m.html);

/* Share: a read-only copy (plain text) on the server; the link opens share.html. Phones get the share sheet. */
async function shareChat() {
  const chat = openChat();
  if (!chat) return;
  const messages = chat.msgs.map((m) => ({ who: m.who, text: msgText(m) }));
  try {
    const r = await api('/api/share', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: chat.title, messages }) });
    const link = location.origin + r.url;
    if (navigator.share && isPhone()) {
      try { await navigator.share({ title: chat.title, url: link }); return; } catch { /* closed: copy instead */ }
    }
    try {
      await navigator.clipboard.writeText(link);
      toast('Share link copied');
    } catch {
      await confirmBox('Your share link', link, 'Done');
    }
  } catch (e) {
    toast(e.message);
  }
}
const openChat = () => {
  const chat = loadChats().find((c) => c.id === sessionId);
  if (!chat || !hasQuestion(chat)) { toast('Ask MiTu something first, then you can export the chat'); return null; }
  return chat;
};
function exportMarkdown() {
  const chat = openChat();
  if (!chat) return;
  const md = `# ${chat.title}\n\n_Exported from MiTu AI on ${new Date().toLocaleString()}_\n\n`
    + chat.msgs.map((m) => `**${m.who === 'user' ? 'You' : 'MiTu'}:**\n\n${msgText(m)}`).join('\n\n---\n\n') + '\n';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
  a.download = `mitu-chat-${new Date().toISOString().slice(0, 10)}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
/* Save as PDF: a clean, printable page of the chat in a new window; the browser's print dialog saves it as PDF. */
function exportPdf() {
  const chat = openChat();
  if (!chat) return;
  const w = window.open('', '_blank');
  if (!w) { toast('Allow pop-ups for this site to save as PDF'); return; }
  const body = chat.msgs.map((m) => {
    const doc = new DOMParser().parseFromString(m.html, 'text/html').body;
    doc.querySelectorAll('.acts, .follow-ups, .gen-busy, .copy-code, .small-btn').forEach((x) => x.remove());
    return `<section class="${m.who}"><h3>${m.who === 'user' ? 'You' : 'MiTu'}</h3>${doc.innerHTML}</section>`;
  }).join('');
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(chat.title)}</title><style>
    body{font:14px/1.55 "Segoe UI",system-ui,sans-serif;color:#1d1b2c;max-width:720px;margin:32px auto;padding:0 20px}
    h1{font-size:20px;margin:0 0 4px} .meta{color:#6c6a80;font-size:12px;margin-bottom:24px}
    section{padding:12px 0;border-top:1px solid #e4e2ef} h3{margin:0 0 6px;font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:#6d5dfc}
    section.user h3{color:#6c6a80} pre{background:#f3f1ff;padding:10px;border-radius:8px;white-space:pre-wrap}
    .sources{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.source{font-size:11px;padding:3px 8px;border-radius:999px;background:#eeebff;color:#6d5dfc;text-decoration:none}
    .cite{font-size:10px;vertical-align:super;color:#6d5dfc;text-decoration:none} img{max-width:320px;border-radius:8px}
    table{border-collapse:collapse}td,th{border:1px solid #e4e2ef;padding:4px 8px}
  </style></head><body><h1>${esc(chat.title)}</h1><div class="meta">MiTu AI · ${esc(new Date().toLocaleString())}</div>${body}</body></html>`);
  w.document.close();
  // The page's security policy blocks inline scripts (also in this window), so the print call comes from here.
  w.focus();
  setTimeout(() => w.print(), 400);
}
function setMenu(btn, menu, open) {
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  if (open) menu.querySelector('[role=menuitem]')?.focus();
}
const exportBtn = $('#exportChat');
const exportMenu = $('#exportMenu');
exportBtn.addEventListener('click', (e) => { e.stopPropagation(); setMenu(exportBtn, exportMenu, exportMenu.hidden); });
exportMenu.addEventListener('click', (e) => {
  const item = e.target.closest('[data-export]');
  if (!item) return;
  setMenu(exportBtn, exportMenu, false);
  if (item.dataset.export === 'md') exportMarkdown();
  else if (item.dataset.export === 'pdf') exportPdf();
  else if (item.dataset.export === 'share') shareChat();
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

// ---------- the "+" menu: attach a file, speak, read answers aloud ----------
const plusBtn = $('#plusBtn');
const plusMenu = $('#plusMenu');
plusBtn.addEventListener('click', (e) => { e.stopPropagation(); setMenu(plusBtn, plusMenu, plusMenu.hidden); });
plusMenu.addEventListener('click', (e) => {
  if (e.target.closest('label:not(.switch-item), #mic')) setMenu(plusBtn, plusMenu, false);
});
plusMenu.addEventListener('keydown', (e) => {
  const label = e.target.closest('label.menu-item');
  if (label && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); label.click(); }
});
// Clicking anywhere else closes an open menu.
document.addEventListener('click', (e) => {
  for (const [btn, menu] of [[plusBtn, plusMenu], [exportBtn, exportMenu]]) {
    if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) setMenu(btn, menu, false);
  }
});

// Settings kept in this browser: read every answer aloud.
const settings = { autoRead: store.get('mitu-autoread') === 'on' };
const autoRead = $('#autoRead');
autoRead.checked = settings.autoRead;
autoRead.addEventListener('change', () => {
  settings.autoRead = autoRead.checked;
  store.set('mitu-autoread', autoRead.checked ? 'on' : 'off');
  toast(autoRead.checked ? 'MiTu will read answers aloud' : 'Answers won’t be read aloud');
});
if (!('speechSynthesis' in window)) autoRead.closest('.menu-item').hidden = true;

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
  const listening = (on) => {
    mic.classList.toggle('listening', on);
    plusBtn.classList.toggle('listening', on); // the menu is closed while you talk, so the + shows it
    mic.setAttribute('aria-pressed', String(on));
  };
  rec.onend = () => listening(false);
  rec.onerror = () => listening(false);
  mic.addEventListener('click', () => {
    if (mic.classList.contains('listening')) { rec.stop(); return; }
    base = $('#question').value;
    listening(true);
    rec.start();
  });
  plusBtn.addEventListener('click', (e) => { if (mic.classList.contains('listening')) { e.stopImmediatePropagation(); rec.stop(); } }, true);
} else if (mic) {
  mic.hidden = true;
}
// Starter cards on the first screen.
$('#suggest').addEventListener('click', (e) => { const s = e.target.closest('.starter'); if (s) ask(s.dataset.q); });
// The old chat stays in the history (and in the server's memory), so it can be continued later.
$('#newChat').addEventListener('click', startNewChat);

// ---------- chat extras: jump to latest, Esc, shortcuts, paste, offline, drop a file ----------
$('#messages').addEventListener('scroll', () => { $('#jump').hidden = nearBottom(); });
$('#jump').addEventListener('click', () => { follow(true); $('#question').focus(); });

// Esc closes whatever is open: a menu first, then the chats drawer on a phone.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!plusMenu.hidden) return setMenu(plusBtn, plusMenu, false);
  if (!exportMenu.hidden) return setMenu(exportBtn, exportMenu, false);
  if (isPhone()) toggleHistory(false);
});

// Shortcuts: Ctrl+K (⌘K) starts a new chat, "/" jumps to the box.
document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    document.querySelector('.tab[data-tab="chat"]').click();
    startNewChat();
  } else if (e.key === '/' && !typing && $('#chat').classList.contains('active')) {
    e.preventDefault();
    $('#question').focus();
  }
});

$('#historySearch').addEventListener('input', renderHistory);

// Paste a picture into the box to turn it into anime art, or a document to attach it.
$('#question').addEventListener('paste', (e) => {
  const file = [...(e.clipboardData?.files || [])][0];
  if (!file) return;
  e.preventDefault();
  if (file.type.startsWith('image/')) {
    document.querySelector('.tab[data-tab="art"]').click();
    choosePhoto(file);
    toast('Picture added to Anime Art: pick a style and tap Create art');
  } else {
    uploadPdf(file, true);
  }
});

// No internet: a banner at the top, and the failed question is sent again when the internet is back.
function showNet() { $('#netBanner').hidden = navigator.onLine !== false; }
addEventListener('offline', showNet);
addEventListener('online', () => {
  showNet();
  toast('Back online');
  const retry = [...document.querySelectorAll('.msg.failed .retry')].pop();
  if (lastFailedOffline && retry && !busy) retry.click();
});
showNet();

// Drop a PDF, Word, .txt or .md file onto the chat to attach it, as "Attach a file" does.
const chatPanel = $('#chat');
chatPanel.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); chatPanel.classList.add('drop'); } });
chatPanel.addEventListener('dragleave', (e) => { if (!chatPanel.contains(e.relatedTarget)) chatPanel.classList.remove('drop'); });
chatPanel.addEventListener('drop', (e) => {
  e.preventDefault();
  chatPanel.classList.remove('drop');
  const file = e.dataTransfer?.files?.[0];
  if (file) uploadPdf(file, true);
});

// ---------- use on another device ----------
function showSyncState() {
  $('#historyNote').textContent = sync.on ? 'Synced with your other devices.' : 'Saved in this browser only.';
}
$('#deviceBtn').addEventListener('click', () => {
  $('#myCode').textContent = userId;
  $('#syncOn').checked = sync.on;
  $('#enterCode').value = '';
  $('#codeError').hidden = true;
  $('#deviceDialog').hidden = false;
  $('#syncOn').focus();
});
$('#syncOn').addEventListener('change', async () => {
  sync.on = $('#syncOn').checked;
  store.set('mitu-sync', sync.on ? 'on' : 'off');
  showSyncState();
  if (sync.on) { await pullChats(); await pushChats(); toast('Sync is on'); } else toast('Sync is off');
});
$('#copyCode').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(userId); toast('Code copied'); } catch { toast('Select the code and copy it'); }
});
// Using another device's code: this browser joins that workspace (its documents and chats) and syncs.
$('#useCode').addEventListener('click', async () => {
  const code = $('#enterCode').value.trim();
  const bad = (t) => { $('#codeError').textContent = t; $('#codeError').hidden = false; };
  if (!/^[A-Za-z0-9-]{8,64}$/.test(code)) return bad('That doesn’t look like a MiTu code. Copy it again from your other device.');
  if (code === userId) return bad('That’s this device’s own code.');
  const ok = await confirmBox('Switch to that workspace?', 'This browser will show the documents and chats of your other device, and keep them in sync. Chats from this browser come along too.', 'Switch');
  if (!ok) return;
  store.set('mitu-user', code);
  store.set('mitu-sync', 'on');
  location.reload();
});
const closeDevice = () => { $('#deviceDialog').hidden = true; };
$('#deviceDone').addEventListener('click', closeDevice);
$('#deviceDialog').addEventListener('click', (e) => { if (e.target.id === 'deviceDialog') closeDevice(); });
$('#deviceDialog').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeDevice(); } });
showSyncState();
pullChats();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pullChats(); });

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
        if (!(await confirmBox('Remove this document?', `"${d.name}" will be removed from MiTu and from its answers.`, 'Remove'))) return;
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
    fromChat ? chip(file.name, msg, null, false, true) : note('⚠ ' + msg);
    return;
  }
  note(`Reading and indexing "${file.name}"… (scanned PDFs take a little longer)`);
  if (fromChat) chip(file.name, 'Uploading…', 0);
  const form = new FormData();
  form.append('file', file);
  try {
    const res = fromChat
      ? await uploadWithProgress(form, (p) => chip(file.name, p < 1 ? `Uploading… ${Math.round(p * 100)}%` : 'Reading and indexing…', p < 1 ? p : null))
      : await api('/api/documents', { method: 'POST', body: form });
    const data = res.document;
    const done = res.duplicate
      ? `✅ "${data.name}" was already uploaded, so it's ready straight away.`
      : `✅ "${data.name}" is ready: ${data.pages} page${data.pages === 1 ? '' : 's'}, ${data.chunks} chunk${data.chunks === 1 ? "" : "s"}${data.ocr ? ' (scanned pages read with AI OCR)' : ''}.`;
    note(done + ' Ask about it in Chat.');
    if (fromChat) {
      chip(data.name, `Ready · ${data.pages} page${data.pages === 1 ? '' : 's'}`, 1, true);
      $('#suggest').hidden = true;
      addMsg('bot', esc(done)
        + (data.summary ? `<p class="summary">${esc(data.summary)}</p>` : '')
        + (data.questions?.length ? '<p class="h">Try asking:</p>' + questionChips(data.questions) : ' Ask me anything about it 👇'));
    }
    loadDocs();
  } catch (e) {
    note('⚠ ' + e.message);
    if (fromChat) chip(file.name, e.message, null, false, true);
  }
}

/* The file chip above the box: name, state and a progress bar (empty bar = working, no % known). */
function chip(name, state, progress, ready = false, failed = false) {
  const c = $('#attachChip');
  c.hidden = false;
  c.classList.toggle('ready', ready);
  c.classList.toggle('failed', failed);
  c.classList.toggle('working', progress === null && !ready && !failed);
  $('#attachName').textContent = name;
  $('#attachState').textContent = state;
  $('#attachBar').style.width = `${Math.round((progress ?? 0) * 100)}%`;
  clearTimeout(chip.timer);
  if (ready) chip.timer = setTimeout(() => { c.hidden = true; }, 6000);
}
$('#attachClose').addEventListener('click', () => { $('#attachChip').hidden = true; });

// fetch() can't report upload progress, so chat uploads use XMLHttpRequest. Errors read like api()'s.
function uploadWithProgress(form, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/documents');
    x.setRequestHeader('X-Mitu-User', userId);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.upload.onload = () => onProgress(1);
    x.onerror = () => reject(networkError());
    x.onload = () => {
      let data = null;
      try { data = JSON.parse(x.responseText); } catch { /* not JSON */ }
      if (x.status >= 200 && x.status < 300 && data) return resolve(data);
      if (data?.message) return reject(new Error(data.message));
      if (x.status === 413) return reject(new Error('That file is too big (20 MB max).'));
      if ([502, 503, 504].includes(x.status)) return reject(new Error('MiTu is waking up. Try again in about a minute.'));
      reject(new Error(`Upload failed (error ${x.status}). Please try again.`));
    };
    x.send(form);
  });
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
