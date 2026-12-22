/* =====================================================================
   TRANSPORT, LIVE PLAYING, UNDO, KEYS AND STARTUP
   ===================================================================== */
const Seq = { playing: false, waiting: false, g: 0, nextTime: 0, queue: [], cur: -1, curT: 0, curMode: 'pat', songStart: 0, skip: new Set() };
const LIVE = new Map(), REC = new Map();
let ticker = null, tickTimer = 0;

function ensureAudio() {
  if (!AC) {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) { toast('This browser has no Web Audio support'); return null; }
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
    try { AC = new C({ latencyHint: 'interactive' }); } catch (e) { AC = new C(); }
    E = new Engine(AC, true);
    E.sync(P);
    E.core.start(); // the WASM engine starts now, before anything plays (beta, synth channels)
  }
  if (AC.state === 'suspended') { const r = AC.resume(); if (r && r.catch) r.catch(() => {}); }
  return AC;
}
function unlockAudio() { if (!AC || AC.state !== 'running') ensureAudio(); }

/* ---------- sequencer: look-ahead scheduling on the audio clock ---------- */
function startTimers() {
  stopTimers();
  tickTimer = setInterval(tick, 25);
  try { // a worker keeps ticking when the tab is in the background
    if (!ticker) {
      const src = 'let i=0;onmessage=e=>{clearInterval(i);if(e.data)i=setInterval(()=>postMessage(0),25)}';
      ticker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      ticker.onmessage = tick;
    }
    ticker.postMessage(1);
  } catch (e) { ticker = null; }
}
function stopTimers() { clearInterval(tickTimer); tickTimer = 0; if (ticker) { try { ticker.postMessage(0); } catch (e) {} } }
function nextStep(g) {
  if (UI.mode === 'pat') return (g + 1) % curPat().len;
  return g + 1 >= songEndStep(P) ? 0 : g + 1;
}
function tick() {
  if (!Seq.playing || !AC) return;
  const sd = stepDur(), now = AC.currentTime;
  if (Seq.nextTime < now - 0.25) Seq.nextTime = now + 0.03; // recover after a stall
  while (Seq.nextTime < now + 0.16) {
    const g = Seq.g;
    scheduleStep(E, P, UI.mode, UI.pat, g, Seq.nextTime, sd, Seq.skip);
    if (UI.metro && g % 4 === 0) E.click(Seq.nextTime, g % 16 === 0);
    Seq.queue.push({ g, t: Seq.nextTime, mode: UI.mode });
    Seq.nextTime += sd;
    Seq.g = nextStep(g);
  }
}
function play() {
  if (!ensureAudio() || Seq.playing) return;
  // Channels on the WASM engine: wait the moment it takes to start (once per session), so
  // the first notes are not played by Web Audio instead.
  if (E.core.state === 'loading' && P.channels.some(coreWanted)) {
    if (!Seq.waiting) { Seq.waiting = true; E.core.started.then(() => { if (Seq.waiting) { Seq.waiting = false; play(); } }); }
    return;
  }
  if (UI.mode === 'song' && !P.song.clips.length) { UI.mode = 'pat'; renderTransport(); toast('The song has no clips yet, so the pattern plays'); }
  Seq.playing = true; Seq.queue.length = 0; Seq.skip.clear();
  Seq.g = UI.mode === 'song' ? Math.min(Seq.songStart, songEndStep(P) - 1) : 0;
  Seq.cur = -1; Seq.curT = AC.currentTime; Seq.curMode = UI.mode;
  Seq.nextTime = AC.currentTime + 0.06;
  tick(); startTimers(); updatePlayBtn();
}
function stop() {
  Seq.waiting = false;
  if (!Seq.playing) return;
  Seq.playing = false; stopTimers(); Seq.queue.length = 0; Seq.cur = -1;
  if (E) { E.allOff(); for (const n of E.ins) if (n) resetLane(n); }
  updatePlayBtn();
  UI.timeTxt = ''; $('#timeDisp').textContent = '001.1.1';
  rackPlayhead(-1); prView.req(); songView.req();
}
const togglePlay = () => (Seq.playing || Seq.waiting ? stop() : play());
function setMode(m) {
  if (UI.mode === m) return;
  UI.mode = m; renderTransport();
  if (Seq.playing) { Seq.g = m === 'song' ? Math.min(Seq.songStart, songEndStep(P) - 1) : 0; Seq.queue.length = 0; }
  markDirty(true);
}
function setSongPos(step) {
  Seq.songStart = step;
  if (Seq.playing && UI.mode === 'song') { Seq.g = Math.min(step, songEndStep(P) - 1); Seq.queue.length = 0; }
  songView.req();
}
const seqFrac = () => (Seq.playing && AC ? clamp((AC.currentTime - Seq.curT) / stepDur(), 0, 1) : 0);
// Where the selected pattern is playing right now, in steps (null if it isn't).
function patLocalPos() {
  if (!Seq.playing || Seq.cur < 0) return null;
  const pat = curPat(), f = seqFrac();
  if (Seq.curMode === 'pat') return (Seq.cur % pat.len) + f;
  for (const c of P.song.clips) {
    if (c.pat !== pat.id) continue;
    const s0 = c.start * 16;
    if (Seq.cur >= s0 && Seq.cur < s0 + c.len * 16) return ((Seq.cur - s0) % pat.len) + f;
  }
  return null;
}
function updatePlayheads() {
  const c = Math.max(0, Seq.cur), txt = String(Math.floor(c / 16) + 1).padStart(3, '0') + '.' + (Math.floor((c % 16) / 4) + 1) + '.' + ((c % 4) + 1);
  if (txt !== UI.timeTxt) { UI.timeTxt = txt; $('#timeDisp').textContent = txt; }
  if (UI.view === 'rack') { const lp = patLocalPos(); rackPlayhead(lp == null ? -1 : Math.floor(lp)); }
  else if (UI.view === 'piano') prView.req();
  else if (UI.view === 'song') songView.req();
}
function frame() {
  requestAnimationFrame(frame);
  if (AC && Seq.playing) {
    const now = AC.currentTime;
    while (Seq.queue.length && Seq.queue[0].t <= now) { const q = Seq.queue.shift(); Seq.cur = q.g; Seq.curT = q.t; Seq.curMode = q.mode; }
    UI.lastSound = performance.now();
    updatePlayheads();
  }
  drawScope();
  if (UI.view === 'mixer') drawMeters();
}

/* ---------- live notes and recording ---------- */
function noteOn(key, ch, pitch, vel = 0.85) {
  if (!ensureAudio() || !ch) return;
  noteOff(key);
  const v = triggerNote(E, ch, pitch, vel, AC.currentTime + 0.004, null);
  LIVE.set(key, { v, ch, pitch });
  if (ch === selCh()) { PR.keys.set(key, pitch); if (UI.view === 'piano') prView.req(); }
  UI.lastSound = performance.now();
  recOn(key, ch, pitch, vel);
}
function noteOff(key) {
  if (PR.keys.delete(key) && UI.view === 'piano') prView.req();
  const l = LIVE.get(key);
  if (!l) return;
  LIVE.delete(key);
  if (l.v && AC) l.v.release(AC.currentTime + 0.004);
  recOff(key);
}
function allLiveOff() { for (const k of Array.from(LIVE.keys())) noteOff(k); }
function blip(ch, pitch, secs = 0.3) {
  if (!ensureAudio() || !ch) return;
  triggerNote(E, ch, pitch, 0.8, AC.currentTime + 0.004, secs);
  UI.lastSound = performance.now();
}
function recPos() { return Seq.cur + (AC.currentTime - Seq.curT) / stepDur(); }
function recOn(key, ch, pitch, vel) {
  if (!UI.rec || !Seq.playing || Seq.curMode !== 'pat' || Seq.cur < 0) return;
  const pat = curPat(), len = pat.len, pos = recPos(), s = ((Math.round(pos) % len) + len) % len;
  pushUndo();
  const n = { s, l: 1, p: pitch, v: clamp(vel || 0.85, 0.05, 1) };
  addNote(pat, ch, n);
  // if the scheduler has not reached that step yet, don't let it play the note a second time
  const ahead = (((Seq.g - Seq.cur) % len) + len) % len, dist = (((s - Seq.cur) % len) + len) % len;
  if (dist >= ahead) Seq.skip.add(n);
  REC.set(key, { n, pos, pat, len });
  markDirty();
  if (UI.view === 'rack') renderRack(); else prView.req();
}
function recOff(key) {
  const r = REC.get(key);
  if (!r) return;
  REC.delete(key);
  if (Seq.playing && AC) { const d = (((recPos() - r.pos) % r.len) + r.len) % r.len; r.n.l = clamp(Math.round(d), 1, r.len); markDirty(); }
  if (UI.view === 'rack') renderRack(); else prView.req();
}

/* ---------- undo ---------- */
const UNDO = [], REDO = [];
let undoKey = null, undoT = 0;
function pushUndo(key) {
  const now = performance.now();
  if (key && key === undoKey && now - undoT < 1500) { undoT = now; return; } // one step per knob gesture
  undoKey = key || null; undoT = now;
  UNDO.push(JSON.stringify(P));
  if (UNDO.length > 100) UNDO.shift();
  REDO.length = 0;
}
function undo() {
  if (!UNDO.length) { toast('Nothing to undo'); return; }
  REDO.push(JSON.stringify(P)); P = JSON.parse(UNDO.pop()); undoKey = null;
  afterProjectChange(); toast('Undone');
}
function redo() {
  if (!REDO.length) { toast('Nothing to redo'); return; }
  UNDO.push(JSON.stringify(P)); P = JSON.parse(REDO.pop()); undoKey = null;
  afterProjectChange(); toast('Redone');
}
function afterProjectChange() {
  normalize(P);
  if (!P.patterns.some(p => p.id === UI.pat)) UI.pat = P.patterns[0].id;
  if (!P.channels.some(c => c.id === UI.sel)) UI.sel = P.channels[0] ? P.channels[0].id : null;
  if (E) {
    E.sync(P);
    for (let i = 1; i < P.mixer.length; i++) if (!P.mixer[i].lane) resetLane(E.ins[i]);
  }
  PR.drag = null; SV.drag = null; PR.sel.clear(); SV.sel = null; Seq.skip.clear();
  if (sheetOpen()) closeSheet();
  renderAll(); markDirty();
}

/* ---------- views and selection ---------- */
function renderTransport() {
  const bpm = $('#bpm');
  if (document.activeElement !== bpm) bpm.value = P.bpm;
  $$('#modeSeg button').forEach(b => { const on = b.dataset.mode === UI.mode; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  $('#btnMetro').classList.toggle('on', UI.metro); $('#btnMetro').setAttribute('aria-pressed', String(UI.metro));
  $('#btnRec').classList.toggle('on', UI.rec); $('#btnRec').setAttribute('aria-pressed', String(UI.rec));
  updatePlayBtn();
}
function updatePlayBtn() {
  const b = $('#btnPlay');
  b.innerHTML = Seq.playing ? ICON.stop : ICON.play;
  b.classList.toggle('on', Seq.playing);
  b.setAttribute('aria-label', Seq.playing ? 'Stop' : 'Play');
}
function renderPatSel() {
  const pat = curPat();
  for (const id of ['#patName', '#songBrush']) { const b = $(id); b.style.setProperty('--c', pat.color); $('span', b).textContent = pat.name; }
}
function fillPRChannels() {
  const s = $('#prCh');
  s.replaceChildren(...P.channels.map(c => h('option', { value: c.id, text: c.name })));
  if (UI.sel) s.value = UI.sel;
}
function renderAll() {
  renderTransport(); renderPatSel(); renderRack(); fillPRChannels(); prLayout(); songLayout();
  if (UI.view === 'mixer') renderMixer();
}
function showView(v) {
  UI.view = v;
  $$('.tab').forEach(t => { const on = t.dataset.view === v; t.classList.toggle('on', on); t.setAttribute('aria-current', on ? 'page' : 'false'); });
  $$('.view').forEach(s => s.classList.toggle('on', s.id === 'v-' + v));
  if (v === 'rack') renderRack();
  else if (v === 'piano') { fillPRChannels(); prLayout(); }
  else if (v === 'song') songLayout();
  else if (v === 'mixer') renderMixer();
  if (UI.booted && TOUCH && UI.narrow && (v === 'piano' || v === 'song') && !UI.hinted[v]) {
    UI.hinted[v] = true;
    setTimeout(() => toast($(v === 'piano' ? '#prHint' : '#songHint').textContent, null, 5000), 250);
  }
  markDirty(true);
}
function selectChannel(id) {
  if (!chById(id)) return;
  UI.sel = id;
  $$('.ch-row').forEach(r => r.classList.toggle('sel', r.dataset.id === id));
  const s = $('#prCh'); if (s.value !== id) s.value = id;
  prLayout(); markDirty(true);
}
function selectPattern(id) {
  if (!patById(P, id)) return;
  UI.pat = id;
  renderPatSel();
  if (UI.view === 'rack') renderRack();
  prLayout(); songView.req(); markDirty(true);
}
function stepPattern(d) {
  const i = P.patterns.findIndex(p => p.id === UI.pat);
  selectPattern(P.patterns[(i + d + P.patterns.length) % P.patterns.length].id);
}

/* ---------- menu, help, about ---------- */
function openMenu() {
  const nameIn = h('input', { type: 'text', id: 'projName', value: P.name, maxlength: '60', 'aria-label': 'Song name' });
  nameIn.onchange = () => { const v = nameIn.value.trim().slice(0, 60); if (v && v !== P.name) { pushUndo(); P.name = v; markDirty(); } };
  const item = (icon, label, sub, fn) => h('button', { class: 'btn', onclick: fn }, h('span', { class: 'mi', html: icon }), h('span', {}, label, sub ? h('small', { text: sub }) : null));
  const fileItem = item(ICON.save, 'Save project file', saveHint(), saveProjectFile);
  fileItem.querySelector('small').id = 'saveHint';
  const extra = [];
  const inst = installOffer();
  if (inst) extra.push(item(ICON.install, inst.label, inst.sub, inst.fn));
  extra.push(item(ICON.midi, MIDI.on ? 'MIDI keyboard: on' : 'Connect a MIDI keyboard', MIDI.on ? midiStatus() : 'Plays and records the selected channel', () => midiConnect(true)));
  extra.push(item(document.fullscreenElement ? ICON.unfull : ICON.full, document.fullscreenElement ? 'Exit full screen' : 'Full screen', 'F11 works too on a PC', () => { closeSheet(); toggleFullscreen(); }));
  openSheet('DAWG Studio', h('div', { class: 'col' }, field('Song name', nameIn), h('div', { class: 'menu' },
    item(ICON.wave, 'Performance pads', 'Play, record and map MIDI notes', openPads),
    item(ICON.wave, 'Export audio', UI.mode === 'song' && P.song.clips.length ? 'MP3 or WAV of the whole song' : 'MP3 or WAV of the selected pattern', exportAudio),
    item(ICON.wave, 'Export stems', 'Aligned WAV files by channel · ZIP', stemSheet),
    item(ICON.wave, 'Spectrum & automation', 'Master spectrum and insert controls', () => insertLab(0)),
    fileItem,
    item(ICON.copy, 'Mix versions', 'Save, restore or download alternate takes', openMixes),
    item(ICON.open, 'Open project file', '.dawg.json from this studio', () => { closeSheet(); $('#fileOpen').click(); }),
    item(ICON.copy, 'Copy project', 'As text, for backups or sharing', copyProject),
    item(ICON.paste, 'Paste project', 'Open text copied from DAWG', openPasteProject),
    extra,
    item(ICON.star, 'Load the demo song', 'Neon Drive, 108 BPM', () => { pushUndo(); stop(); P = demoProject(); UI.mode = 'song'; Seq.songStart = 0; afterProjectChange(); showView('song'); toast('Demo loaded', { label: 'Undo', fn: undo }); }),
    item(ICON.plus, 'New empty song', 'Kick, clap, hat, snare and a lead', () => { pushUndo(); stop(); P = blankProject(); UI.mode = 'pat'; Seq.songStart = 0; afterProjectChange(); showView('rack'); toast('New song', { label: 'Undo', fn: undo }); }),
    item(ICON.help, 'How to use it', 'Mouse, touch and keyboard shortcuts', openHelp),
    item(ICON.info, 'About and license', 'Open source, MIT', openAbout))));
}
function openHelp() {
  const sec = (title, rows) => {
    const dl = h('dl', { class: 'help' });
    for (const [k, v] of rows) dl.append(h('dt', { text: k }), h('dd', { text: v }));
    return [h('div', { class: 'sub', text: title }), dl];
  };
  openSheet('How to use it', h('div', { class: 'col' },
    sec('Everywhere', [
      ['Pattern / Song', 'Loop the selected pattern, or play the arrangement'],
      ['Rack', 'Tap steps to program drums. With a mouse, drag across steps to paint them; right-click a step to change its accent'],
      ['Knobs, faders', 'Drag up or down. Double-tap or double-click to reset. Shift-drag for fine control'],
      ['Pump', 'The kick has "Triggers pump" on, so mixer inserts with Pump turned up duck on every kick, like sidechain compression'],
      ['Record', 'Turn on the red button, play in Pattern mode, and the notes you play are quantised into the pattern']
    ]),
    sec('Mouse', [
      ['Piano roll', 'Click to add a note and drag to place it. Click a note to select it, drag to move the selection, drag a note\'s right end to resize. Ctrl-drag (or Shift-drag) draws a selection box. Right-click or right-drag deletes'],
      ['Song', 'Click a track to place the selected pattern. Click a clip to select it, drag to move, drag its end to stretch (a longer clip loops its pattern), double-click to open it. Right-click deletes. Click the ruler to set the start point'],
      ['Ctrl + wheel', 'Zoom the piano roll or song. Add Shift in the piano roll to zoom vertically']
    ]),
    sec('Touch', [
      ['Piano roll', 'Tap empty space to add a note, tap a note to delete it. Hold a note, then drag to move it; hold near its end to resize. Tap the keys on the left to play'],
      ['Song', 'Tap to place the selected pattern, tap a clip to remove it, hold a clip then drag to move or stretch it. Tap the ruler to set the start point']
    ]),
    sec('Keyboard', [
      ['Space', 'Play or stop'],
      ['F5 F6 F7 F9', 'Song, Rack, Piano roll, Mixer'],
      ['Z S X D C V…', 'Play the selected channel: lower row from C3, upper row Q 2 W 3 E… from C4'],
      ['- and =', 'Keyboard octave down or up'],
      ['Ctrl+A', 'Select every note (piano roll)'],
      ['Ctrl+C X V', 'Copy, cut and paste notes'],
      ['Ctrl+D', 'Duplicate the selected notes or clip right after itself'],
      ['Delete', 'Delete the selected notes or clip'],
      ['Arrow keys', 'Move notes by the snap (Shift: a beat) or transpose a semitone (Shift: an octave). Moves the selected clip in the song'],
      ['Ctrl+Z', 'Undo (Ctrl+Shift+Z or Ctrl+Y to redo)'],
      ['Ctrl+S', 'Save the project file'],
      ['Esc', 'Close a panel or clear the selection'],
      ['?', 'Open this help']
    ]),
    h('p', { class: 'note', text: 'No sound on an iPhone? Check the silent switch and the volume. Everything plays straight from your browser; nothing is uploaded.' })));
}
function openAbout() {
  const lic = 'MIT License\n\nCopyright (c) 2026 TheUpDoge and DAWG Studio contributors\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.';
  openSheet('About', h('div', { class: 'col' },
    h('div', { class: 'about-badge' }, h('span', { class: 'logo', text: 'DAWG' }), h('span', { class: 'stripe', html: '<i></i><i></i><i></i><i></i>' })),
    h('p', { class: 'note', text: 'DAWG Studio v' + VERSION + ' is an open-source, pattern-based music studio in a single HTML file. Drum machines, synths, sampler, mixer, reverb and delay are all synthesised live with the Web Audio API: no samples, no server. Source code and issues: github.com/TheUpDoge/dawg-studio' }),
    h('p', { class: 'note', text: 'Fonts: Barlow Semi Condensed, Michroma and Share Tech Mono (SIL Open Font License). MP3 export loads the lamejs encoder (LGPL) from a CDN the first time you use it.' }),
    h('pre', { class: 'lic', text: lic })));
}

/* ---------- keyboard ---------- */
const KB = { z: 0, s: 1, x: 2, d: 3, c: 4, v: 5, g: 6, b: 7, h: 8, n: 9, j: 10, m: 11, ',': 12, l: 13, '.': 14, ';': 15, '/': 16,
  q: 12, '2': 13, w: 14, '3': 15, e: 16, r: 17, '5': 18, t: 19, '6': 20, y: 21, '7': 22, u: 23, i: 24, '9': 25, o: 26, '0': 27, p: 28 };
const FKEYS = { F5: 'song', F6: 'rack', F7: 'piano', F9: 'mixer' };
function typing(t) { return t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable); }
function onKeyDown(e) {
  if (typing(e.target)) return;
  const k = e.key.toLowerCase(), mod = (e.ctrlKey || e.metaKey) && !e.altKey;
  if (e.key === 'F8' && !mod) { e.preventDefault(); if (pads) closeSheet(); else openPads(); return; }
  if (FKEYS[e.key] && !mod) { e.preventDefault(); closeSheet(); showView(FKEYS[e.key]); return; }
  if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); redo(); return; }
  if (mod && k === 's') { e.preventDefault(); saveProjectFile(); return; }
  if (e.key === 'Escape') { if (sheetOpen()) closeSheet(); else clearSelection(); return; }
  if (!sheetOpen() && !e.altKey) {
    if (UI.view === 'piano' && prKey(e, k, mod)) { e.preventDefault(); return; }
    if (UI.view === 'song' && songKey(e, k, mod)) { e.preventDefault(); return; }
  }
  if (mod || e.altKey) return;
  if (pads && k.length === 1 && padKeys.includes(k)) {
    e.preventDefault(); if (!e.repeat) pads.key(k); return;
  }
  if (e.code === 'Space') {
    e.preventDefault();
    if (document.activeElement && document.activeElement.tagName === 'BUTTON') document.activeElement.blur();
    if (!e.repeat) togglePlay();
    return;
  }
  if (e.key === '?') { openHelp(); return; }
  if (e.repeat) return;
  if (k === '-') { UI.oct = Math.max(-3, UI.oct - 1); toast('Keyboard octave: C' + (3 + UI.oct)); return; }
  if (k === '=') { UI.oct = Math.min(3, UI.oct + 1); toast('Keyboard octave: C' + (3 + UI.oct)); return; }
  if (k in KB) { const ch = selCh(); if (!ch) return; e.preventDefault(); noteOn('kb' + k, ch, clamp(48 + UI.oct * 12 + KB[k], 0, 127)); }
}
function onKeyUp(e) { const k = e.key.toLowerCase(); if (pads) noteOff('padKey' + k); if (k in KB) noteOff('kb' + k); }

/* ---------- startup ---------- */
function onResize() {
  const n = innerWidth < 640;
  if (n !== UI.narrow) { UI.narrow = n; if (UI.view === 'rack') renderRack(); }
  else if (UI.view === 'rack') layoutRack();
}
function buildStatic() {
  $('#btnPlay').onclick = togglePlay;
  $$('#modeSeg button').forEach(b => { b.onclick = () => setMode(b.dataset.mode); });
  const bpm = $('#bpm');
  bpm.onchange = () => { const v = Math.round(clamp(+bpm.value || P.bpm, 40, 260)); if (v !== P.bpm) { pushUndo(); P.bpm = v; if (E) E.updFx(); markDirty(); } bpm.value = P.bpm; };
  bpm.onkeydown = e => { if (e.key === 'Enter') bpm.blur(); };
  $('#btnMetro').innerHTML = ICON.metro;
  $('#btnMetro').onclick = () => { UI.metro = !UI.metro; renderTransport(); markDirty(true); };
  $('#btnRec').innerHTML = ICON.rec;
  $('#btnRec').onclick = () => {
    UI.rec = !UI.rec; renderTransport();
    if (UI.rec) toast(TOUCH ? 'Record is on: press play in Pattern mode and tap the piano roll keys' : 'Record is on: press play in Pattern mode and play your keyboard or MIDI keys', null, 4000);
  };
  $('#btnUndo').innerHTML = ICON.undo; $('#btnUndo').onclick = undo;
  $('#btnRedo').innerHTML = ICON.redo; $('#btnRedo').onclick = redo;
  $('#btnFull').innerHTML = ICON.full; $('#btnFull').onclick = toggleFullscreen;
  $('#btnMenu').innerHTML = ICON.menu; $('#btnMenu').onclick = openMenu;
  $$('.tab').forEach(t => { t.onclick = () => showView(t.dataset.view); });
  $('#patName').onclick = openPatterns; $('#songBrush').onclick = openPatterns;
  $('#patPrev').onclick = () => stepPattern(-1); $('#patNext').onclick = () => stepPattern(1);
  UI.swingKnob = knob({ label: 'Swing', small: true, min: 0, max: 1, value: P.swing, def: 0, fmt: pctFmt, onStart: () => pushUndo('swing'), onChange: v => { P.swing = v; markDirty(); } });
  $('#swingSlot').append(UI.swingKnob);
  $('#rackAdd').onclick = openAddChannel;
  $('#rackClear').onclick = () => {
    const pat = curPat(); if (!Object.keys(pat.notes).length) return;
    pushUndo(); pat.notes = {}; renderRack(); prView.req(); songView.req(); markDirty();
    toast('Cleared ' + pat.name, { label: 'Undo', fn: undo });
  };
  prView = new CanvasView($('#prScroll'), drawPR); bindGestures(prView, prH); bindWheelZoom(prView, prZoom);
  $('#prCh').onchange = e => selectChannel(e.target.value);
  $('#prSnap').value = String(PR.snap);
  $('#prSnap').onchange = e => { PR.snap = +e.target.value; PR.len = Math.max(PR.snap, PR.snap * Math.round(PR.len / PR.snap)); };
  $('#prIn').onclick = () => prZoom(1.25); $('#prOut').onclick = () => prZoom(0.8);
  $('#prClear').onclick = () => { const ch = selCh(); if (ch) clearChannelNotes(ch); };
  $('#prHint').textContent = TOUCH ? 'Tap to add or delete; hold a note to move it, hold its end to resize' : 'Click to add, drag to move, Ctrl-drag to select, right-click to delete, Ctrl+wheel to zoom';
  songView = new CanvasView($('#songScroll'), drawSong); bindGestures(songView, svH); bindWheelZoom(songView, songZoom);
  songView.cv.addEventListener('dblclick', e => {
    if (UI.lastPT !== 'mouse') return;
    const i = svHit(songView.pt(e), false);
    if (i.target) { selectPattern(i.target.pat); showView('rack'); }
  });
  $('#songIn').onclick = () => songZoom(1.25); $('#songOut').onclick = () => songZoom(0.8);
  $('#songTrack').onclick = addTrack;
  $('#songHint').textContent = TOUCH ? 'Tap to place or remove the pattern; hold a clip to move or stretch it' : 'Click to place, drag to move, double-click to open, right-click to delete';
  $('#sheetClose').onclick = closeSheet; $('#sheetBack').onclick = closeSheet;
  $('#fileOpen').onchange = e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) openProjectFile(f); };
  $('#fileSample').onchange = e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) loadSampleFile(f); };
  for (const ev of ['pointerdown', 'keydown', 'touchend']) document.addEventListener(ev, unlockAudio, { capture: true, passive: true });
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('keyup', onKeyUp);
  document.addEventListener('fullscreenchange', () => { $('#btnFull').innerHTML = document.fullscreenElement ? ICON.unfull : ICON.full; });
  window.addEventListener('blur', allLiveOff);
  window.addEventListener('resize', debounce(onResize, 120));
  document.addEventListener('visibilitychange', () => { if (document.hidden) { allLiveOff(); saveLocal(); } });
  window.addEventListener('pagehide', saveLocal);
}
function start(hot) {
  let st = hot && hot.P ? hot : loadLocal(), ok = false;
  if (st && st.P) { try { P = normalize(st.P); LOCAL.t = +st.t || 0; ok = true; } catch (e) { ok = false; } }
  if (!ok) { P = normalize(demoProject()); LOCAL.t = 0; st = null; }
  const u = (st && st.ui) || {};
  UI.mode = u.mode === 'pat' || u.mode === 'song' ? u.mode : 'song';
  UI.view = ['rack', 'piano', 'song', 'mixer'].includes(u.view) ? u.view : 'song';
  UI.metro = !!u.metro;
  UI.pat = P.patterns.some(p => p.id === u.pat) ? u.pat : P.patterns[0].id;
  UI.sel = P.channels.some(c => c.id === u.sel) ? u.sel : P.channels[0] ? P.channels[0].id : null;
  UI.narrow = innerWidth < 640;
  buildStatic();
  showView(UI.view);
  renderAll();
  UI.booted = true;
  requestAnimationFrame(frame);
  LOCAL.loading = true;
  Promise.resolve(loadSamplesLocal()).finally(() => {
    LOCAL.loading = false;
    if (missingSamples() || LOCAL.edited) saveLocal();
  });
  capsInit();
  extrasInit();
  const hotApi = window.claude && window.claude.hot;
  if (hotApi && typeof hotApi.snapshot === 'function') hotApi.snapshot(() => ({ t: LOCAL.t, P, ui: uiState() }));
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { prView.req(); songView.req(); });
  if (!ok) setTimeout(() => { if (!Seq.playing) toast('Press play to hear the demo song, Neon Drive', null, 4500); }, 700);
  // a small handle for tests, scripts and mods
  window.DAWG = { version: VERSION, get project() { return P; }, get ui() { return UI; }, renderOffline: (mode, patId, onProgress) => renderOffline(P, mode || 'song', patId || UI.pat, onProgress), play, stop, encodeWav, zipStore, midiMessage: bytes => onMidi({ data: bytes }), selectedNotes: () => PR.sel.size,
    core: { state: () => (E ? E.core.state : 'off'), why: () => (E ? E.core.why : ''), stats: () => (E ? E.core.stats() : Promise.resolve(null)), status: ch => (E ? E.core.status(ch) : 'off'), sync: () => E && E.core.sync(P.channels) },
    // for test/engine_test.py
    lib: { normalize, blankProject, forEachNote, songEndStep, Engine, triggerNote, coreNode, coreParams, coreLoad } };
}
