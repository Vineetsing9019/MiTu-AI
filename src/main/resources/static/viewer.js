/* A cited PDF page with the quoted lines highlighted (5 Dec 2026). Opened from a citation chip:
   /viewer.html?doc=<id>&page=<n>&name=<file>&q=<quoted passage>. The file is fetched with this
   browser's workspace id, so only its owner can open it. pdf.js is served from MiTu itself. */
(() => {
  const p = new URLSearchParams(location.search);
  const docId = p.get('doc') || '';
  const quote = p.get('q') || '';
  let pageNo = Math.max(1, Number(p.get('page')) || 1);
  const $ = (s) => document.querySelector(s);
  let user = '';
  try { user = localStorage.getItem('mitu-user') || ''; } catch { /* private mode */ }
  const fileUrl = `/api/documents/${encodeURIComponent(docId)}/file?u=${encodeURIComponent(user)}`;
  $('#docName').textContent = p.get('name') || 'Document';
  $('#original').href = fileUrl + '#page=' + pageNo;
  try { if (localStorage.getItem('mitu-theme')) document.documentElement.dataset.theme = localStorage.getItem('mitu-theme'); } catch { /* ignore */ }

  pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
  const words = (t) => (t.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []);
  const wanted = new Set(words(quote.replace(/…$/, '')));
  let pdf;

  async function show() {
    const page = await pdf.getPage(pageNo);
    const box = $('#pageBox');
    const width = Math.min(900, box.parentElement.clientWidth - 16);
    const base = page.getViewport({ scale: 1 });
    const ratio = window.devicePixelRatio || 1;
    const vp = page.getViewport({ scale: width / base.width });
    for (const c of [$('#pdf'), $('#marks')]) {
      c.width = Math.floor(vp.width * ratio);
      c.height = Math.floor(vp.height * ratio);
      c.style.width = vp.width + 'px';
      c.style.height = vp.height + 'px';
    }
    box.style.width = vp.width + 'px';
    box.style.height = vp.height + 'px';
    const ctx = $('#pdf').getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    $('#pageInfo').textContent = `Page ${pageNo} of ${pdf.numPages}`;
    $('#prev').disabled = pageNo <= 1;
    $('#next').disabled = pageNo >= pdf.numPages;
    $('#original').href = fileUrl + '#page=' + pageNo;
    mark(page, vp, ratio);
  }

  /* A line is highlighted when most of its words are in the quoted passage. */
  async function mark(page, vp, ratio) {
    const m = $('#marks').getContext('2d');
    m.setTransform(ratio, 0, 0, ratio, 0, 0);
    m.clearRect(0, 0, vp.width, vp.height);
    if (!wanted.size) return;
    const text = await page.getTextContent();
    let first = null;
    m.fillStyle = 'rgba(255, 213, 79, 0.45)';
    for (const item of text.items) {
      const w = words(item.str || '');
      if (w.length < 2) continue;
      const hits = w.filter((x) => wanted.has(x)).length;
      if (hits / w.length < 0.6) continue;
      const t = pdfjsLib.Util.transform(vp.transform, item.transform);
      const h = Math.hypot(t[2], t[3]);
      const x = t[4];
      const y = t[5] - h;
      const width = item.width * vp.scale;
      m.fillRect(x - 1, y - 1, width + 2, h * 1.25);
      if (first === null || y < first) first = y;
    }
    $('#hint').hidden = first === null;
    if (first !== null) window.scrollTo({ top: Math.max(0, $('#pageBox').offsetTop + first - 120), behavior: 'smooth' });
  }

  $('#prev').addEventListener('click', () => { if (pageNo > 1) { pageNo--; show(); } });
  $('#next').addEventListener('click', () => { if (pageNo < pdf.numPages) { pageNo++; show(); } });
  addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') $('#prev').click();
    if (e.key === 'ArrowRight') $('#next').click();
  });
  let resize;
  addEventListener('resize', () => { clearTimeout(resize); resize = setTimeout(() => pdf && show(), 200); });

  fetch(fileUrl, { headers: { 'X-Mitu-User': user } })
    .then((r) => { if (!r.ok) throw new Error(r.status === 404 ? 'This file is no longer here (the free server forgets files when it restarts).' : 'Could not open the file.'); return r.arrayBuffer(); })
    .then((data) => pdfjsLib.getDocument({ data, isEvalSupported: false }).promise)
    .then((doc) => { pdf = doc; pageNo = Math.min(pageNo, pdf.numPages); return show(); })
    .catch((e) => { $('#pageInfo').textContent = e.message || 'Could not open the file.'; });
})();
