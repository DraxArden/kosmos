// Lettura delle bolle: riconoscimento del testo sul telefono e ricostruzione di materiali, quantità e seriali.
(function (root) {
  const K = { O: '0', D: '0', Q: '0', I: '1', L: '1', J: '1', ']': '1', '|': '1', S: '5', $: '5', B: '8', Z: '2', G: '6' };
  // Due codici con la stessa chiave differiscono solo per caratteri che si confondono (0/O, 1/I/L, 5/S, 8/B).
  const key = (t) => t.toUpperCase().replace(/[ODQILJ\]|S$BZG]/g, (c) => K[c]);
  const near = (a, b) => { a = key(a); b = key(b); if (a.length !== b.length) return false; let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return n < 2; };
  const clean = (t) => t.replace(/^[^\w$(]+|[^\w)\]|]+$/g, '').replace(/^5?\$/, 'S').replace(/\$/g, 'S').replace(/^(s\/?n|serial|matricola)[:.]?/i, '');
  const isCode = (t) => t.length >= 5 && t.length <= 40 && (t.match(/\d/g) || []).length >= 2 && /^[A-Z0-9][A-Z0-9\-/._\]|]*$/.test(t) && !/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(t) && !/^\d+[.,]\d+$/.test(t);
  const qty = (t) => { const m = t.match(/^(\d{1,5})(?:[.,]0+)?(?:pz|nr|pcs)?$/i); return m ? +m[1] : 0; };

  /* words: [{t, x0, y0, x1, y1, c}] con pagina già dritta. Risponde [{words, y, x}] riga per riga. */
  function lines(words, slope) {
    const w = words.map((o) => ({ ...o, yc: (o.y0 + o.y1) / 2 - slope * (o.x0 + o.x1) / 2, h: o.y1 - o.y0 })).sort((a, b) => a.yc - b.yc), out = [];
    const hs = w.map((o) => o.h).sort((a, b) => a - b), H = hs[hs.length >> 1] || 20;
    for (const o of w) { const l = out[out.length - 1]; if (l && Math.abs(o.yc - l.y) < H * .6) { l.words.push(o); l.y = l.words.reduce((s, q) => s + q.yc, 0) / l.words.length; } else out.push({ words: [o], y: o.yc }); }
    for (const l of out) l.words.sort((a, b) => a.x0 - b.x0);
    return out;
  }

  /* Riconosce la tabella dei materiali. prev: ultimo materiale della pagina precedente. */
  function parse(words, slope, width, prev) {
    const ls = lines(words.filter((w) => w.t.trim()), slope || 0), txt = (l) => l.words.map((w) => w.t).join(' '), rows = [];
    let a = ls.findIndex((l) => /(codice|part|articolo|cod\.)/i.test(txt(l)) && /(descri|q\.?t|quant)/i.test(txt(l))); if (a < 0) a = ls.findIndex((l) => /descrizione|description/i.test(txt(l)));
    let z = ls.findIndex((l, i) => i > a && /^\W*(\w{0,3}\W+)?(totale|total\b|peso|n[°.]? ?colli|aspetto|vettore|annotazioni)/i.test(txt(l))); if (z < 0) z = ls.length;
    let total = 0; for (let i = z; i < Math.min(z + 3, ls.length) && !total; i++) if (/total/i.test(txt(ls[z]))) for (const o of ls[i].words) if (o.x0 > width * .6) total = qty(o.t.replace(/[^\w.,]/g, '')) || total;
    let cur = prev || null; const items = [];
    const body = ls.slice(a + 1, z).map((l) => ({ l, w: l.words.map((o) => ({ ...o, raw: o.t.replace(/[|\]]/g, '').trim(), t: clean(o.t) })).filter((o) => o.t || o.raw === '-') })).map((o) => ({ ...o, w: o.w.slice(Math.max(0, o.w.findIndex((q) => q.t))) })).filter((o) => o.w.some((q) => q.t));
    // la colonna dei codici è la più a sinistra tra le righe che hanno anche una descrizione
    const heads = body.filter(({ w }) => isCode(w[0].t) && w.slice(1).some((o) => /[A-Za-z]{2,}/.test(o.t) && !isCode(o.t))), left = Math.min(...heads.map(({ w }) => w[0].x0));
    for (const { w } of body) {
      const head = isCode(w[0].t) && (Number.isFinite(left) ? Math.abs(w[0].x0 - left) < width * .05 : false);
      if (head) {
        const rest = w.slice(1), last = rest[rest.length - 1], q = last && last.x0 > width * .6 ? qty(last.t) : 0; if (q) rest.pop();
        const sn = rest.filter((o) => isCode(o.t) && o.x0 > width * .6);
        cur = { m: w[0].t, mw: w[0], name: rest.filter((o) => !sn.includes(o)).map((o) => o.raw).join(' ').replace(/\s+([,.;])/g, '$1'), q, ser: sn.map((o) => ({ s: o.t, w: o })) }; rows.push(cur); items.push(cur); continue;
      }
      const codes = w.filter((o) => isCode(o.t)), noise = w.filter((o) => !isCode(o.t) && !/^(s\/?n|serial\w*|matricol\w*|[-–—_=.:;,|]+)$/i.test(o.t)), last = w[w.length - 1];
      if (cur && codes.length && !noise.some((o) => o.t.length > 3)) for (const o of codes) cur.ser.push({ s: o.t, w: o });
      else if (cur && !cur.q && last.x0 > width * .75 && qty(last.t)) cur.q = qty(last.t);
    }
    return { rows, total };
  }
  const all = (p) => [...p.rows.flatMap((r) => [[r, 'm', r.mw], ...r.ser.map((s) => [s, 's', s.w])])];

  // ------------------------------------------------------------ parte che gira solo nel browser
  let wk;
  function worker() {
    return wk ||= (async () => {
      if (!root.Tesseract) await new Promise((y, n) => { const s = document.createElement('script'); s.src = 'vendor/ocr/tesseract.min.js'; s.onload = y; s.onerror = n; document.head.append(s); });
      const u = (p) => new URL('vendor/ocr/' + p, document.baseURI).href.replace(/\/$/, '');
      return Tesseract.createWorker('eng', 1, { workerPath: u('worker.min.js'), corePath: u(''), langPath: u(''), workerBlobURL: false });
    })().catch((e) => { wk = null; throw e; });
  }
  const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  function turned(im, rot, long) {
    const k = Math.min(1, long / Math.max(im.naturalWidth, im.naturalHeight)), w = Math.round(im.naturalWidth * k), h = Math.round(im.naturalHeight * k), c = rot % 180 ? canvas(h, w) : canvas(w, h), x = c.getContext('2d', { willReadFrequently: true });
    x.filter = 'grayscale(1)'; x.translate(c.width / 2, c.height / 2); x.rotate(rot * Math.PI / 180); x.imageSmoothingQuality = 'high'; x.drawImage(im, -w / 2, -h / 2, w, h); return c;
  }
  // Toglie le ombre: divide ogni punto per la luce della carta intorno.
  function flat(c) {
    const s = 16, w = Math.ceil(c.width / s), h = Math.ceil(c.height / s), t = canvas(w, h), tx = t.getContext('2d'); tx.imageSmoothingQuality = 'high'; tx.drawImage(c, 0, 0, w, h);
    const d = tx.getImageData(0, 0, w, h), m = new Uint8ClampedArray(d.data);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = 1; for (let j = Math.max(0, y - 2); j <= Math.min(h - 1, y + 2); j++) for (let i = Math.max(0, x - 2); i <= Math.min(w - 1, x + 2); i++) v = Math.max(v, m[(j * w + i) * 4]); const o = (y * w + x) * 4; d.data[o] = d.data[o + 1] = d.data[o + 2] = v; }
    tx.putImageData(d, 0, 0); const b = canvas(c.width, c.height), bx = b.getContext('2d', { willReadFrequently: true }); bx.imageSmoothingQuality = 'high'; bx.drawImage(t, 0, 0, b.width, b.height);
    const g = bx.getImageData(0, 0, b.width, b.height), p = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < p.length; i += 4) { const v = p[i] / g.data[i] * 255; g.data[i] = g.data[i + 1] = g.data[i + 2] = v; } bx.putImageData(g, 0, 0); return b;
  }
  async function ocr(c, psm, list) {
    const w = await worker(); await w.setParameters({ tessedit_pageseg_mode: String(psm), tessedit_char_whitelist: list || '' });
    const { data } = await w.recognize(c, {}, { blocks: true, text: true }), words = [], sl = [];
    for (const b of data.blocks || []) for (const p of b.paragraphs) for (const l of p.lines) { const q = l.baseline; if (q && q.x1 - q.x0 > c.width * .15) sl.push((q.y1 - q.y0) / (q.x1 - q.x0)); for (const o of l.words) words.push({ t: o.text, c: o.confidence, ...o.bbox }); }
    sl.sort((x, y) => x - y); return { words, slope: sl[sl.length >> 1] || 0, text: data.text.trim() };
  }
  const good = (r) => r.words.filter((w) => w.c > 70 && /[A-Za-z0-9]{3}/.test(w.t)).length;

  /* Legge una foto. say(testo) aggiorna l'avanzamento; codes(canvas) legge i codici a barre. */
  async function read(file, say, codes, prev) {
    const url = URL.createObjectURL(file), im = new Image();
    try {
      im.src = url; await im.decode(); say('Cerco il verso del foglio…');
      let rot = 0, top = -1; for (const r of [0, 90, 270, 180]) { const n = good(await ocr(turned(im, r, 1500), 3)); if (n > top) { top = n; rot = r; } if (n > 45) break; }
      if (top < 8) throw { say: 'Non riesco a leggere il testo. Rifai la foto dall’alto, vicino e con buona luce.' };
      say('Leggo materiali e seriali…'); const c1 = flat(turned(im, rot, 3467)), r1 = await ocr(c1, 3), p = parse(r1.words, r1.slope, c1.width, prev);
      say('Seconda lettura di controllo…'); const c2 = turned(im, rot, 2667), r2 = await ocr(c2, 3), k = c1.width / c2.width; p.total ||= parse(r2.words, r2.slope, c2.width).total;
      const list = all(p); let i = 0;
      for (const [o, f, w] of list) {
        say(`Controllo i codici, ${++i} di ${list.length}…`); const cx = (w.x0 + w.x1) / 2, cy = (w.y0 + w.y1) / 2, h = w.y1 - w.y0, pad = Math.round(h * .5);
        const b = r2.words.find((q) => q.x0 * k < cx && q.x1 * k > cx && q.y0 * k < cy && q.y1 * k > cy), s = 2, crop = canvas((w.x1 - w.x0 + pad * 2) * s, (h + pad * 2) * s);
        const x = crop.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, crop.width, crop.height); x.imageSmoothingQuality = 'high'; x.drawImage(c1, w.x0 - pad, w.y0 - pad, w.x1 - w.x0 + pad * 2, h + pad * 2, 0, 0, crop.width, crop.height);
        const c = (await ocr(crop, 7, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-/.')).text.replace(/\s/g, ''), v = [o[f], b && clean(b.t), clean(c)].filter((t) => t && t.length > 3);
        const n = {}; v.forEach((t) => { n[t] = (n[t] || 0) + 1; }); const win = Object.keys(n).sort((q, e) => n[e] - n[q])[0] || o[f];
        // nei codici articolo S e L scambiate per 5 e 1 sono l'errore tipico: basta che una lettura le abbia viste
        const best = f === 'm' ? [...win].map((h, j) => { const alt = v.filter((t) => t.length === win.length).map((t) => t[j]); return h === '5' && alt.includes('S') ? 'S' : h === '1' && alt.includes('L') ? 'L' : h; }).join('') : win;
        o[f] = best.replace(/[\]|]/g, 'J'); o[f === 'm' ? 'mchk' : 'chk'] = v.length < 2 || n[win] < v.length || /[\]|]/.test(win); o[f === 'm' ? 'mimg' : 'img'] = crop.toDataURL('image/jpeg', .8);
      }
      let num = ''; try { const used = new Set(list.map(([o, f]) => o[f])); num = (await codes(c1)).map((q) => q.t).find((t) => t.length > 5 && t.length < 30 && !used.has(t)) || ''; } catch (e) { console.error(e); }
      if (!num) num = (r1.text.match(/(?:ddt|bolla|documento|ord\.? ?nr)[^\w\n]{0,6}(?:n[r.°]*[^\w\n]{0,3})?(\w*\d[\w/-]{3,})/i) || [])[1] || '';
      return { ...p, num };
    } finally { URL.revokeObjectURL(url); }
  }
  const api = { key, near, parse, read, warm: () => worker().catch(console.error) };
  if (typeof module !== 'undefined') module.exports = api; else root.Bolla = api;
})(typeof self !== 'undefined' ? self : this);
