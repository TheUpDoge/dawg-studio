/* =====================================================================
   SAVING, OPENING AND EXPORTING
   - autosave to this browser (localStorage), plus your account when the
     page runs inside Claude (db capability), so songs follow you between devices
   - project files (.dawg.json) carry the song and any loaded samples
   - audio export: WAV (zipped inside Claude, where .wav can't be saved) or MP3
   ===================================================================== */
const LS_KEY = 'dawg.studio.v1', LS_SAMPLES = 'dawg.studio.samples.v1';
const LOCAL = { t: 0, edited: false };
const CLOUD = { ref: null, ready: false, busy: false, again: false, fails: 0 };
let DL = null, dlWait = null; // downloads capability (inside Claude)
const inClaude = () => !!(window.claude && typeof window.claude.use === 'function');

const uiState = () => ({ pat: UI.pat, sel: UI.sel, mode: UI.mode, view: UI.view, metro: UI.metro });
function missingSamples() {
  return P.channels.some(c => c.sample && c.sample !== 'builtin:stab' && !SAMPLES.get(c.sample)?.b64);
}
function saveLocal() {
  if (LOCAL.loading) return;
  let warning = '';
  try {
    const data = JSON.stringify({ t: LOCAL.t, P, ui: uiState() });
    const ids = JSON.stringify(P.channels.map(c => c.sample).filter(Boolean).sort());
    if (missingSamples()) warning = 'Missing sample audio';
    else if (ids === LOCAL.ids) localStorage.setItem(LS_KEY, data);
    else {
      // Keep the previous song playable if the second write hits quota.
      const previous = localStorage.getItem(LS_SAMPLES);
      saveSamples();
      try { localStorage.setItem(LS_KEY, data); }
      catch (e) {
        if (previous === null) localStorage.removeItem(LS_SAMPLES);
        else localStorage.setItem(LS_SAMPLES, previous);
        throw e;
      }
      LOCAL.ids = ids;
    }
  } catch (e) { warning = 'Browser autosave failed'; }
  const btn = $('#btnMenu');
  btn.classList.toggle('save-warning', !!warning);
  btn.title = warning || 'Menu';
  btn.setAttribute('aria-label', warning ? 'Menu — ' + warning : 'Menu');
  if (warning && warning !== LOCAL.warning)
    toast(warning, { label: 'Save file', fn: saveProjectFile }, 8000);
  LOCAL.warning = warning;
  const hint = $('#saveHint');
  if (hint) hint.textContent = saveHint();
}
function saveHint() {
  return LOCAL.warning ? LOCAL.warning + '. Save a file now. Only loaded samples are included.'
    : 'Browser autosave is on. A file keeps a copy with your samples.';
}
const saveLocalSoon = debounce(saveLocal, 400);
function markDirty(uiOnly) {
  if (!uiOnly) { LOCAL.t = Date.now(); LOCAL.edited = true; cloudSaveSoon(); }
  saveLocalSoon();
}
function loadLocal() {
  try { const s = localStorage.getItem(LS_KEY); if (!s) return null; const o = JSON.parse(s); if (o && o.P) return o; } catch (e) {}
  return null;
}

/* ---------- samples ---------- */
function decodeAudio(ab) {
  const c = decodeCtx();
  return new Promise((res, rej) => {
    try { const pr = c.decodeAudioData(ab, res, rej); if (pr && pr.then) pr.then(res, rej); } catch (e) { rej(e); }
  });
}
function saveSamples() {
  const o = Object.create(null), used = new Set(P.channels.map(c => c.sample));
  for (const [id, s] of SAMPLES) if (s.b64 && used.has(id)) o[id] = { name: s.name, b64: s.b64 };
  localStorage.setItem(LS_SAMPLES, JSON.stringify(o));
}
async function loadSamplesObj(obj) {
  if (!obj || typeof obj !== 'object') return;
  for (const id in obj) {
    const s = obj[id];
    if (!s || typeof s.b64 !== 'string' || SAMPLES.has(id)) continue;
    try { const buf = await decodeAudio(b64ToAb(s.b64)); SAMPLES.set(id, { name: String(s.name || 'Sample').slice(0, 60), b64: s.b64, buffer: buf }); } catch (e) {}
  }
}
function loadSamplesLocal() { try { const s = localStorage.getItem(LS_SAMPLES); if (s) return loadSamplesObj(JSON.parse(s)); } catch (e) {} return null; }
async function loadSampleFile(f) {
  const ch = chById(UI.sampleTarget);
  if (!ch) return;
  if (f.size > 15e6) { toast('Please pick a sample under 15 MB'); return; }
  try {
    const ab = await f.arrayBuffer(), b64 = abToB64(ab), buf = await decodeAudio(ab.slice(0));
    const id = 's_' + uid();
    SAMPLES.set(id, { name: f.name.slice(0, 60), b64, buffer: buf });
    pushUndo();
    ch.sample = id; ch.params.start = 0; ch.params.end = 1;
    if (ch.name === 'Sampler') ch.name = f.name.replace(/\.[^.]+$/, '').slice(0, 24) || 'Sampler';
    markDirty(); refreshChannelViews(); openChannel(ch);
    blip(ch, ch.root, 0.8);
    toast('Loaded ' + f.name);
  } catch (e) { toast('Could not read that audio file'); }
}

/* ---------- handing files to the viewer ---------- */
async function offerFile(filename, data) {
  if (inClaude() && !DL && dlWait) await Promise.race([dlWait, new Promise(r => setTimeout(r, 4000))]);
  if (inClaude() && !DL) { toast('Saving files is not available in this view. You can still play the render here.', null, 5000); return 'fail'; }
  if (DL) {
    try { const r = await DL.save({ filename, data }); return r && r.status === 'delivered' ? 'delivered' : 'saved'; }
    catch (e) {
      const code = e && e.code;
      if (code === 'declined') return 'declined';
      if (code === 'rate_limited') { toast('A save is already waiting for your answer'); return 'busy'; }
      if (code === 'host_unavailable') { toast('This app can\'t save files. Open the studio in a browser to save.', null, 4500); return 'fail'; }
      if (code === 'rejected_extension' || code === 'extension_not_enabled') { toast('That file type can\'t be saved here'); return 'fail'; }
      if (code === 'too_large') { toast('That file is too large to save here'); return 'fail'; }
      // anything else: fall back to an ordinary browser download below
    }
  }
  try {
    const blob = data instanceof Blob ? data : new Blob([data]);
    const url = URL.createObjectURL(blob), a = h('a', { href: url, download: filename });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return 'saved';
  } catch (e) { return 'fail'; }
}

/* ---------- project files ---------- */
function projectText() {
  const samples = Object.create(null);
  for (const ch of P.channels) { const s = SAMPLES.get(ch.sample); if (s && s.b64) samples[ch.sample] = { name: s.name, b64: s.b64 }; }
  return JSON.stringify({ format: 'dawg-studio-project', version: 1, project: P, samples });
}
async function saveProjectFile() { const r = await offerFile(slug(P.name) + '.dawg.json', projectText()); if (r === 'saved') toast('Project saved'); }
async function importProjectText(txt, label, active = () => true) {
  let o;
  try { o = JSON.parse(txt); } catch (e) { toast('That is not a DAWG project file'); return false; }
  const raw = o?.project || o;
  if (!Array.isArray(raw?.channels) || !Array.isArray(raw.patterns)) {
    toast('That is not a DAWG project file'); return false;
  }
  let proj;
  try { proj = normalize(deep(o && o.project ? o.project : o)); } catch (e) { toast('That is not a DAWG project file'); return false; }
  await loadSamplesObj(o && o.samples);
  if (!active()) return false;
  pushUndo(); stop();
  P = proj;
  afterProjectChange();
  toast('Opened ' + (label || P.name), { label: 'Undo', fn: undo });
  return true;
}
async function openProjectFile(f) { try { await importProjectText(await f.text(), f.name); } catch (e) { toast('Could not open that file'); } }
async function copyProject() {
  try { await navigator.clipboard.writeText(projectText()); toast('Project copied. Paste it anywhere to keep a backup.'); }
  catch (e) { toast('Copy was blocked here. Use Save project file instead.'); }
}
function openPasteProject() {
  const ta = h('textarea', { id: 'pasteBox', 'aria-label': 'Project text', placeholder: '{"format":"dawg-studio-project", ...}' });
  openSheet('Paste project', h('div', { class: 'col' },
    h('p', { class: 'note', text: 'Paste text you copied with "Copy project". It replaces the current song (you can undo).' }), ta,
    h('div', { class: 'row' }, h('button', { class: 'btn primary', text: 'Open it', onclick: async () => { if (await importProjectText(ta.value, 'pasted project')) closeSheet(); } }))));
  setTimeout(() => ta.focus(), 60);
}

/* Mix versions: list only metadata, even when songs contain large samples.
   The metadata and payload commit together or neither is saved. */
function mixStore(mode, operation) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('dawg.studio.mixes', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('list', { autoIncrement: true });
      req.result.createObjectStore('songs');
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Storage busy'));
    req.onsuccess = () => {
      const db = req.result;
      try {
        const tx = db.transaction(['list', 'songs'], mode);
        tx.onabort = () => reject(tx.error);
        const result = operation(tx.objectStore('list'), tx.objectStore('songs'));
        tx.oncomplete = () => resolve(result && result.result);
      } catch (e) { reject(e); }
      finally { db.close(); }
    };
  });
}

async function openMixes(saved = false) {
  const name = h('input', { type: 'text', maxlength: 60, placeholder: P.name, 'aria-label': 'Version name' });
  const list = h('div', { class: 'menu' });
  const status = h('p', { class: 'note', role: 'status', text: 'Loading versions…' });
  const save = h('button', { class: 'btn primary', text: 'Save new version', disabled: true });
  const backup = h('button', { class: 'btn', text: 'Save project file', onclick: saveProjectFile });
  openSheet('Mix versions', h('div', { class: 'col' }, field('Version name', name), save,
    h('p', { class: 'note', text: 'Stored in this browser only. Clearing site data removes versions. Keep a project file for backup.' }),
    backup, status, list));
  const failure = 'Browser storage unavailable or full. Save a project file instead.';
  save.onclick = async () => {
    save.disabled = true;
    try {
      if (missingSamples()) { status.textContent = 'Some samples are still loading or missing. Check the sampler and retry.'; return; }
      const meta = { name: name.value.trim() || P.name, bpm: P.bpm, time: Date.now() };
      const data = projectText();
      await mixStore('readwrite', (index, songs) => {
        const add = index.add(meta);
        add.onsuccess = () => songs.add(data, add.result);
      });
      if (list.isConnected) openMixes(true);
      else toast('Version saved');
    } catch (e) { status.textContent = failure; }
    finally { save.disabled = false; }
  };
  try {
    const rows = [];
    await mixStore('readonly', index => {
      const req = index.openCursor(null, 'prev');
      req.onsuccess = () => {
        const cur = req.result;
        if (cur) { rows.push([cur.key, cur.value]); cur.continue(); }
      };
    });
    if (!list.isConnected) return;
    save.disabled = false;
    status.textContent = saved === true ? 'Version saved.' : rows.length ? 'Choose a version to restore or download.' : 'No versions saved yet.';
    for (const [id, meta] of rows) {
      const detail = meta.bpm + ' BPM · ' + new Date(meta.time).toLocaleString();
      list.append(h('button', { class: 'btn mix-entry', onclick: () => mixDetails(id, meta) },
        h('span', {}, meta.name, h('small', { text: detail }))));
    }
  } catch (e) { status.textContent = failure; }
}

function mixDetails(id, meta) {
  const note = h('p', { class: 'note', text: 'Restore replaces the current song. Use Undo to return to it.' });
  const action = (label, fn) => h('button', { class: 'btn', text: label, onclick: async () => {
    for (const b of body.querySelectorAll('button')) b.disabled = true;
    try {
      const data = await mixStore('readonly', (_, songs) => songs.get(id));
      if (!data) throw new Error('Missing version');
      if (body.isConnected) await fn(data);
    } catch (e) { note.textContent = 'Could not read this version. Check browser storage.'; }
    finally { for (const b of body.querySelectorAll('button')) b.disabled = false; }
  } });
  const body = h('div', { class: 'col' }, note,
    action('Restore version', data => importProjectText(data, meta.name, () => body.isConnected)),
    action('Download version', data => offerFile(slug(meta.name) + '.dawg.json', data)),
    h('button', { class: 'btn', text: 'Back to versions', onclick: openMixes }));
  openSheet(meta.name, body);
}

/* ---------- audio export ---------- */
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(u8) { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function zipStore(name, data) { return multiZip([{ name, data }]); }
function multiZip(files) {
  const local = [], directory = [];
  let offset = 0, size = 0;
  for (const { name, data, crc: checksum } of files) {
    const nm = new TextEncoder().encode(name), crc = checksum ?? crc32(data), sz = data.size ?? data.length;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, 0, true); lh.setUint16(12, 0x21, true); lh.setUint32(14, crc, true); lh.setUint32(18, sz, true); lh.setUint32(22, sz, true);
    lh.setUint16(26, nm.length, true); lh.setUint16(28, 0, true);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true); cd.setUint16(10, 0, true);
    cd.setUint16(12, 0, true); cd.setUint16(14, 0x21, true); cd.setUint32(16, crc, true); cd.setUint32(20, sz, true); cd.setUint32(24, sz, true);
    cd.setUint16(28, nm.length, true); cd.setUint16(30, 0, true); cd.setUint16(32, 0, true); cd.setUint16(34, 0, true); cd.setUint16(36, 0, true);
    cd.setUint32(38, 0, true); cd.setUint32(42, offset, true);
    local.push(lh, nm, data);
    directory.push(cd, nm);
    offset += 30 + nm.length + sz;
    size += 46 + nm.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(4, 0, true); end.setUint16(6, 0, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true); end.setUint16(20, 0, true);
  return new Blob([...local, ...directory, end], { type: 'application/zip' });
}
let lamePromise = null;
function loadLame() {
  if (window.lamejs) return Promise.resolve(window.lamejs);
  if (!lamePromise) lamePromise = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js'; // LGPL encoder, loaded only when you export MP3
    s.onload = () => (window.lamejs ? res(window.lamejs) : rej(new Error('MP3 encoder did not load')));
    s.onerror = () => { lamePromise = null; rej(new Error('MP3 encoder could not load (are you offline?). WAV still works.')); };
    document.head.append(s);
  });
  return lamePromise;
}
async function encodeMp3(buf, onProgress) {
  const lame = await loadLame(), enc = new lame.Mp3Encoder(2, buf.sampleRate, 192);
  const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
  const block = 1152 * 16, l16 = new Int16Array(block), r16 = new Int16Array(block), out = [];
  for (let i = 0, k = 0; i < L.length; i += block, k++) {
    const n = Math.min(block, L.length - i);
    for (let j = 0; j < n; j++) { l16[j] = clamp(L[i + j], -1, 1) * 32767; r16[j] = clamp(R[i + j], -1, 1) * 32767; }
    const mp = enc.encodeBuffer(n === block ? l16 : l16.subarray(0, n), n === block ? r16 : r16.subarray(0, n));
    if (mp.length) out.push(new Int8Array(mp));
    if (k % 12 === 0) { if (onProgress) onProgress(i / L.length); await new Promise(r => setTimeout(r, 0)); }
  }
  const tail = enc.flush();
  if (tail.length) out.push(new Int8Array(tail));
  return new Blob(out, { type: 'audio/mpeg' });
}
async function exportAudio() {
  const mode = UI.mode === 'song' && P.song.clips.length ? 'song' : 'pat', pat = curPat();
  const what = mode === 'song' ? 'the whole song' : '"' + pat.name + '" looped';
  const status = h('p', { class: 'note', text: 'Rendering ' + what + '…' }), body = h('div', { class: 'col' }, status);
  let url = null;
  openSheet('Export audio', body, () => { if (url) URL.revokeObjectURL(url); });
  let buf, pct = -1;
  const t0 = performance.now();
  const clock = setInterval(() => { if (pct < 0) status.textContent = 'Rendering ' + what + '… ' + Math.round((performance.now() - t0) / 1000) + ' s'; }, 500);
  try { buf = await renderOffline(P, mode, UI.pat, f => { pct = f; status.textContent = 'Rendering ' + what + '… ' + Math.round(f * 100) + '%'; }); }
  catch (e) { clearInterval(clock); status.textContent = 'Rendering failed: ' + (e && e.message ? e.message : e); return; }
  clearInterval(clock);
  if (!body.isConnected) return;
  const wav = encodeWav(buf), wavBlob = new Blob([wav], { type: 'audio/wav' });
  url = URL.createObjectURL(wavBlob);
  status.textContent = 'Rendered ' + what + ': ' + fmtDur(buf.duration) + ', 44.1 kHz stereo. Play it here, then save it.';
  const name = slug(P.name) + (mode === 'pat' ? '-' + slug(pat.name) : '');
  const bMp3 = h('button', { class: 'btn primary', html: ICON.save + '<span>Save MP3</span>' });
  const bWav = h('button', { class: 'btn', html: ICON.save + '<span>' + (inClaude() ? 'Save WAV (in a .zip)' : 'Save WAV') + '</span>' });
  bMp3.onclick = async () => {
    bMp3.disabled = true;
    const label = bMp3.querySelector('span');
    try {
      label.textContent = 'Encoding…';
      const mp3 = await encodeMp3(buf, p => { label.textContent = 'Encoding ' + Math.round(p * 100) + '%'; });
      label.textContent = 'Save MP3';
      const r = await offerFile(name + '.mp3', mp3);
      if (r === 'saved') toast('MP3 saved');
    } catch (e) { toast(e && e.message ? e.message : 'MP3 encoding failed', null, 4000); label.textContent = 'Save MP3'; }
    bMp3.disabled = false;
  };
  bWav.onclick = async () => {
    const r = inClaude() ? await offerFile(name + '.zip', zipStore(name + '.wav', new Uint8Array(wav))) : await offerFile(name + '.wav', wavBlob);
    if (r === 'saved') toast('WAV saved');
  };
  body.append(h('audio', { controls: true, src: url }), h('div', { class: 'row' }, bMp3, bWav),
    h('p', { class: 'note', text: mode === 'song' ? 'Includes the reverb and delay tails.' : 'Tip: switch the transport to Song to export the full arrangement.' }));
}

/* ---------- account autosave inside Claude ---------- */
const cloudSaveSoon = debounce(() => cloudSave(), 2000);
async function cloudSave() {
  if (!CLOUD.ready || !CLOUD.ref) return;
  if (CLOUD.busy) { CLOUD.again = true; return; }
  const json = JSON.stringify(P);
  if (json.length > 800000) return; // very large songs stay local; use project files
  CLOUD.busy = true;
  try { await CLOUD.ref.set({ t: LOCAL.t || Date.now(), json }); CLOUD.fails = 0; }
  catch (e) { if (++CLOUD.fails > 2) CLOUD.ready = false; }
  CLOUD.busy = false;
  if (CLOUD.again) { CLOUD.again = false; cloudSaveSoon(); }
}
async function capsInit() {
  const cl = window.claude;
  if (!cl || typeof cl.use !== 'function') return;
  dlWait = Promise.resolve(cl.use('downloads')).then(d => { DL = d || null; }, () => { DL = null; });
  try {
    const db = await cl.use('db'); if (!db) return;
    const user = await cl.use('user'); if (!user || typeof user.id !== 'function') return;
    const id = await user.id(); if (!id) return;
    const ref = db.collection('data/users/' + id).doc('dawg-project');
    let timer = 0;
    const snap = await Promise.race([ref.get(), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), 10000); })]);
    clearTimeout(timer);
    CLOUD.ref = ref;
    if (snap && snap.exists) {
      const d = snap.data() || {}, remoteT = +d.t || 0;
      if (remoteT > LOCAL.t + 1000 && typeof d.json === 'string') {
        let proj = null;
        try { proj = normalize(JSON.parse(d.json)); } catch (e) { proj = null; }
        if (proj) {
          const apply = () => { pushUndo(); stop(); P = proj; LOCAL.t = remoteT; afterProjectChange(); };
          if (!LOCAL.edited) { apply(); toast('Restored your last saved song'); }
          else toast('You have a newer save on your account', { label: 'Load it', fn: apply }, 9000);
        }
      }
    } else if (snap && snap.metadata && snap.metadata.fromCache) return; // can't tell yet; never overwrite blindly
    CLOUD.ready = true;
    if (LOCAL.edited) cloudSaveSoon();
  } catch (e) { /* stay with browser autosave */ }
}
