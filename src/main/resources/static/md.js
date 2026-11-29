/* MiTu AI – the small Markdown renderer shared by the chat (index.html) and shared chats (share.html).
 * Everything is HTML-escaped first, so text from the AI or a shared chat can never add its own HTML. */
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/* Answers are plain text with a little Markdown: headings, bullets, numbered lists, **bold**, _italic_,
   `inline code`, fenced ``` code blocks (with a Copy button) and links. Everything is escaped first. */
function markdown(text) {
  const lines = esc(text).split('\n');
  let html = '', list = null, code = null, table = [];
  const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
  const closeCode = () => { html += `<pre class="code"><button type="button" class="copy-code">Copy code</button><code>${highlight(code.join('\n'))}</code></pre>`; code = null; };
  const inline = (s) => s
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]*[^\s<).,!?;:])/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>')
    .replace(/(^|\s)_([^_]+)_(?=\s|$|[.,!?])/g, '$1<i>$2</i>');
  // A table is a run of "| a | b |" lines; a "|---|---|" line under the first one makes it the header.
  const closeTable = () => {
    if (!table.length) return;
    const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
    const hasHead = table.length > 1 && /^\s*\|?\s*:?-{2,}/.test(table[1]);
    const body = hasHead ? table.slice(2) : table;
    html += '<div class="table-wrap"><table>'
      + (hasHead ? `<thead><tr>${cells(table[0]).map((c) => `<th>${c}</th>`).join('')}</tr></thead>` : '')
      + `<tbody>${body.map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    table = [];
  };
  for (const raw of lines) {
    if (/^\s*```/.test(raw)) {
      if (code !== null) closeCode();
      else { closeList(); closeTable(); code = []; }
      continue;
    }
    if (code !== null) { code.push(raw); continue; }
    if (/^\s*\|.*\|\s*$/.test(raw)) { closeList(); table.push(raw); continue; }
    closeTable();
    const line = inline(raw);
    const head = line.match(/^\s*#{1,6}\s+(.*)/);
    if (head) { closeList(); html += `<p class="h"><b>${head[1]}</b></p>`; continue; }
    const quote = line.match(/^\s*&gt;\s?(.*)/);
    if (quote) {
      closeList();
      if (html.endsWith('</blockquote>')) html = html.slice(0, -'</blockquote>'.length) + `<br>${quote[1]}</blockquote>`;
      else html += `<blockquote>${quote[1]}</blockquote>`;
      continue;
    }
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
  if (code !== null) closeCode();
  closeTable();
  closeList();
  return html;
}

/* Light syntax colours for code (already HTML-escaped): comments, strings, keywords, numbers.
   One pass with one pattern, so a match is never coloured twice, and never inside an entity like &#39;. */
const KEYWORDS = 'abstract|async|await|boolean|break|case|catch|class|const|continue|def|default|do|double|elif|else|enum|except|export|extends|false|final|finally|float|for|from|function|if|implements|import|in|int|interface|lambda|let|long|new|None|null|package|pass|private|protected|public|return|self|static|String|super|switch|this|throw|throws|True|true|try|var|void|while|with|yield';
const CODE_TOKENS = new RegExp(
  `(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)|(&quot;(?:(?!&quot;)[^\\n])*&quot;|&#39;(?:(?!&#39;)[^\\n])*&#39;)|\\b(${KEYWORDS})\\b|(?<![#\\w&])(\\d+(?:\\.\\d+)?)\\b`,
  'g');
function highlight(code) {
  return code.replace(CODE_TOKENS, (m, comment, str, kw, num) => {
    const cls = comment ? 'c' : str ? 's' : kw ? 'k' : 'n';
    return `<span class="t-${cls}">${m}</span>`;
  });
}

