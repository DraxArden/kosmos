'use strict';
/* KOSMOS: giacenze di magazzino per modello e seriale. Dati sul dispositivo, condivisi tramite un repository GitHub privato. */
const $ = (i) => document.getElementById(i), esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), rid = () => Math.random().toString(36).slice(2, 10), NO = 'x';
const cmp = (a, b) => String(a).localeCompare(String(b), 'it', { numeric: true, sensitivity: 'base' });

// ---------------------------------------------------------------- dati sul dispositivo (IndexedDB)
const COLS = ['models', 'map', 'rules', 'cfg'], EVERY = [...COLS, 'bolle', 'units'];
let S = { models: {}, units: {}, map: {}, rules: {}, cfg: {}, bolle: {}, sha: {}, dirty: {}, set: { repo: '', token: '', branch: 'main', who: '' } };
const idb = new Promise((y, n) => { const r = indexedDB.open('kosmos', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => y(r.result); r.onerror = () => n(r.error); });
let saving = false, again = false;
async function save() {
  if (saving) { again = true; return; }
  saving = true;
  try { const db = await idb; await new Promise((y, n) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(S, 'state'); t.oncomplete = y; t.onerror = t.onabort = () => n(t.error); }); }
  catch (e) { console.error(e); toast('Non riesco a salvare sul dispositivo: controlla lo spazio libero.'); }
  saving = false; if (again) { again = false; save(); }
}
const live = (c) => Object.values(S[c]).filter((o) => !o.del);
const get = (c, id) => { const o = Object.hasOwn(S[c], id) ? S[c][id] : null; return o && !o.del ? o : null; };
// Ogni modifica passa da qui: data di modifica, file da inviare, salvataggio.
function put(c, o) {
  const old = Object.hasOwn(S[c], o.id) ? S[c][o.id] : null;
  S[c][o.id] = { ...o, at: Math.max(Date.now(), (old?.at || 0) + 1) };
  S.dirty[c === 'units' ? 'units-' + L.shard(o.id) : c === 'bolle' ? 'bolle' : 'base'] = 1; save(); schedule();
}
const del = (c, id) => { const o = S[c][id]; if (o) put(c, { ...o, del: true }); };

const model = (code) => get('models', 'm:' + code), uid = (m, s) => 'u:' + s + '|' + m, unit = (m, s) => get('units', uid(m, s));
const inS = (f = () => true) => live('units').filter((u) => u.st === 'in' && f(u));
const cfg = () => ({ w: 16, h: 20, ...S.cfg.map });
const shelf = (e) => e?.kind === 'shelf', holds = (e) => e && (e.kind === 'shelf' || e.kind === 'area'), el = (id) => get('map', id);
const split = (l) => { const [a, b, c] = String(l).split('.'); return { el: a, b: +b || 1, l: +c || 1 }; };
const locN = (l) => { if (!l || l === NO) return 'Da posizionare'; const p = split(l), e = el(p.el); return !e ? 'Posizione rimossa' : shelf(e) ? `${e.name}-${p.b}-${p.l}` : e.name; };
const holders = () => live('map').filter(holds).sort((a, b) => cmp(a.name, b.name));
const lost = (u) => u.loc === NO || !el(split(u.loc).el);

// ---------------------------------------------------------------- messaggi
let tt;
function toast(m, act, fn) {
  const t = $('toast'); t.textContent = m;
  if (act) { const b = document.createElement('button'); b.textContent = act; b.onclick = () => { t.hidden = true; fn(); }; t.append(b); }
  ($('dlg').open ? $('dlg') : document.body).append(t); t.hidden = false; clearTimeout(tt); tt = setTimeout(() => { t.hidden = true; }, act ? 8000 : 4500);
}
let ac;
function beep(ok = true) { try { navigator.vibrate?.(ok ? 60 : [60, 60, 60]); ac ||= new AudioContext(); ac.resume(); const o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = ok ? 1250 : 330; g.gain.value = .12; o.connect(g).connect(ac.destination); o.start(); o.stop(ac.currentTime + .1); } catch { /* senza audio */ } }

// ---------------------------------------------------------------- movimenti
const OPN = { in: 'Entrata', out: 'Uscita', mv: 'Spostamento', undo: 'Annullamento' };
function act(op, m, s, to, b, quiet) {
  const id = uid(m, s), prev = get('units', id), raw = Object.hasOwn(S.units, id) ? S.units[id] : null, e = { t: Date.now(), o: op, ...(S.set.who ? { by: S.set.who } : {}) };
  if (op === 'out' || op === 'mv') e.a = prev.loc;
  if (op === 'in' || op === 'mv') e.b = to;
  // il nome della posizione resta leggibile nello storico anche se lo scaffale cambia
  if (e.a) e.an = locN(e.a); if (e.b) e.bn = locN(e.b);
  const n = { id, m, s, st: op === 'out' ? 'out' : 'in', loc: op === 'out' ? NO : to, ...(b || raw?.b ? { b: b || raw.b } : {}), h: [...(raw?.h || []), e] };
  put('units', n); if (quiet) return; beep(); render();
  toast(`${OPN[op]}: ${s}`, 'Annulla', () => {
    const cur = S.units[id], h = [...cur.h, { t: Date.now(), o: 'undo', ...(S.set.who ? { by: S.set.who } : {}) }];
    put('units', prev ? { ...prev, h } : { ...cur, h, del: true }); render(); toast('Annullato.');
  });
}

// ---------------------------------------------------------------- fotocamera e lettura
let op = 'in', loc = NO, tab = 'scansiona', sheet = null, stream = null, loop = 0, seen = new Map(), done = { s: '', t: 0 }, stable = '', stableN = 0;
let wk, wid = 0; const waits = new Map();
function decode(img) {
  if (!wk) { wk = new Worker('worker.js'); wk.onmessage = ({ data: d }) => { const w = waits.get(d.id); waits.delete(d.id); d.error ? w?.n(new Error(d.error)) : w?.y(d.codes); }; wk.onerror = (e) => { waits.forEach((w) => w.n(e)); waits.clear(); wk = null; }; }
  return new Promise((y, n) => { const id = ++wid; waits.set(id, { y, n }); wk.postMessage({ id, w: img.width, h: img.height, buf: img.data.buffer }, [img.data.buffer]); });
}
const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
async function camStart() {
  if (stream) return;
  $('camon').disabled = true;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw { name: 'NoCam' };
    const st = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    if (tab !== 'scansiona' || document.hidden) { st.getTracks().forEach((t) => t.stop()); return; }
    stream = st; $('vid').srcObject = st; await $('vid').play(); localStorage.setItem('kosmos.cam', '1');
    $('camoff').hidden = true; $('camtools').hidden = false; $('hint').hidden = false;
    const tr = st.getVideoTracks()[0], c = tr.getCapabilities?.() || {}; tr.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    tr.onended = camStop;
    $('torch').hidden = !c.torch; $('torch').className = ''; $('torch').onclick = () => { const on = !$('torch').classList.contains('on'); tr.applyConstraints({ advanced: [{ torch: on }] }).then(() => $('torch').classList.toggle('on', on)).catch(() => {}); };
    $('zoomb').hidden = !(c.zoom?.max >= 2); $('zoomb').className = ''; $('zoomb').onclick = () => { const on = !$('zoomb').classList.contains('on'); tr.applyConstraints({ advanced: [{ zoom: on ? 2 : c.zoom.min }] }).then(() => $('zoomb').classList.toggle('on', on)).catch(() => {}); };
    reset(); tick(++loop);
  } catch (e) { console.error(e); camStop(); $('camerr').textContent = { NotAllowedError: 'Fotocamera non autorizzata: consentila nelle impostazioni del browser per questo sito.', NotFoundError: 'Nessuna fotocamera trovata.', NotReadableError: 'La fotocamera è usata da un’altra app.', NoCam: 'La fotocamera funziona solo su una pagina https.' }[e.name] || 'La fotocamera non si avvia. Riprova o usa una foto.'; }
  finally { $('camon').disabled = false; }
}
function camStop() { loop++; stream?.getTracks().forEach((t) => t.stop()); stream = null; $('vid').srcObject = null; $('camoff').hidden = false; $('camtools').hidden = $('hint').hidden = true; $('use').hidden = true; $('manual').hidden = false; }
function reset() { seen.clear(); stable = ''; stableN = 0; paint([], 1); hint(); }
// Legge solo la parte di immagine che si vede sullo schermo.
async function tick(me) {
  while (me === loop && stream) {
    const v = $('vid'), box = $('cam').getBoundingClientRect();
    if (sheet || !v.videoWidth || !box.width) { await new Promise((r) => setTimeout(r, 150)); continue; }
    const k = Math.max(box.width / v.videoWidth, box.height / v.videoHeight), w = Math.round(box.width / k), h = Math.round(box.height / k);
    cv.width = w; cv.height = h; cx.drawImage(v, (v.videoWidth - w) / 2, (v.videoHeight - h) / 2, w, h, 0, 0, w, h);
    try { const c = await decode(cx.getImageData(0, 0, w, h)); if (me !== loop || sheet) continue; found(c, k); }
    catch (e) { console.error(e); hint('Il lettore di codici non si è caricato. Controlla la rete e riapri.'); await new Promise((r) => setTimeout(r, 2000)); }
    await new Promise((r) => setTimeout(r, 40));
  }
}
function paint(codes, k, g) {
  const o = $('ov'), d = devicePixelRatio || 1, b = $('cam').getBoundingClientRect(); o.width = b.width * d; o.height = b.height * d;
  const c = o.getContext('2d'); c.scale(d * k, d * k); c.lineWidth = 4 / k; c.lineJoin = 'round';
  for (const x of codes) { c.strokeStyle = g && (x.t === g.model || x.t === g.serial) ? '#3ddc84' : '#f36b1c'; c.beginPath(); x.p.forEach((q, i) => i ? c.lineTo(...q) : c.moveTo(...q)); c.closePath(); c.stroke(); }
}
const gdb = () => ({ models: live('models'), units: live('units'), rules: live('rules'), expected: openB().flatMap((b) => b.rows.flatMap((r) => r.ser.filter((x) => !got(b, r, x.s)).map((x) => ({ m: r.m, s: x.s, chk: x.chk })))), near: Bolla.near });
function hint(t) { $('hint').textContent = t || 'Inquadra tutta l’etichetta'; }
function found(codes, k) {
  const now = Date.now(), jn = codes.map((c) => parseJoin(c.t)).find(Boolean); if (jn) return open('join', jn);
  for (const c of codes) { const o = seen.get(c.t) || { n: 0 }; seen.set(c.t, { t: c.t, f: c.f, y: c.y, n: o.n + 1, last: now }); }
  for (const [t, o] of seen) if (now - o.last > 2500) seen.delete(t);
  const sure = [...seen.values()].filter((o) => o.n > 1).sort((a, b) => a.y - b.y), g = L.guess(sure, gdb()); paint(codes, k, g);
  if (done.s && codes.some((c) => c.t.includes(done.s))) done.t = now;
  if (done.s && now - done.t < 2500) { $('use').hidden = true; $('manual').hidden = false; return hint('Fatto' + (done.m ? ', ' + done.m : '') + '. Passa alla prossima scatola'); } done.s = '';
  $('use').hidden = !sure.length; $('manual').hidden = !!sure.length; $('use').textContent = g.codes.length === 1 ? 'Usa questo codice' : `Scegli tra ${g.codes.length} codici`; $('use').onclick = () => pickCodes(g);
  if (g.many) return hint('Vedo più scatole: avvicinati a una sola');
  if (g.model && g.serial) { const key = g.model + '|' + g.serial; stableN = key === stable ? stableN + 1 : 0; stable = key; hint(g.serial); if (stableN >= 2) { beep(); resolve(g); } return; }
  if (op === 'find' && g.model && model(g.model) && sure.length && now - (found.t ||= now) > 1800) { found.t = 0; beep(); return open('model', { code: g.model }); }
  if (!g.model) found.t = 0;
  hint(g.model ? `Modello ${g.model}: cerco il seriale` : sure.length ? 'Etichetta nuova: tocca il pulsante arancione' : '');
}
function pickCodes(g) { if (op === 'find') { const u = live('units').filter((x) => g.codes.some((c) => c.t === x.s)); if (u.length === 1) return open('unit', { id: u[0].id }); } open('codes', { codes: g.codes, model: g.model, serial: g.serial }); }
function resolve(g) { const u = unit(g.model, g.serial); if (op === 'find' && u) return open('unit', { id: u.id }); if (!model(g.model)) return open('codes', g); open('confirm', { m: g.model, s: g.serial, codes: g.codes }); }
$('photo').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return; toast('Leggo la foto…'); const url = URL.createObjectURL(f);
  try {
    const im = new Image(); im.src = url; await im.decode(); let codes = [];
    for (const max of [2000, 3400, 1100]) { const k = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight)); cv.width = im.naturalWidth * k; cv.height = im.naturalHeight * k; cx.drawImage(im, 0, 0, cv.width, cv.height); const c = await decode(cx.getImageData(0, 0, cv.width, cv.height)); if (c.length > codes.length) codes = c; if (codes.length > 1) break; }
    $('toast').hidden = true; const j = codes.map((c) => parseJoin(c.t)).find(Boolean); if (j) return open('join', j);
    if (!codes.length) return toast('Nessun codice leggibile nella foto. Avvicinati ed evita i riflessi.');
    const g = L.guess(codes, gdb()); g.model && g.serial ? resolve(g) : pickCodes(g);
  } catch (err) { console.error(err); toast('Non riesco a leggere questa foto.'); } finally { URL.revokeObjectURL(url); }
};
$('camon').onclick = () => { try { ac ||= new AudioContext(); } catch { /* senza audio */ } camStart(); };
$('manual').onclick = () => open('codes', { codes: [], model: '', serial: '' });
$('ops').onclick = (e) => { const b = e.target.closest('[data-op]'); if (b) { op = b.dataset.op; done.s = ''; reset(); rScan(); } };
$('locb').onclick = () => open('loc', { cur: loc, then: (l) => { loc = l; close(); } });
function rScan() { $('ops').querySelectorAll('button').forEach((b) => { b.className = b.dataset.op === op ? 'on' : ''; b.setAttribute('aria-pressed', b.dataset.op === op); }); if (loc !== NO && !el(split(loc).el)) loc = NO; $('locb').hidden = op === 'out' || op === 'find'; $('loct').textContent = locN(loc); if (!stream && localStorage.getItem('kosmos.cam') && !rScan.tried) { rScan.tried = true; camStart(); } }

// ---------------------------------------------------------------- bolle
// Una bolla è {id, num, note, rows:[{m, name, q, ser:[{s, chk}]}]}. Un pezzo è arrivato quando la sua scheda porta l'id della bolla.
const openB = () => live('bolle').filter((b) => !b.closed), got = (b, r, s) => get('units', uid(r.m, s))?.b === b.id;
const gotN = (b, r) => live('units').filter((u) => u.b === b.id && u.m === r.m).length, want = (r) => Math.max(r.q || 0, r.ser.length);
const prog = (b) => b.rows.reduce((a, r) => [a[0] + Math.min(gotN(b, r), want(r)), a[1] + want(r)], [0, 0]);
// Cerca il pezzo nelle bolle aperte: uguale, quasi uguale (lettura incerta), oppure solo il modello.
function expect(m, s) {
  let model = null;
  for (const b of openB()) for (const r of b.rows) {
    if (r.ser.some((x) => x.s === s)) return { b, r, s }; if (r.m !== m) continue;
    const l = r.ser.filter((x) => !got(b, r, x.s) && (Bolla.key(x.s) === Bolla.key(s) || (x.chk && Bolla.near(x.s, s)))); if (l.length === 1) return { b, r, s: l[0].s, fix: true };
    if (gotN(b, r) < want(r)) model ||= { b, r };
  }
  return model;
}
function receive(x, m, s, to, quiet) { // se l'etichetta corregge la bolla, la bolla si aggiorna
  if (x?.fix) put('bolle', { ...x.b, rows: x.b.rows.map((r) => r === x.r ? { ...r, ser: r.ser.map((q) => q.s === x.s ? { s } : q) } : r) });
  act('in', m, s, to, x?.b.id, quiet);
}
const bt = (b) => b.num || 'Bolla senza numero';
let draft = null, reading = false;
function rBolle() {
  $('b-draft').hidden = !draft || reading; $('b-list').innerHTML = live('bolle').sort((a, b) => !!a.closed - !!b.closed || b.t - a.t).map((b) => { const [n, t] = prog(b); return `<button class="it" data-b="${esc(b.id)}"><span><b>${esc(bt(b))}</b><br><span class="code">${esc([b.note, new Date(b.t).toLocaleDateString('it-IT')].filter(Boolean).join(', '))}</span></span><span class="num">${n}<small style="font-size:16px;font-weight:500"> di ${t}</small></span><span class="chips"><span class="chip${!b.closed && n < t ? ' w' : ''}">${b.closed ? 'Chiusa' : n >= t ? 'Tutto arrivato' : `Mancano ${t - n}`}</span></span></button>`; }).join('') || '<p class="mut">Ancora nessuna bolla. Dopo la foto controlli l’elenco, poi spunti le scatole scansionandole.</p>';
}
async function readB(e) {
  const fs = [...e.target.files]; e.target.value = ''; if (!fs.length || reading) return; reading = true; const d = draft = { num: '', note: '', rows: [], total: 0 }, M = $('b-msg');
  document.querySelectorAll('#bolle .btn').forEach((b) => { b.style.opacity = .5; }); $('b-draft').hidden = true;
  try {
    for (const [i, f] of fs.entries()) { const r = await Bolla.read(f, (t) => { M.textContent = (fs.length > 1 ? `Foglio ${i + 1} di ${fs.length}. ` : '') + t; }, (c) => decode(c.getContext('2d').getImageData(0, 0, c.width, c.height)), d.rows[d.rows.length - 1]); d.num ||= r.num; d.total ||= r.total; d.rows.push(...r.rows); }
    for (const r of d.rows) { const k = model(r.m) || live('models').filter((m) => Bolla.key(m.code) === Bolla.key(r.m))[0]; if (k) { r.m = k.code; r.name = k.name; r.mchk = false; } delete r.mw; r.ser.forEach((x) => { delete x.w; }); }
    M.textContent = ''; beep(); if (!d.rows.length) { d.rows.push({ m: '', name: '', q: 0, ser: [] }); toast('Non ho riconosciuto l’elenco dei materiali: puoi scriverlo a mano o rifare la foto.'); } open('bolla-edit', { d });
  } catch (x) { console.error(x); draft = null; beep(false); M.textContent = x?.say || 'Lettura non riuscita. La prima volta serve la rete per scaricare il lettore; poi funziona anche senza.'; }
  reading = false; document.querySelectorAll('#bolle .btn').forEach((b) => { b.style.opacity = ''; }); if (tab === 'bolle') rBolle();
}
$('b-cam').onchange = $('b-gal').onchange = readB; $('b-draft').onclick = () => open('bolla-edit', { d: draft });
$('b-new').onclick = () => { if (!reading) open('bolla-edit', { d: draft = { num: '', note: '', rows: [{ m: '', name: '', q: 0, ser: [] }], total: 0 } }); };

// ---------------------------------------------------------------- schede
function open(k, a = {}) { sheet = { k, a }; $('sheet').innerHTML = T[k](a); B[k]?.(a); if (!$('dlg').open) $('dlg').showModal(); $('dlg').scrollTop = 0; }
const close = () => $('dlg').close();
$('dlg').onclose = () => { sheet = null; document.body.append($('toast')); if (stream) reset(); render(); };
$('dlg').onclick = (e) => { if (e.target.closest('[data-x]') || (e.target === $('dlg') && !['codes', 'model-edit', 'settings', 'bolla-edit'].includes(sheet?.k))) close(); };
const head = (t, s = '') => `<div class="row sp nowrap" style="align-items:start"><div><h3 style="overflow-wrap:anywhere">${t}</h3>${s}</div><button data-x>Chiudi</button></div>`;
const mname = (c) => model(c)?.name || c;
const front = (e, cur, info) => { let h = `<div class="scroll"><div class="front" style="grid-template-columns:repeat(${e.bays},72px)">`; for (let l = e.levels; l; l--) for (let b = 1; b <= e.bays; b++) { const k = `${e.id}.${b}.${l}`, n = inS((u) => u.loc === k).length; h += `<button data-l="${esc(k)}" class="${n ? 'full' : ''}${k === cur ? ' cur' : ''}"${info && !info(k) ? ' style="opacity:.45"' : ''}>${b}-${l}<span>${n ? n + ' pz' : 'vuoto'}</span></button>`; } return h + '</div></div><p class="mut small">Visto di fronte: campata e ripiano, il ripiano 1 è in basso.</p>'; };
const opt = (v, t) => `<option value="${esc(v)}">${esc(t)}</option>`;
const T = {
  codes: ({ codes, model: m, serial: s }) => head(codes.length ? 'Quale codice è cosa?' : 'Scrivi i codici', codes.length ? '<p class="mut small">Basta dirlo una volta: la prossima etichetta dello stesso modello la riconosco da solo.</p>' : '')
    + codes.map((c, i) => `<div class="cd"><b>${esc(c.t)}</b><div class="two"><button data-r="model" data-i="${i}">Modello</button><button data-r="serial" data-i="${i}">Seriale</button></div></div>`).join('')
    + `<form id="cf" class="stack"><label class="f">Codice modello<input id="c-model" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="200" value="${esc(m)}" list="ml"></label><datalist id="ml">${live('models').map((x) => opt(x.code, x.name)).join('')}</datalist><label class="f">Numero di serie<input id="c-serial" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="200" value="${esc(s)}"></label><label class="f" id="c-newl">Nome del materiale<input id="c-name" autocomplete="off" maxlength="100" placeholder="Modello nuovo: dagli un nome" value="${esc((codes.find((c) => !c.hint && c.t !== m && c.t !== s && /[A-Za-z]{2,}.*\s.*[A-Za-z]{2,}/.test(c.t) && c.t.length > 10) || {}).t || '')}"></label><button class="pri big">Continua</button></form>`,
  confirm: ({ m, s, codes }) => {
    const x = op === 'out' ? null : expect(m, s), u = unit(m, s), isIn = u?.st === 'in', here = isIn && u.loc === loc; let t, b = '';
    if (op === 'out') { t = isIn ? `Si trova in ${locN(u.loc)}` : 'Non risulta in giacenza'; b = isIn ? `<button class="pri big" data-do="out">Conferma uscita</button>` : `<button class="big" data-do="in">Registra un’entrata in ${esc(locN(loc))}</button>`; }
    else if (isIn) { t = `Già in giacenza in ${locN(u.loc)}`; b = here ? '' : `<button class="pri big" data-do="mv">Sposta in ${esc(locN(loc))}</button>`; }
    else { t = u ? 'Era uscito: rientra' : op === 'find' ? 'Non registrato' : op === 'mv' ? 'Non ancora registrato' : 'Nuovo seriale'; b = `<button class="pri big" data-do="in">Entrata in ${esc(locN(loc))}</button>`; }
    return head(esc(mname(m)), `<p class="code">Modello ${esc(m)}</p>`) + `<div><p class="mut small">Numero di serie</p><p class="num" style="font-size:24px;overflow-wrap:anywhere">${esc(s)}</p></div><p>${esc(t)}</p>${x && !isIn ? `<p class="chip${x.fix ? ' w' : ''}">Bolla ${esc(bt(x.b))}: ${x.fix ? `era letto ${esc(x.s)}, lo correggo con questo` : x.s ? 'previsto' : 'modello previsto, seriale non indicato'}</p>` : ''}${b}<div class="row">${op === 'out' && isIn ? '' : '<button class="grow" id="chl">Cambia posizione</button>'}${codes?.length ? '<button class="grow" id="chc">Correggi i codici</button>' : ''}</div>`;
  },
  loc: ({ cur }) => { const p = split(cur), e = el(p.el); return head('Scegli la posizione') + `<div class="row"><button data-h="x" class="${cur === NO ? 'on' : ''}">Da posizionare</button>${holders().map((h) => `<button data-h="${esc(h.id)}" class="${h.id === p.el ? 'on' : ''}">${esc((shelf(h) ? 'Scaffale ' : '') + h.name)}</button>`).join('')}</div>${holders().length ? '' : '<p class="mut">Prima disegna scaffali e aree nella sezione Mappa.</p>'}${shelf(e) ? front(e, cur) : ''}`; },
  model: ({ code }) => {
    const m = model(code); if (!m) return head('Modello non trovato'); const a = live('units').filter((u) => u.m === code).sort((x, y) => cmp(x.s, y.s)), i = a.filter((u) => u.st === 'in'), o = a.filter((u) => u.st === 'out');
    const li = (l) => `<div class="list">${l.map((u) => `<button class="it" data-u="${esc(u.id)}"><b>${esc(u.s)}</b><span class="chip${u.st === 'in' && lost(u) ? ' w' : ''}">${u.st === 'in' ? esc(locN(u.loc)) : 'Uscito'}</span></button>`).join('')}</div>`;
    return head(esc(m.name), `<p class="code">Modello ${esc(code)}</p>`) + `<div class="row sp"><span class="num" style="font-size:38px">${i.length} <small style="font-size:16px;font-weight:500">in giacenza</small></span></div>${m.min && i.length < m.min ? `<p class="chip w">Sotto la scorta minima di ${m.min}</p>` : ''}<div class="row"><button class="grow" id="showm"${i.length ? '' : ' disabled'}>Sulla mappa</button><button class="grow" id="modm">Modifica</button></div>${i.length ? li(i) : '<p class="mut">Nessun pezzo in giacenza.</p>'}${o.length ? `<details><summary style="min-height:44px;padding:10px 0;cursor:pointer">Usciti: ${o.length}</summary>${li(o)}</details>` : ''}`;
  },
  'model-edit': ({ code }) => { const m = model(code); return head('Modifica modello', `<p class="code">${esc(code)}</p>`) + `<form id="mf" class="stack"><label class="f">Nome del materiale<input id="m-name" required maxlength="100" value="${esc(m.name)}"></label><label class="f">Scorta minima (facoltativa)<input id="m-min" type="number" inputmode="numeric" min="0" value="${m.min || ''}"></label><button class="pri big">Salva</button></form><button id="m-rule">Dimentica come leggere l’etichetta</button><button id="m-del" class="bad">Elimina modello</button>`; },
  unit: ({ id }) => {
    const u = get('units', id); if (!u) return head('Pezzo non trovato'); const i = u.st === 'in';
    return head(esc(u.s), `<p class="code">${esc(mname(u.m))}, modello ${esc(u.m)}</p>`) + `<p class="num" style="font-size:28px">${i ? esc(locN(u.loc)) : 'Uscito'}</p><div class="row">${i ? '<button class="pri grow" data-a="mv">Sposta</button><button class="grow" data-a="out">Uscita</button>' : '<button class="pri grow" data-a="in">Fai rientrare</button>'}<button class="grow" data-a="model">Tutto il modello</button></div><div><h3>Storia</h3><div class="list">${[...u.h].reverse().map((e) => `<div><b>${OPN[e.o]}</b> ${esc([e.an, e.bn].filter(Boolean).join(' → '))}<br><span class="code">${dt(e.t)}${e.by ? ', ' + esc(e.by) : ''}</span></div>`).join('')}</div></div><button class="bad" data-a="del">Elimina: registrato per errore</button>`;
  },
  'bolla-edit': ({ d }) => {
    const n = d.rows.reduce((a, r) => a + want(r), 0), c = d.rows.reduce((a, r) => a + r.ser.filter((x) => x.chk).length + (r.mchk ? 1 : 0), 0);
    return head('Controlla la bolla', `<p class="small">${d.rows.length} materiali, ${n} pezzi${d.total ? (d.total === n ? ', come il totale scritto' : `. <b class="bad">Il totale scritto è ${d.total}</b>`) : ''}.${c ? ` <b class="bad">${c} da controllare</b>` : ''}</p>`) + `<div class="two"><label class="f">Numero bolla<input data-k="num" autocomplete="off" maxlength="40" value="${esc(d.num)}"></label><label class="f">Fornitore o note<input data-k="note" autocomplete="off" maxlength="60" value="${esc(d.note)}"></label></div>`
      + d.rows.map((r, i) => `<div class="cd" data-i="${i}">${r.mimg && r.mchk ? `<img class="crop" src="${r.mimg}" alt="Ritaglio della foto">` : ''}<label class="f">Codice modello${r.mchk ? ' <span class="bad">da controllare</span>' : ''}<input data-k="m" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="200" value="${esc(r.m)}"></label><div class="two" style="grid-template-columns:minmax(0,1fr) 84px"><label class="f">Materiale<input data-k="name" autocomplete="off" maxlength="100" value="${esc(r.name)}"></label><label class="f">Quantità<input data-k="q" inputmode="numeric" autocomplete="off" value="${r.q || ''}"></label></div>${r.q && r.q !== r.ser.length ? `<p class="bad small"><b>${r.ser.length < r.q ? `${r.ser.length} seriali su ${r.q}: quelli che mancano li leggi dalle etichette` : `${r.ser.length} seriali ma quantità ${r.q}`}</b></p>` : ''}${r.ser.map((x, j) => `<div data-j="${j}">${x.chk && x.img ? `<img class="crop" src="${x.img}" alt="Ritaglio della foto"><p class="bad small"><b>Confronta con la foto, poi tocca Va bene</b></p>` : ''}<div class="row nowrap"><input data-k="s" aria-label="Numero di serie" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="200" value="${esc(x.s)}">${x.chk ? '<button class="pri" data-e="ok" style="flex:none">Va bene</button>' : ''}<button data-e="rs" aria-label="Togli seriale" style="flex:none">×</button></div></div>`).join('')}<div class="row"><button class="grow" data-e="as">+ Seriale</button><button class="grow bad" data-e="rr">Togli materiale</button></div></div>`).join('')
      + '<button data-e="ar">+ Materiale</button><button class="pri big" data-e="save">Salva la bolla</button>';
  },
  bolla: ({ id }) => {
    const b = get('bolle', id); if (!b) return head('Bolla non trovata'); const [n, t] = prog(b), pend = b.rows.flatMap((r) => r.ser.filter((x) => !got(b, r, x.s)));
    return head(esc(bt(b)), b.note ? `<p class="code">${esc(b.note)}</p>` : '') + `<p class="num" style="font-size:34px">${n} <small style="font-size:16px;font-weight:500">di ${t} pezzi arrivati</small></p>${b.closed ? '' : `<button class="pri big" id="b-scan">Scansiona le scatole</button>${pend.length ? `<button id="b-all">Carica i ${pend.length} rimasti senza scansione</button>` : ''}`}`
      + b.rows.map((r) => { const x = live('units').filter((u) => u.b === id && u.m === r.m && !r.ser.some((q) => q.s === u.s)); return `<div><b>${esc(r.name || r.m)}</b><br><span class="code">${esc(r.m)}, ${gotN(b, r)} di ${want(r)}</span><div class="list">${[...r.ser, ...x].map((q) => { const u = unit(r.m, q.s), ok = u?.b === id; return `<button class="it" ${ok ? `data-u="${esc(u.id)}"` : 'disabled style="opacity:1"'}><b>${esc(q.s)}</b><span class="chip${ok ? '' : ' w'}">${ok ? (u.st === 'in' ? esc(locN(u.loc)) : 'Uscito') : u?.st === 'in' ? 'Già in giacenza' : q.chk ? 'In arrivo, da controllare' : 'In arrivo'}</span></button>`; }).join('')}</div></div>`; }).join('')
      + `<div class="row"><button class="grow" id="b-edit">Modifica</button><button class="grow" id="b-close">${b.closed ? 'Riapri' : 'Chiudi bolla'}</button></div><button class="bad" id="b-del">Elimina bolla</button>`;
  },
  ask: ({ t, p, y }) => head(esc(t)) + `<p>${esc(p)}</p><button class="pri big" id="yes">${esc(y)}</button>`,
  settings: () => head('Impostazioni') + `<form id="sf" class="stack"><label class="f">Il tuo nome nello storico (facoltativo)<input id="s-who" maxlength="30" autocomplete="off" value="${esc(S.set.who)}"></label><h3>Dati condivisi</h3><p class="small" id="s-st">${esc(stText())}</p><label class="f">Repository privato dei dati<input id="s-repo" placeholder="nome/kosmos-dati" autocapitalize="off" autocomplete="off" spellcheck="false" value="${esc(S.set.repo)}"></label><label class="f">Token di accesso<input id="s-token" type="password" autocomplete="off" placeholder="github_pat_…" value="${esc(S.set.token)}"></label><button class="pri big">Salva e collega</button></form>${S.set.repo ? '<button id="s-share">Collega un altro dispositivo</button>' : '<p class="mut small">Se KOSMOS è già collegato su un altro telefono, inquadra il suo QR dalla sezione Scansiona.</p>'}<h3>Copia di sicurezza</h3><div class="row"><button class="grow" id="s-exp">Scarica copia</button><label class="btn grow">Ripristina<input type="file" id="s-imp" accept=".json,application/json"></label></div>`,
  share: () => head('Collega un dispositivo') + '<p>Sull’altro telefono apri KOSMOS, vai su Scansiona e inquadra questo codice.</p><div id="qr"></div><p class="small">Chi lo inquadra può leggere e modificare tutti i dati del magazzino: mostralo solo a chi ci lavora.</p>',
  join: (d) => head('Collegare questo dispositivo?') + `<p>Userà i dati condivisi in <b>${esc(d.r)}</b>.${live('units').length ? ' I pezzi già registrati qui verranno aggiunti agli altri.' : ''}</p><button class="pri big" id="j-ok">Collega</button>`
};
const B = {
  codes: ({ codes }) => {
    const m = $('c-model'), s = $('c-serial');
    const up = () => { $('c-newl').hidden = !m.value.trim() || !!model(m.value.trim()); $('sheet').querySelectorAll('[data-r]').forEach((b) => { const on = codes[b.dataset.i].t === (b.dataset.r === 'model' ? m : s).value.trim(); b.className = on ? 'on' : ''; b.setAttribute('aria-pressed', on); }); };
    $('sheet').querySelectorAll('[data-r]').forEach((b) => { b.onclick = () => { const t = codes[b.dataset.i].t, a = b.dataset.r === 'model' ? m : s, o = a === m ? s : m; a.value = a.value === t ? '' : t; if (o.value === t) o.value = ''; up(); }; });
    m.oninput = s.oninput = up; up();
    $('cf').onsubmit = (e) => {
      e.preventDefault(); const mc = m.value.trim(), sc = s.value.trim(), nm = $('c-name').value.trim();
      if (op === 'find' && (!mc || !sc)) { const u = live('units').filter((x) => x.s === sc); if (sc && u.length) return open('unit', { id: u[0].id }); if (!sc && model(mc)) return open('model', { code: mc }); return toast('Non trovato.'); }
      if (!mc || !sc) return toast('Servono il codice modello e il numero di serie.'); if (mc === sc) return toast('Modello e seriale non possono essere uguali.');
      if (op === 'find' && !unit(mc, sc)) return toast('Questo pezzo non è registrato.');
      if (!model(mc)) { if (!nm) { $('c-name').focus(); return toast('Dai un nome al materiale.'); } put('models', { id: 'm:' + mc, code: mc, name: nm, min: 0 }); }
      const r = L.learn(get('rules', 'r:' + mc), mc, sc, codes); if (r) put('rules', r);
      op === 'find' ? open('unit', { id: uid(mc, sc) }) : open('confirm', { m: mc, s: sc, codes });
    };
  },
  confirm: (a) => {
    $('sheet').querySelectorAll('[data-do]').forEach((b) => { b.onclick = () => { done = { s: a.s, t: Date.now() }; const r = a.codes?.length && L.learn(get('rules', 'r:' + a.m), a.m, a.s, a.codes); if (r && L.canon({ ...r, at: 0 }) !== L.canon({ ...get('rules', r.id), at: 0 })) put('rules', r); const x = b.dataset.do === 'in' && expect(a.m, a.s); close(); x ? receive(x, a.m, a.s, loc) : act(b.dataset.do, a.m, a.s, loc); if (x) { const n = get('bolle', x.b.id), [g, w] = prog(n); if (g >= w) toast(`Bolla ${bt(n)} completa: ${w} pezzi.`); else done.m = `${g} di ${w} dalla bolla`; } }; });
    if ($('chl')) $('chl').onclick = () => open('loc', { cur: loc, then: (l) => { loc = l; open('confirm', a); } });
    if ($('chc')) $('chc').onclick = () => open('codes', { codes: a.codes, model: a.m, serial: a.s });
  },
  loc: (a) => {
    $('sheet').querySelectorAll('[data-h]').forEach((b) => { b.onclick = () => { const h = b.dataset.h; if (h === NO) return a.then(NO); const e = el(h); if (!shelf(e)) return a.then(h + '.1.1'); open('loc', { ...a, cur: h + '.0.0' }); }; });
    $('sheet').querySelectorAll('[data-l]').forEach((b) => { b.onclick = () => a.then(b.dataset.l); });
  },
  model: ({ code }) => { bindU(); if (!$('modm')) return; $('modm').onclick = () => open('model-edit', { code }); $('showm').onclick = () => showMap((u) => u.m === code, mname(code)); },
  'model-edit': ({ code }) => {
    $('mf').onsubmit = (e) => { e.preventDefault(); const name = $('m-name').value.trim(), min = Math.round(+$('m-min').value || 0); if (!name || min < 0) return toast('Controlla nome e scorta.'); put('models', { ...model(code), name, min }); open('model', { code }); };
    $('m-rule').onclick = () => { del('rules', 'r:' + code); toast('Fatto: alla prossima scansione ti chiederò quali sono i codici.'); };
    $('m-del').onclick = () => live('units').some((u) => u.m === code) ? toast('Ci sono pezzi registrati con questo modello: eliminali prima.') : open('ask', { t: 'Eliminare il modello?', p: `${mname(code)} sparirà dall’elenco.`, y: 'Elimina', go: () => { del('rules', 'r:' + code); del('models', 'm:' + code); close(); } });
  },
  unit: ({ id }) => {
    const u = get('units', id); if (!u) return; const pick = (o) => open('loc', { cur: u.loc, then: (l) => { if (o === 'mv' && l === u.loc) return open('unit', { id }); act(o, u.m, u.s, l); open('unit', { id }); } });
    $('sheet').querySelectorAll('[data-a]').forEach((b) => { b.onclick = () => ({ mv: () => pick('mv'), in: () => pick('in'), out: () => { act('out', u.m, u.s); open('unit', { id }); }, model: () => open('model', { code: u.m }), del: () => open('ask', { t: 'Eliminare questo pezzo?', p: `${u.s} sparirà da giacenze e storico su tutti i dispositivi. Se è uscito dal magazzino usa invece Uscita.`, y: 'Elimina', go: () => { del('units', id); close(); } }) })[b.dataset.a](); });
  },
  'bolla-edit': ({ d }) => {
    const again = () => { const y = $('dlg').scrollTop; open('bolla-edit', { d }); $('dlg').scrollTop = y; }, at = (e) => { const r = d.rows[e.closest('[data-i]')?.dataset.i]; return [r, r?.ser[e.closest('[data-j]')?.dataset.j]]; };
    $('sheet').oninput = (e) => { if (sheet?.k !== 'bolla-edit') return; const k = e.target.dataset.k, v = e.target.value, [r, x] = at(e.target); if (!k) return; if (k === 's') { x.s = v.trim(); x.chk = false; } else if (k === 'q') r.q = Math.max(0, parseInt(v, 10) || 0); else if (k === 'm') { r.m = v.trim(); r.mchk = false; } else (r || d)[k] = v; };
    $('sheet').querySelectorAll('[data-e]').forEach((b) => { b.onclick = () => {
      const [r, x] = at(b), k = b.dataset.e; if (k === 'ok') x.chk = false; if (k === 'rs') r.ser.splice(r.ser.indexOf(x), 1); if (k === 'as') r.ser.push({ s: '' }); if (k === 'rr') d.rows.splice(d.rows.indexOf(r), 1); if (k === 'ar') d.rows.push({ m: '', name: '', q: 0, ser: [] });
      if (k !== 'save') return again();
      const rows = d.rows.map((q) => ({ m: q.m.trim(), name: q.name.trim(), q: q.q, ser: q.ser.filter((y) => y.s).map((y) => ({ s: y.s, ...(y.chk ? { chk: true } : {}) })) })).filter((q) => q.m || q.ser.length), sn = rows.flatMap((q) => q.ser.map((y) => q.m + '|' + y.s)), dup = sn.find((y, i) => sn.indexOf(y) !== i), num = d.num.trim(), id = d.id || 'b:' + (num || rid());
      if (!rows.length) return toast('Aggiungi almeno un materiale.'); if (rows.some((q) => !q.m)) return toast('Manca il codice modello in un materiale.'); if (new Set(rows.map((q) => q.m)).size < rows.length) return toast('Lo stesso codice modello compare due volte: uniscilo in un materiale solo.'); if (dup) return toast(`Il seriale ${dup.split('|').pop()} è scritto due volte.`);
      if (!d.id && get('bolle', id)) return toast('Questa bolla è già registrata. Se è un’altra, cambia il numero.');
      for (const q of rows) if (!model(q.m)) put('models', { id: 'm:' + q.m, code: q.m, name: q.name || q.m, min: 0 });
      const old = d.id && get('bolle', d.id); put('bolle', { ...(old || { t: Date.now() }), id, num, note: d.note.trim(), rows, del: undefined }); if (d === draft) draft = null; open('bolla', { id });
    }; });
  },
  bolla: ({ id }) => {
    bindU(); const b = get('bolle', id); if (!b) return;
    if ($('b-scan')) $('b-scan').onclick = () => { op = 'in'; close(); location.hash = 'scansiona'; };
    if ($('b-all')) $('b-all').onclick = () => {
      const l = b.rows.flatMap((r) => r.ser.filter((x) => !got(b, r, x.s) && unit(r.m, x.s)?.st !== 'in').map((x) => [r, x])), c = l.filter(([, x]) => x.chk).length; if (!l.length) return toast('I seriali rimasti sono già in giacenza.');
      open('loc', { cur: loc, then: (to) => open('ask', { t: `Caricare ${l.length} pezzi in ${locN(to)}?`, p: (c ? `${c} seriali sono ancora da controllare sulla foto. ` : '') + 'Entrano con i seriali letti dalla bolla, senza confronto con le etichette.', y: 'Carica', go: () => { for (const [r, x] of l) act('in', r.m, x.s, to, id, true); beep(); open('bolla', { id }); toast(`${l.length} pezzi caricati.`); } }) });
    };
    $('b-edit').onclick = () => open('bolla-edit', { d: { ...structuredClone(b), total: 0 } }); $('b-close').onclick = () => { put('bolle', { ...b, closed: !b.closed }); open('bolla', { id }); };
    $('b-del').onclick = () => open('ask', { t: 'Eliminare la bolla?', p: 'I pezzi già caricati restano in giacenza.', y: 'Elimina', go: () => { del('bolle', id); close(); } });
  },
  ask: ({ go }) => { $('yes').onclick = go; },
  settings: () => {
    $('sf').onsubmit = async (e) => {
      e.preventDefault(); const repo = $('s-repo').value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/*$/, ''), token = $('s-token').value.trim(), b = $('sf').querySelector('.pri'); S.set.who = $('s-who').value.trim(); save();
      if (!repo && !token) { S.set.repo = S.set.token = ''; save(); setSt(''); return close(); }
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !token) return toast('Scrivi il repository come nome/kosmos-dati e incolla il token.');
      b.disabled = true; try { await connect(repo, token); toast('Collegato.'); open('settings'); } catch (x) { toast(ghMsg(x)); } b.disabled = false;
    };
    if ($('s-share')) $('s-share').onclick = () => open('share');
    $('s-exp').onclick = () => send('kosmos-copia.json', JSON.stringify({ kosmos: 1, ...Object.fromEntries(EVERY.map((c) => [c, S[c]])) }), 'application/json');
    $('s-imp').onchange = async (e) => { try { const d = JSON.parse(await e.target.files[0].text()); if (d.kosmos !== 1) throw 0; d.bolle ||= {}; for (const c of EVERY) if (!valid(d[c])) throw 0; for (const c of EVERY) L.merge(S[c], d[c]); allDirty(); save(); schedule(); close(); toast('Copia ripristinata: i dati più recenti sono rimasti.'); } catch { toast('Questo file non è una copia di KOSMOS.'); } };
  },
  share: () => { const s = document.createElement('script'); const go = () => { const q = qrcode(0, 'L'); q.addData(shareLink()); q.make(); $('qr').innerHTML = q.createSvgTag({ scalable: true, margin: 0 }); }; if (self.qrcode) return go(); s.src = 'vendor/qrcode.js'; s.onload = go; document.head.append(s); },
  join: (d) => { $('j-ok').onclick = async () => { $('j-ok').disabled = true; try { await connect(d.r, d.t, d.b); close(); toast('Dispositivo collegato.'); } catch (x) { toast(ghMsg(x)); $('j-ok').disabled = false; } }; }
};
const bindU = () => $('sheet').querySelectorAll('[data-u]').forEach((b) => { b.onclick = () => open('unit', { id: b.dataset.u }); });

// ---------------------------------------------------------------- giacenze e storico
let filt = 'all';
const dt = (t) => new Date(t).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
function rList() {
  const q = $('q').value.trim().toLowerCase(), by = {}; for (const u of inS()) (by[u.m] ||= []).push(u);
  const inc = {}; for (const b of openB()) for (const x of b.rows) inc[x.m] = (inc[x.m] || 0) + Math.max(0, want(x) - gotN(b, x));
  const low = (m) => m.min > 0 && (by[m.code]?.length || 0) < m.min, hit = (u) => (u.s + ' ' + locN(u.loc)).toLowerCase().includes(q);
  const r = live('models').filter((m) => (filt === 'all' || (filt === 'low' ? low(m) : by[m.code]?.some(lost))) && (!q || (m.name + ' ' + m.code).toLowerCase().includes(q) || by[m.code]?.some(hit))).sort((a, b) => cmp(a.name, b.name));
  const us = q.length > 1 ? live('units').filter((u) => u.s.toLowerCase().includes(q)).slice(0, 20) : [];
  $('list').innerHTML = us.map((u) => `<button class="it" data-u="${esc(u.id)}"><span><b>${esc(u.s)}</b><br><span class="code">${esc(mname(u.m))}</span></span><span class="chip">${u.st === 'in' ? esc(locN(u.loc)) : 'Uscito'}</span></button>`).join('') + r.map((m) => {
    const l = by[m.code] || [], n = {}; l.forEach((u) => { n[u.loc] = (n[u.loc] || 0) + 1; });
    return `<button class="it" data-m="${esc(m.code)}"><span><b>${esc(m.name)}</b><br><span class="code">${esc(m.code)}</span></span><span class="num">${l.length}</span><span class="chips">${low(m) ? `<span class="chip w">Scorta minima ${m.min}</span>` : ''}${inc[m.code] ? `<span class="chip">In arrivo: ${inc[m.code]}</span>` : ''}${Object.keys(n).sort((a, b) => cmp(locN(a), locN(b))).slice(0, 8).map((k) => `<span class="chip${k === NO ? ' w' : ''}">${esc(locN(k))}: ${n[k]}</span>`).join('')}${Object.keys(n).length > 8 ? `<span class="chip">altre ${Object.keys(n).length - 8}</span>` : ''}</span></button>`;
  }).join('') || `<p class="mut">${live('models').length ? 'Nessun materiale corrisponde.' : 'Ancora nessun materiale. Inquadra l’etichetta di una scatola dalla sezione Scansiona.'}</p>`;
  $('filt').querySelectorAll('button').forEach((b) => { b.className = b.dataset.f === filt ? 'on' : ''; b.setAttribute('aria-pressed', b.dataset.f === filt); });
}
$('q').oninput = rList; $('filt').onclick = (e) => { const b = e.target.closest('[data-f]'); if (b) { filt = b.dataset.f; rList(); } };
document.querySelector('main').addEventListener('click', (e) => { const m = e.target.closest('[data-m]'), u = e.target.closest('[data-u]'); const b = e.target.closest('[data-b]'); if (b) open('bolla', { id: b.dataset.b }); else if (m) open('model', { code: m.dataset.m }); else if (u) open('unit', { id: u.dataset.u }); });
const moves = () => live('units').flatMap((u) => u.h.map((e) => ({ ...e, u }))).sort((a, b) => b.t - a.t);
function rLog() { $('log').innerHTML = moves().slice(0, 200).map((e) => `<button class="it" data-u="${esc(e.u.id)}"><span><b>${esc(e.u.s)}</b><br><span class="code">${esc(mname(e.u.m))}<br>${dt(e.t)}${e.by ? ', ' + esc(e.by) : ''}</span></span><span style="text-align:right"><b>${OPN[e.o]}</b><br><span class="code">${esc([e.an, e.bn].filter(Boolean).join(' → '))}</span></span></button>`).join('') || '<p class="mut">Qui compaiono entrate, uscite e spostamenti.</p>'; }
const cq = (v) => { let s = typeof v === 'number' ? String(v) : String(v ?? ''); if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
async function send(name, data, type) {
  const f = new File([data], name, { type });
  if (/iP(hone|ad)|Mac/.test(navigator.userAgent) && navigator.maxTouchPoints && navigator.canShare?.({ files: [f] })) return navigator.share({ files: [f] }).catch(() => {});
  const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
const csv = (n, r) => send(n, '\ufeff' + r.map((x) => x.map(cq).join(';')).join('\r\n'), 'text/csv');
$('csv').onclick = () => csv('kosmos-giacenze.csv', [['Modello', 'Materiale', 'Numero di serie', 'Posizione'], ...inS().sort((a, b) => cmp(a.m, b.m) || cmp(a.s, b.s)).map((u) => [u.m, mname(u.m), u.s, locN(u.loc)])]);
$('csvm').onclick = () => csv('kosmos-movimenti.csv', [['Data', 'Movimento', 'Modello', 'Materiale', 'Numero di serie', 'Da', 'A', 'Chi'], ...moves().map((e) => [dt(e.t), OPN[e.o], e.u.m, mname(e.u.m), e.u.s, e.an, e.bn, e.by])]);

// ---------------------------------------------------------------- mappa
let edit = false, sel = null, cell = null, hl = null, zoom = 1; const undoS = [];
function showMap(f, t) { hl = { f, t }; sel = cell = null; edit = false; close(); location.hash = 'mappa'; render(); }
function elSvg(e) {
  const v = e.h > e.w, Lg = Math.max(e.w, e.h), Tk = Math.min(e.w, e.h), here = inS((u) => split(u.loc).el === e.id), hit = !hl || here.some(hl.f), dim = hl && !hit && holds(e) ? .3 : 1; let s = '';
  const tx = `font-size="${Math.min(.85, Tk * .8)}" text-anchor="middle" dominant-baseline="central"`, rot = v ? ` transform="rotate(-90 ${e.w / 2} ${e.h / 2})"` : '', mid = `x="${e.w / 2}" y="${e.h / 2}"`;
  if (e.kind === 'wall') s = `<rect width="${e.w}" height="${e.h}" fill="var(--mut)"/>`;
  else if (e.kind === 'door') s = `<rect width="${e.w}" height="${e.h}" fill="var(--bg)" stroke="var(--mut)" stroke-width=".08" stroke-dasharray=".3 .2"/><text ${tx} ${mid}${rot} fill="var(--mut)">${esc(e.name)}</text>`;
  else if (e.kind === 'area') s = `<rect width="${e.w}" height="${e.h}" fill="${here.length ? '#e3b27a' : 'var(--bg)'}" stroke="#f0b400" stroke-width=".16"/><text ${tx} ${mid}${rot} fill="${here.length ? '#2a1600' : 'var(--ink)'}">${esc(e.name)}</text>`;
  else {
    const k = Lg / e.bays; s = `<rect width="${e.w}" height="${e.h}" fill="#1746a2"/>`;
    for (let b = 1; b <= e.bays; b++) { const n = new Set(here.filter((u) => split(u.loc).b === b).map((u) => split(u.loc).l)).size / e.levels, o = (b - 1) * k, t = (Tk - .24) * n; s += v ? `<rect x=".12" y="${o + .08}" width="${t}" height="${k - .16}" fill="#e3b27a"/>` : `<rect x="${o + .08}" y="${Tk - .12 - t}" width="${k - .16}" height="${t}" fill="#e3b27a"/>`; if (b > 1) s += `<path d="${v ? `M0 ${o}h${Tk}` : `M${o} 0v${Tk}`}" stroke="#fff" stroke-opacity=".55" stroke-width=".06"/>`; }
    const lw = Math.min(Lg, e.name.length * .5 + .5); s += `<path d="${v ? `M0 0v${Lg}M${Tk} 0v${Lg}` : `M0 0h${Lg}M0 ${Tk}h${Lg}`}" stroke="#f36b1c" stroke-width=".14"/><g${rot}><rect x="${e.w / 2 - lw / 2}" y="${e.h / 2 - Math.min(.48, Tk * .42)}" width="${lw}" height="${Math.min(.96, Tk * .84)}" rx=".15" fill="#0b2352"/><text ${tx} ${mid} fill="#fff">${esc(e.name)}</text></g>`;
  }
  return `<g data-el="${esc(e.id)}" transform="translate(${e.x} ${e.y})" opacity="${dim}"${holds(e) || edit ? ` tabindex="0" role="button" aria-label="${esc(shelf(e) ? 'Scaffale ' + e.name : e.name || 'Muro')}"` : ''}>${s}${e.id === sel || (hl && hit && holds(e)) ? `<rect x="-.12" y="-.12" width="${e.w + .24}" height="${e.h + .24}" fill="none" stroke="var(--link)" stroke-width=".2"/>` : ''}</g>`;
}
function rMap() {
  const m = $('map'), c = cfg(), l = live('map'), none = !l.length && !edit, f = document.activeElement?.closest?.('#map [data-el]')?.dataset.el;
  $('nomap').hidden = !none; $('mapwrap').hidden = none; $('edit').hidden = none; $('zo').hidden = $('zi').hidden = none; $('tools').hidden = !edit; $('edit').textContent = edit ? 'Fine modifica' : 'Modifica pianta'; $('edit').className = edit ? 'on' : ''; $('undo').disabled = !undoS.length;
  m.setAttribute('viewBox', `-.3 -.3 ${c.w + .9} ${c.h + .9}`); m.style.width = 100 * zoom + '%'; m.classList.toggle('ed', edit);
  let g = `<rect width="${c.w}" height="${c.h}" fill="var(--bg)" stroke="var(--mut)" stroke-width=".2"/>`;
  if (edit) { let p = ''; for (let x = 1; x < c.w; x++) p += `M${x} 0v${c.h}`; for (let y = 1; y < c.h; y++) p += `M0 ${y}h${c.w}`; g += `<path d="${p}" stroke="var(--line)" stroke-width=".04"/>`; }
  const z = { area: 0, wall: 1, door: 2, shelf: 3 }; g += l.sort((a, b) => z[a.kind] - z[b.kind]).map(elSvg).join(''); const e = el(sel);
  if (edit && e) g += `<g data-h="1"><circle cx="${e.x + e.w}" cy="${e.y + e.h}" r="1.1" fill="transparent"/><circle cx="${e.x + e.w}" cy="${e.y + e.h}" r=".55" fill="#f36b1c" stroke="#fff" stroke-width=".12"/></g>`;
  $('mg').innerHTML = g; if (f) m.querySelector(`[data-el="${CSS.escape(f)}"]`)?.focus();
  $('hlbar').hidden = !hl; if (hl) { $('hlbar').innerHTML = `<div class="row sp nowrap"><span><b>${esc(hl.t)}</b>: ${inS(hl.f).length} in giacenza</span><button id="hlx">Togli</button></div>`; $('hlx').onclick = () => { hl = null; rMap(); }; }
  if (!($('side').contains(document.activeElement) && document.activeElement.tagName === 'INPUT')) rSide();
}
const numF = (id, t, v, a, b) => `<label class="f">${t}<input id="${id}" type="number" inputmode="numeric" min="${a}" max="${b}" value="${v}"></label>`;
function rSide() {
  const s = $('side'), e = el(sel), c = cfg();
  if (edit) { s.innerHTML = e ? `<h3>${{ shelf: 'Scaffale', area: 'Area a terra', wall: 'Muro', door: 'Porta' }[e.kind]}</h3>${e.kind === 'wall' ? '' : `<label class="f">Nome<input id="p-name" maxlength="20" autocomplete="off" value="${esc(e.name)}"></label>`}${shelf(e) ? `<div class="two">${numF('p-bays', 'Campate', e.bays, 1, 40)}${numF('p-levels', 'Ripiani', e.levels, 1, 15)}</div>` : ''}<div class="two">${numF('p-w', 'Larghezza', e.w, 1, c.w)}${numF('p-h', 'Profondità', e.h, 1, c.h)}</div><div class="row"><button class="grow" data-a="rot">Ruota</button><button class="grow" data-a="dup">Duplica</button><button class="grow bad" data-a="del">Elimina</button></div><p class="mut small">Trascina per spostare, usa il punto arancione per ridimensionare.</p>` : `<h3>Dimensioni della pianta</h3><div class="two">${numF('c-w', 'Larghezza', c.w, 6, 80)}${numF('c-h', 'Lunghezza', c.h, 6, 80)}</div><p class="mut small">Un quadretto può valere un metro. Tocca un elemento per modificarlo.</p>`; return; }
  if (!holds(e)) { s.innerHTML = live('map').length ? '<p class="mut">Tocca uno scaffale o un’area per vedere cosa contiene.</p>' : ''; return; }
  const l = shelf(e) ? cell : e.id + '.1.1', has = (k) => !hl || inS((u) => u.loc === k).some(hl.f); let h = `<h3>${esc((shelf(e) ? 'Scaffale ' : '') + e.name)}</h3>${shelf(e) ? front(e, cell, has) : ''}`;
  if (l) { const p = inS((u) => u.loc === l).sort((a, b) => cmp(mname(a.m), mname(b.m)) || cmp(a.s, b.s)); h += `<div class="row sp"><b>${esc(locN(l))}: ${p.length} pz</b><button id="scanhere" class="pri">Carica qui</button></div><div class="list">${p.map((u) => `<button class="it" data-u="${esc(u.id)}"><span><b>${esc(mname(u.m))}</b><br><span class="code">${esc(u.s)}</span></span></button>`).join('') || '<p class="mut">Posizione vuota.</p>'}</div>`; }
  s.innerHTML = h; if ($('scanhere')) $('scanhere').onclick = () => { loc = l; op = 'in'; location.hash = 'scansiona'; };
}
function saveEl(id, n, noU) { const o = el(id); if (n && o && L.canon({ ...o, at: 0 }) === L.canon({ ...n, at: 0 })) return; if (!noU) { undoS.push([id, o]); if (undoS.length > 50) undoS.shift(); } n ? put('map', { ...n, id, del: undefined }) : del('map', id); rMap(); }
const fit = (e) => { const c = cfg(), w = clamp(Math.round(e.w) || 1, 1, c.w), h = clamp(Math.round(e.h) || 1, 1, c.h); return { ...e, w, h, x: clamp(Math.round(e.x), 0, c.w - w), y: clamp(Math.round(e.y), 0, c.h - h) }; };
const nextN = (k) => { const u = new Set(live('map').map((e) => e.name)); if (k === 'door') return 'Porta'; if (k === 'wall') return ''; for (let i = 0; ; i++) { const n = k === 'area' ? 'Area ' + (i + 1) : (i > 25 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + i % 26); if (!u.has(n)) return n; } };
const mk = (kind, o = {}) => fit({ kind, name: nextN(kind), x: 1, y: 1, ...{ shelf: { w: 8, h: 1, bays: 4, levels: 4 }, area: { w: 5, h: 3 }, wall: { w: 6, h: 1 }, door: { w: 3, h: 1 } }[kind], ...o });
const free = (e) => { const c = cfg(); for (let y = 1; y <= c.h - e.h; y++) for (let x = 1; x <= c.w - e.w; x++) if (!live('map').some((o) => x < o.x + o.w + 1 && o.x < x + e.w + 1 && y < o.y + o.h + 1 && o.y < y + e.h + 1)) return { ...e, x, y }; return e; };
const busy = (id) => inS((u) => split(u.loc).el === id).length;
$('tools').onclick = (e) => { const k = e.target.closest('[data-add]')?.dataset.add; if (k) { sel = rid(); saveEl(sel, free(mk(k))); } };
$('undo').onclick = () => { const u = undoS.pop(); if (!u) return; if (!u[1] && busy(u[0])) { undoS.push(u); return toast('Contiene materiale: spostalo prima di toglierlo.'); } saveEl(u[0], u[1], true); rMap(); };
$('edit').onclick = () => { edit = !edit; hl = sel = cell = null; rMap(); }; $('blank').onclick = () => { edit = true; rMap(); };
$('tpl').onclick = () => { edit = true; for (const [k, o] of [['shelf', { x: 2, y: 2, w: 9 }], ['shelf', { x: 2, y: 5, w: 9 }], ['shelf', { x: 2, y: 8, w: 9 }], ['shelf', { x: 14, y: 2, w: 1, h: 9 }], ['area', { name: 'Ricevimento', x: 2, y: 13, w: 7, h: 4 }], ['door', { x: 3, y: 19, w: 5 }]]) saveEl(rid(), mk(k, o)); };
$('zi').onclick = () => { zoom = Math.min(4, zoom * 1.4); rMap(); }; $('zo').onclick = () => { zoom = Math.max(1, zoom / 1.4); rMap(); };
$('side').addEventListener('change', (e) => {
  const t = e.target, v = t.value, o = el(sel), c = cfg();
  if (t.id === 'c-w' || t.id === 'c-h') { const k = t.id[2], m = Math.max(6, ...live('map').map((x) => k === 'w' ? x.x + x.w : x.y + x.h)), n = clamp(Math.round(+v) || m, m, 80); t.value = n; put('cfg', { id: 'map', w: c.w, h: c.h, [k]: n }); return rMap(); }
  if (!o || !t.id.startsWith('p-')) return; const k = t.id.slice(2); let n;
  if (k === 'name') { n = v.trim(); if (!n || (holds(o) && holders().some((x) => x.id !== sel && x.name === n))) { t.value = o.name; return toast(n ? 'Questo nome è già usato.' : 'Serve un nome.'); } }
  else n = clamp(Math.round(+v) || 1, 1, { bays: 40, levels: 15, w: c.w, h: c.h }[k]);
  const x = { ...o, [k]: n }; if ((k === 'bays' || k === 'levels') && inS((u) => { const p = split(u.loc); return p.el === sel && (p.b > x.bays || p.l > x.levels); }).length) { t.value = o[k]; return toast('Ci sono pezzi nelle posizioni che toglieresti: spostali prima.'); }
  t.value = n; saveEl(sel, fit(x));
});
$('side').addEventListener('click', (e) => {
  const l = e.target.closest('[data-l]'); if (l) { cell = l.dataset.l; const x = $('side').querySelector('.scroll').scrollLeft; rSide(); $('side').querySelector('.scroll').scrollLeft = x; return; }
  const a = e.target.closest('[data-a]')?.dataset.a, o = el(sel); if (!a || !o) return;
  if (a === 'rot') saveEl(sel, fit({ ...o, w: o.h, h: o.w }));
  if (a === 'dup') { const n = free({ ...o, name: nextN(o.kind) }); sel = rid(); saveEl(sel, n); }
  if (a === 'del') { if (busy(sel)) return toast('Contiene materiale: spostalo prima di eliminarlo.'); const i = sel; sel = null; saveEl(i, null); }
});
let dr = null; const pt = (e) => { const m = $('map').getScreenCTM().inverse(); return { x: e.clientX * m.a + m.e, y: e.clientY * m.d + m.f }; };
const ghost = (g) => { const r = $('ghost'); r.setAttribute('visibility', g ? 'visible' : 'hidden'); if (g) for (const [k, v] of [['x', g.x], ['y', g.y], ['width', g.w], ['height', g.h]]) r.setAttribute(k, v); };
$('map').addEventListener('pointerdown', (e) => { if (!edit) return; const h = e.target.closest('[data-h]'), id = h ? sel : e.target.closest('[data-el]')?.dataset.el, o = id && el(id); if (!o) return; dr = { id, rs: !!h, p: pt(e), o, n: null }; $('map').setPointerCapture(e.pointerId); });
$('map').addEventListener('pointermove', (e) => { if (!dr) return; const p = pt(e), dx = p.x - dr.p.x, dy = p.y - dr.p.y, o = dr.o, c = cfg(); if (!dr.n && Math.hypot(dx, dy) < .35) return; dr.n = dr.rs ? { ...o, w: clamp(Math.round(o.w + dx), 1, c.w - o.x), h: clamp(Math.round(o.h + dy), 1, c.h - o.y) } : fit({ ...o, x: o.x + dx, y: o.y + dy }); ghost(dr.n); });
const up = (e) => { if (!dr) return; const d = dr; dr = null; ghost(); document.activeElement?.blur?.(); if (d.id !== sel) { sel = d.id; cell = null; } if (d.n && e.type === 'pointerup') saveEl(d.id, d.n); rMap(); };
$('map').addEventListener('pointerup', up); $('map').addEventListener('pointercancel', up);
const pickEl = (id) => { if (id !== sel) { sel = id; cell = null; } rMap(); if (innerWidth < 700) $('side').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
$('map').addEventListener('click', (e) => { if (edit) return; const id = e.target.closest('[data-el]')?.dataset.el; if (holds(el(id))) pickEl(id); });
$('map').addEventListener('keydown', (e) => { const id = e.target.closest('[data-el]')?.dataset.el, o = id && el(id); if (!o) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickEl(id); } const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (d && edit) { e.preventDefault(); sel = id; saveEl(id, fit({ ...o, x: o.x + d[0], y: o.y + d[1] })); } });

// ---------------------------------------------------------------- sincronizzazione con GitHub
const b64 = (s) => { const u = new TextEncoder().encode(s); let o = ''; for (let i = 0; i < u.length; i += 0x8000) o += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(o); };
const unb64 = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), (c) => c.charCodeAt(0)));
const valid = (d) => d && typeof d === 'object' && !Array.isArray(d) && Object.entries(d).every(([k, v]) => v && typeof v === 'object' && v.id === k);
async function gh(method, path, body, c = S.set) {
  const r = await fetch(`https://api.github.com/repos/${c.repo}${path}`, { method, cache: 'no-store', headers: { Authorization: 'Bearer ' + c.token, Accept: 'application/vnd.github+json' }, body: body && JSON.stringify(body) });
  if (!r.ok) { const e = new Error('GitHub ' + r.status); e.status = r.status; throw e; } return r.json();
}
const ghMsg = (e) => ({ 401: 'Token non valido o scaduto: creane uno nuovo.', 403: 'Il token non ha il permesso di scrivere, oppure GitHub ha chiesto una pausa.', 404: 'Repository non trovato, o il token non può vederlo.', 409: 'Il repository dei dati è vuoto: aggiungi un README.' })[e.status] || e.say || (navigator.onLine ? 'GitHub non risponde. Riprovo tra poco.' : 'Sei offline: invio tutto appena torna la rete.');
async function connect(repo, token, branch) {
  const c = { repo, token, branch: branch || 'main' }, r = await gh('GET', '', null, c);
  if (!r.private) throw { say: 'Questo repository è pubblico: chiunque vedrebbe i dati. Usane uno privato.' };
  if (!branch) c.branch = r.default_branch;
  Object.assign(S.set, c); S.sha = {}; allDirty(); await save(); await sync(true);
}
const allDirty = () => { S.dirty = { base: 1, bolle: 1 }; for (const id of Object.keys(S.units)) S.dirty['units-' + L.shard(id)] = 1; };
const fileOf = (n) => n === 'bolle' ? { bolle: S.bolle } : n === 'base' ? Object.fromEntries(COLS.map((c) => [c, S[c]])) : { units: Object.fromEntries(Object.entries(S.units).filter(([id]) => 'units-' + L.shard(id) === n)) };
async function pull(n, sha) {
  const d = JSON.parse(unb64((await gh('GET', '/git/blobs/' + sha)).content)), cols = n === 'base' ? COLS : n === 'bolle' ? ['bolle'] : ['units']; let diff = false;
  for (const c of cols) { if (d[c] && !valid(d[c])) throw { say: `Il file ${n}.json nel repository è danneggiato.` }; if (L.merge(S[c], d[c])) diff = true; }
  S.sha[n] = sha; return [diff, L.canon(d)];
}
let running = false, more = false, timer, st = '', err = '';
function setSt(s, m = '') { st = s; err = m; $('dot').className = s; const n = Object.keys(S.dirty).length; $('stxt').textContent = !S.set.repo ? 'Solo qui' : s === 'err' ? (navigator.onLine ? 'Non inviato' : 'Offline') : ''; if (sheet?.k === 'settings' && $('s-st')) $('s-st').textContent = stText(n); }
const stText = () => !S.set.repo ? 'Ora i dati stanno solo su questo dispositivo.' : st === 'err' ? err : st === 'ok' ? `Collegato a ${S.set.repo}, tutto aggiornato.` : `Collegato a ${S.set.repo}, aggiorno…`;
function schedule(ms = 2500) { if (!S.set.repo) return; clearTimeout(timer); timer = setTimeout(sync, ms); }
async function sync(loud) {
  if (!S.set.repo) return; if (running) { more = true; return; } running = true; setSt('run'); let diff = false;
  try {
    for (let a = 0; ; a++) {
      try {
        const tree = (await gh('GET', `/git/trees/${encodeURIComponent(S.set.branch)}?recursive=1`)).tree, rem = {};
        for (const f of tree) { const m = f.path.match(/^dati\/(base|bolle|units-[0-9a-f])\.json$/); if (m) rem[m[1]] = f.sha; }
        const same = {}; for (const [n, sha] of Object.entries(rem)) if (S.sha[n] !== sha) { const [d, txt] = await pull(n, sha); diff ||= d; same[n] = txt; }
        for (const n of Object.keys(S.dirty)) {
          delete S.dirty[n]; const body = L.canon(fileOf(n)); if (same[n] === body) continue;
          try { S.sha[n] = (await gh('PUT', `/contents/dati/${n}.json`, { message: 'KOSMOS: aggiorna ' + n, content: b64(body), branch: S.set.branch, ...(rem[n] ? { sha: rem[n] } : {}) })).content.sha; }
          catch (e) { S.dirty[n] = 1; throw e; }
        }
        break;
      } catch (e) { if ((e.status === 409 || e.status === 422) && a < 5) { await new Promise((r) => setTimeout(r, 300 + Math.random() * 900 * (a + 1))); continue; } throw e; } // un altro telefono ha scritto nello stesso momento
    }
    setSt('ok');
  } catch (e) { console.error(e); setSt('err', ghMsg(e)); if (loud === true) { running = false; save(); throw e; } }
  running = false; save(); if (diff && !sheet && !dr) render(); if (more) { more = false; schedule(500); }
}
setInterval(() => { if (!document.hidden) sync(); }, 30000);
addEventListener('online', () => schedule(100)); addEventListener('offline', () => S.set.repo && setSt('err', ghMsg({})));
const shareLink = () => `${location.origin}${location.pathname}#join=${b64(JSON.stringify({ r: S.set.repo, t: S.set.token, b: S.set.branch })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
function parseJoin(t) { const m = String(t || '').match(/#join=([\w-]+)/); if (!m) return null; try { const d = JSON.parse(unb64(m[1].replace(/-/g, '+').replace(/_/g, '/'))); return /^[\w.-]+\/[\w.-]+$/.test(d.r) && typeof d.t === 'string' && d.t ? d : null; } catch { return null; } }

// ---------------------------------------------------------------- avvio
const V = ['scansiona', 'bolle', 'giacenze', 'mappa', 'movimenti'];
function render() { ({ scansiona: rScan, bolle: rBolle, giacenze: rList, mappa: rMap, movimenti: rLog })[tab](); }
function route() {
  const j = parseJoin(location.hash); if (j) { history.replaceState(null, '', location.pathname); open('join', j); }
  const h = location.hash.slice(1), was = tab; tab = V.includes(h) ? h : 'scansiona'; V.forEach((v) => { $(v).hidden = v !== tab; });
  document.querySelectorAll('nav a').forEach((a) => a.hash === '#' + tab ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  if (tab !== 'scansiona') camStop(); else if (was !== tab) rScan.tried = false; if (tab === 'bolle') Bolla.warm(); render(); document.querySelector('main').scrollTop = 0;
}
$('status').onclick = () => open('settings');
document.addEventListener('visibilitychange', () => { if (document.hidden) camStop(); else { schedule(100); if (tab === 'scansiona') { rScan.tried = false; rScan(); } } });
(async () => {
  try { const db = await idb, d = await new Promise((y, n) => { const r = db.transaction('kv').objectStore('kv').get('state'); r.onsuccess = () => y(r.result); r.onerror = () => n(r.error); }); if (d) S = { ...S, ...d, set: { ...S.set, ...d.set } }; navigator.storage?.persist?.(); }
  catch (e) { console.error(e); toast('Questo browser non permette di salvare i dati: esci dalla navigazione privata.'); }
  setSt(''); route(); addEventListener('hashchange', route); sync(); if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);
})();
