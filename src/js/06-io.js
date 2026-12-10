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
function saveLocal() { try { localStorage.setItem(LS_KEY, JSON.stringify({ t: LOCAL.t, P, ui: uiState() })); } catch (e) {} }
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
  const o = {}, used = new Set(P.channels.map(c => c.sample));
  for (const [id, s] of SAMPLES) if (s.b64 && used.has(id)) o[id] = { name: s.name, b64: s.b64 };
  try { localStorage.setItem(LS_SAMPLES, JSON.stringify(o)); }
  catch (e) { toast('That sample is too big to autosave. Save the project file to keep it.', null, 4500); }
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
    ch.sample = id;
    if (ch.name === 'Sampler') ch.name = f.name.replace(/\.[^.]+$/, '').slice(0, 24) || 'Sampler';
    saveSamples(); markDirty(); refreshChannelViews(); openChannel(ch);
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
  const samples = {};
  for (const ch of P.channels) { const s = SAMPLES.get(ch.sample); if (s && s.b64) samples[ch.sample] = { name: s.name, b64: s.b64 }; }
  return JSON.stringify({ format: 'dawg-studio-project', version: 1, project: P, samples });
}
async function saveProjectFile() { const r = await offerFile(slug(P.name) + '.dawg.json', projectText()); if (r === 'saved') toast('Project saved'); }
async function importProjectText(txt, label) {
  let o;
  try { o = JSON.parse(txt); } catch (e) { toast('That is not a DAWG project file'); return false; }
  let proj;
  try { proj = normalize(deep(o && o.project ? o.project : o)); } catch (e) { toast('That is not a DAWG project file'); return false; }
  await loadSamplesObj(o && o.samples);
  pushUndo(); stop();
  P = proj;
  afterProjectChange(); saveSamples();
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

/* ---------- audio export ---------- */
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(u8) { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function zipStore(name, data) { // single-file .zip, stored (no compression)
  const nm = new TextEncoder().encode(name), crc = crc32(data), sz = data.length;
  const lh = new DataView(new ArrayBuffer(30));
  lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
  lh.setUint16(10, 0, true); lh.setUint16(12, 0x21, true); lh.setUint32(14, crc, true); lh.setUint32(18, sz, true); lh.setUint32(22, sz, true);
  lh.setUint16(26, nm.length, true); lh.setUint16(28, 0, true);
  const cd = new DataView(new ArrayBuffer(46));
  cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true); cd.setUint16(10, 0, true);
  cd.setUint16(12, 0, true); cd.setUint16(14, 0x21, true); cd.setUint32(16, crc, true); cd.setUint32(20, sz, true); cd.setUint32(24, sz, true);
  cd.setUint16(28, nm.length, true); cd.setUint16(30, 0, true); cd.setUint16(32, 0, true); cd.setUint16(34, 0, true); cd.setUint16(36, 0, true);
  cd.setUint32(38, 0, true); cd.setUint32(42, 0, true);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(4, 0, true); end.setUint16(6, 0, true); end.setUint16(8, 1, true); end.setUint16(10, 1, true);
  end.setUint32(12, 46 + nm.length, true); end.setUint32(16, 30 + nm.length + sz, true); end.setUint16(20, 0, true);
  return new Blob([lh, nm, data, cd, nm, end], { type: 'application/zip' });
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
