/* MiTu AI – a shared chat, read only. The server keeps only who said what, as plain text; questions are
   escaped and answers go through the shared Markdown renderer (md.js), which escapes everything first. */
(async function showShared() {
  const title = document.getElementById('shareTitle');
  const meta = document.getElementById('shareMeta');
  const box = document.getElementById('shareMessages');
  const id = new URLSearchParams(location.search).get('id') || '';
  const fail = (text) => { title.textContent = 'Chat not found'; meta.textContent = text; };
  if (!/^[A-Za-z0-9]{12}$/.test(id)) return fail('This link is not complete. Ask for the link again.');
  let chat;
  try {
    const res = await fetch(`/api/share/${id}`);
    if (res.status === 404) return fail('This shared chat doesn’t exist any more, or the link is wrong.');
    if (!res.ok) return fail('MiTu is waking up. Refresh the page in a minute.');
    chat = await res.json();
  } catch {
    return fail("Can't reach MiTu right now. Check your internet and refresh.");
  }
  document.title = `${chat.title} · MiTu AI`;
  title.textContent = chat.title;
  meta.textContent = `Shared ${new Date(chat.created).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })} · ${chat.messages.length} messages`;
  box.innerHTML = chat.messages.map((m) => m.who === 'user'
    ? `<div class="msg user"><div class="bubble">${esc(m.text)}</div></div>`
    : `<div class="msg bot"><div class="avatar" aria-hidden="true">M</div><div class="bubble">${markdown(m.text)}</div></div>`).join('');
  // Code blocks: the Copy button works here too.
  box.addEventListener('click', async (e) => {
    const b = e.target.closest('.copy-code');
    if (!b) return;
    try { await navigator.clipboard.writeText(b.parentElement.querySelector('code').textContent); b.textContent = '✓ Copied'; } catch { b.textContent = 'Copy failed'; }
    setTimeout(() => { b.textContent = 'Copy code'; }, 1500);
  });
})();
