// Logica senza interfaccia: riconoscimento dei codici in etichetta e unione dei dati.
(function (root) {
  const shape = (t) => t.replace(/[0-9]/g, '9').replace(/[A-Za-z]/g, 'A');
  const K_SER = /^(?:s\/?n|serial(?:e| ?n(?:o|umber|r)?\.?)?|ser|matricola)\s*[:=#]\s*(.+)$/i;
  const K_MOD = /^(?:p\/?n|mod(?:el(?:lo)?)?|model ?n(?:o|umber)?\.?|ref|art(?:icolo)?|type|product)\s*[:=#]\s*(.+)$/i;

  // Un codice può contenere più valori (GS1, oppure un QR con campi separati): li divide.
  function expand(codes) {
    const out = [], seen = new Set();
    const add = (t, c, hint) => { t = t.trim(); if (!t) return; if (!seen.has(t)) { seen.add(t); out.push({ t, f: c.f, y: c.y, hint }); } else if (hint) out.find((o) => o.t === t).hint ||= hint; };
    const tag = (t, c) => { const s = t.match(K_SER), m = t.match(K_MOD); if (s) add(s[1], c, 'serial'); else if (m) add(m[1], c, 'model'); else return false; return true; };
    for (const c of codes) {
      const t = c.t.trim(), gs = [...t.matchAll(/\((\d{2,4})\)([^(]+)/g)];
      // formato industriale ISO 15434 (QR Huawei e simili): 1P = codice articolo, S = seriale
      if (/^\[\)>/.test(t)) { for (const x of t.split(/[\x1c-\x1e\x04␜␝␞␄]/)) { const m = x.match(/^(\d{0,2}[A-Z])(.+)$/); if (m && /^(1P|P|S|3S)$/.test(m[1])) add(m[2], c, /S$/.test(m[1]) ? 'serial' : m[1] === '1P' ? 'model' : undefined); } continue; }
      const di = t.match(/^\((\d{0,2}S)\)\s*(\S+)(?:\s+(\S+))?$/); // SIAE: (3S)articolo seriale nello stesso codice
      if (di) { if (di[3]) { add(di[2], c, 'model'); add(di[3], c, 'serial'); } else add(di[2], c, 'serial'); continue; }
      const dp = t.match(/^\((1?P)\)\s*(\S+)$/); if (dp) { add(dp[2], c, dp[1] === '1P' ? 'model' : undefined); continue; }
      if (gs.length && t.startsWith('(')) { for (const [, ai, v] of gs) add(v, c, ai === '21' ? 'serial' : /^(01|02|240|241)$/.test(ai) ? 'model' : undefined); continue; }
      if (!/[;,|\n\r\t?&]/.test(t) && tag(t, c)) continue;
      const parts = t.split(/[;,|\n\r\t?&]+/).map((p) => p.trim()).filter((p) => p.length > 2);
      if (parts.length > 1) { for (const p of parts) if (!tag(p, c) && !/^https?:/i.test(p)) add(p, c); } else add(t, c);
    }
    return out;
  }

  // Quanto un codice somiglia ai seriali già confermati per quel modello.
  function score(c, r) {
    if (!r || (r.ign || []).includes(c.t)) return 0;
    if (c.f !== r.f) return 0;
    if (r.shapes.includes(shape(c.t))) return (r.ignShapes || []).includes(shape(c.t)) ? 2 : 3;
    return r.shapes.some((s) => s.length === c.t.length) ? 2 : 0;
  }
  function best(list, r) {
    const l = list.map((c) => [score(c, r), c]).filter((x) => x[0] > 1).sort((a, b) => b[0] - a[0]);
    return l.length && (l.length === 1 || l[0][0] > l[1][0]) ? l[0][1].t : '';
  }

  /* codes: [{t,f,y}]  db: {models:[{code}], units:[{s,m}], rules:[{m,f,shapes,ign,ignShapes,mf,mshape}]}
     Risponde {model, serial, codes}; un valore vuoto vuol dire "da chiedere". */
  function guess(codes, db) {
    const c = expand(codes), has = new Set(c.map((x) => x.t));
    // seriale atteso da una bolla: il modello lo dice la bolla
    const ex = (db.expected || []).filter((x) => has.has(x.s)); if (ex.length === 1) return { model: ex[0].m, serial: ex[0].s, codes: c };
    const us = db.units.filter((u) => has.has(u.s)), strict = us.filter((u) => has.has(u.m));
    const u = strict.length === 1 ? strict[0] : !strict.length && us.length === 1 ? us[0] : null;
    if (us.length > 1 && !u) return { model: '', serial: '', many: true, codes: c };
    const ms = db.models.filter((m) => has.has(m.code));
    if (u && (!ms.length || ms.some((m) => m.code === u.m))) return { model: u.m, serial: u.s, codes: c };
    let model = ms.length === 1 ? ms[0].code : '';
    if (ms.length > 1) return { model: '', serial: '', many: true, codes: c };
    const hs = c.filter((x) => x.hint === 'serial'), hm = c.filter((x) => x.hint === 'model');
    if (model) {
      const rest = c.filter((x) => x.t !== model);
      const un = (db.expected || []).filter((e) => e.m === model && e.chk && db.near), nr = rest.filter((x) => un.some((e) => db.near(e.s, x.t))); // lettura incerta in bolla
      return { model, serial: hs.length === 1 ? hs[0].t : nr.length === 1 ? nr[0].t : best(rest, db.rules.find((r) => r.m === model)), codes: c };
    }
    if (hm.length === 1) model = hm[0].t;
    let serial = hs.length === 1 ? hs[0].t : '';
    if (!model || !serial) for (const r of db.rules) {
      const m = model ? [{ t: model }] : c.filter((x) => x.f === r.mf && shape(x.t) === r.mshape && x.t !== serial);
      if (m.length !== 1) continue;
      const s = serial || best(c.filter((x) => x.t !== m[0].t), r);
      if (s) { model = m[0].t; serial = s; break; }
    }
    return { model, serial, codes: c };
  }

  // Impara dall'abbinamento confermato dall'utente.
  function learn(old, model, serial, codes) {
    const s = codes.find((c) => c.t === serial), m = codes.find((c) => c.t === model);
    if (!s) return old || null;
    const add = (l, v) => [...new Set([v, ...(l || [])])].slice(0, 8);
    const r = { ...(old || {}), id: 'r:' + model, m: model, f: s.f, shapes: old && old.f === s.f ? add(old.shapes, shape(serial)) : [shape(serial)] };
    if (m) { r.mf = m.f; r.mshape = shape(model); }
    for (const c of codes) if (c !== s && c !== m) { r.ign = add(r.ign, c.t); r.ignShapes = add(r.ignShapes, shape(c.t)); }
    return r;
  }

  // Unione: vince la modifica più recente, ma la storia dei movimenti non si perde mai.
  function merge(mine, theirs) {
    let diff = false;
    for (const [k, v] of Object.entries(theirs || {})) {
      const l = Object.hasOwn(mine, k) ? mine[k] : null;
      if (!l) { mine[k] = v; diff = true; continue; }
      const win = (v.at || 0) > (l.at || 0) ? v : l;
      if (Array.isArray(v.h) || Array.isArray(l.h)) { // "h" è la storia dei pezzi; negli elementi della mappa è un numero
        const seen = new Set(), h = [...(l.h || []), ...(v.h || [])].filter((e) => { const id = e.t + e.o; return !seen.has(id) && seen.add(id); }).sort((a, b) => a.t - b.t);
        if (win !== l || h.length !== (l.h || []).length) { mine[k] = { ...win, h }; diff = true; }
      } else if (win !== l) { mine[k] = v; diff = true; }
    }
    return diff;
  }
  const canon = (v) => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v ?? null);
  const shard = (id) => { let h = 0; for (const c of id) h = (Math.imul(h, 31) + c.codePointAt(0)) >>> 0; return (h % 16).toString(16); };
  const api = { shape, expand, guess, learn, merge, canon, shard };
  if (typeof module !== 'undefined') module.exports = api; else root.L = api;
})(typeof self !== 'undefined' ? self : this);
