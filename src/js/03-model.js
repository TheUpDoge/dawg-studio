/* =====================================================================
   PROJECT MODEL
   P = { name, bpm, swing, channels[], patterns[], song{tracks[],clips[]}, mixer[], fx{} }
   A pattern holds notes per channel: {s: start step, l: length in steps, p: MIDI pitch, v: velocity}.
   Step-sequencer steps are just 1-step notes on the channel's root note.
   ===================================================================== */
const NUM_INS = 8;
const FX_DEF = { rvSize: 0.45, rvTone: 6500, rvRet: 0.8, dlTime: 0.75, dlFb: 0.35, dlTone: 4200, dlRet: 0.7 };
const INS_DEF = { freq: 1100, q: 0.8, lane: null, name: '', vol: 0.8, pan: 0, mute: false, solo: false, lo: 0, mid: 0, hi: 0, drive: 0, rev: 0, dly: 0, pump: 0 };
let colorIdx = 0;

function defParams(type) { const o = {}; for (const p of INST[type].params) o[p.k] = p.def; return o; }
function newChannel(type, o = {}) {
  const d = INST[type];
  const ch = {
    id: uid(), name: o.name || d.label, type, color: o.color || COLORS[colorIdx++ % COLORS.length],
    vol: o.vol != null ? o.vol : 0.8, pan: 0, mute: false, solo: false, mixer: o.mixer || 0,
    root: o.root != null ? o.root : d.root, sc: o.sc != null ? o.sc : !!d.sc, choke: d.choke || 0,
    preset: o.preset || null, sample: o.sample || null, params: defParams(type),
    engine: type === 'synth' && o.engine === 'wasm' ? 'wasm' : 'webaudio' // which engine plays it (WASM: synths, beta)
  };
  if (o.preset && SYNTH_PRESETS[o.preset]) Object.assign(ch.params, SYNTH_PRESETS[o.preset]);
  if (o.params) Object.assign(ch.params, o.params);
  if (type === 'sampler' && !ch.sample) ch.sample = 'builtin:stab';
  return ch;
}
function nextPatNum(P) { const names = new Set(P.patterns.map(p => p.name)); let n = 1; while (names.has('Pattern ' + n)) n++; return n; }
function newPattern(P, len = 16) { const n = nextPatNum(P); return { id: uid(), name: 'Pattern ' + n, len, color: COLORS[(n - 1) % COLORS.length], notes: {} }; }
function baseProject() {
  const P = { app: 'dawg', version: 1, name: 'Untitled', bpm: 120, swing: 0, channels: [], patterns: [], song: { tracks: [], clips: [] }, mixer: [{ name: 'Master', vol: 1, glue: 0.35 }], fx: Object.assign({}, FX_DEF) };
  for (let i = 1; i <= NUM_INS; i++) P.mixer.push(Object.assign({}, INS_DEF, { name: 'Insert ' + i }));
  for (let i = 0; i < 8; i++) P.song.tracks.push({ name: 'Track ' + (i + 1), mute: false });
  return P;
}
function blankProject() {
  colorIdx = 0;
  const P = baseProject();
  const add = (type, mixer, o = {}) => { const ch = newChannel(type, Object.assign({}, o, { mixer })); P.channels.push(ch); P.mixer[mixer].name = ch.name; return ch; };
  add('kick', 1); add('clap', 2); add('hat', 3); add('snare', 4); add('synth', 5, { name: 'Lead', preset: 'Neon Lead' });
  P.patterns.push(newPattern(P, 16));
  return P;
}

// Demo song "Neon Drive": A minor, Am-F-C-G, 108 BPM, 28 bars.
function demoProject() {
  colorIdx = 0;
  const P = baseProject();
  P.name = 'Neon Drive'; P.bpm = 108;
  const C = (type, name, mixer, o = {}) => { const ch = newChannel(type, Object.assign({ name, mixer }, o)); P.channels.push(ch); return ch; };
  const kick = C('kick', 'Kick', 1, { color: '#ff3d8b' });
  const snare = C('snare', 'Snare', 2, { color: '#5ef2d6', vol: 0.9 });
  const clap = C('clap', 'Clap', 2, { color: '#4fa3ff', vol: 0.8 });
  const hat = C('hat', 'Hat', 3, { color: '#ffc145', vol: 0.8 });
  const ohat = C('ohat', 'Open hat', 3, { color: '#ff7a3d', vol: 0.7 });
  const bass = C('synth', 'Bass', 4, { color: '#8a5cff', preset: 'Saw Bass', root: 45 });
  const pad = C('synth', 'Pad', 5, { color: '#46e38a', preset: 'Dream Pad', vol: 0.8 });
  const lead = C('synth', 'Lead', 6, { color: '#ff6bd6', preset: 'Neon Lead', vol: 0.85 });
  const arp = C('synth', 'Arp', 7, { color: '#c6f04a', preset: 'Glass Pluck', vol: 0.75 });
  const M = P.mixer;
  Object.assign(M[1], { name: 'Kick' });
  Object.assign(M[2], { name: 'Snare', rev: 0.4, hi: 1.5 });
  Object.assign(M[3], { name: 'Hats', rev: 0.08, hi: 2, lo: -6, pan: 0.15 });
  Object.assign(M[4], { name: 'Bass', pump: 0.45, drive: 0.12 });
  Object.assign(M[5], { name: 'Pad', pump: 0.65, rev: 0.45, lo: -4 });
  Object.assign(M[6], { name: 'Lead', dly: 0.35, rev: 0.25 });
  Object.assign(M[7], { name: 'Arp', dly: 0.45, rev: 0.2, pump: 0.3, pan: -0.2, lo: -6 });
  const pat = (name, len, color) => { const p = { id: uid(), name, len, color, notes: {} }; P.patterns.push(p); return p; };
  const add = (p, ch, s, pitch, l = 1, v = 0.8) => (p.notes[ch.id] || (p.notes[ch.id] = [])).push({ s, l, p: pitch, v });

  const beat = pat('Beat', 16, '#ff3d8b');
  for (const s of [0, 4, 8, 12]) add(beat, kick, s, kick.root, 1, 0.95);
  for (const s of [4, 12]) { add(beat, snare, s, snare.root, 1, 0.9); add(beat, clap, s, clap.root, 1, 0.75); }
  for (const [s, v] of [[0, 0.45], [2, 0.85], [4, 0.45], [6, 0.85], [7, 0.3], [8, 0.45], [10, 0.85], [12, 0.45], [13, 0.3]]) add(beat, hat, s, hat.root, 1, v);
  add(beat, ohat, 14, ohat.root, 1, 0.6);

  const prog = [
    { b: 33, pad: [57, 60, 64], arp: [64, 69, 72, 76] }, // Am
    { b: 29, pad: [57, 60, 65], arp: [65, 69, 72, 77] }, // F
    { b: 36, pad: [55, 60, 64], arp: [64, 67, 72, 76] }, // C
    { b: 31, pad: [55, 59, 62], arp: [62, 67, 71, 74] }  // G
  ];
  const bassP = pat('Bassline', 64, '#8a5cff'), padP = pat('Chords', 64, '#46e38a'), leadP = pat('Melody', 64, '#ff6bd6'), arpP = pat('Arp', 64, '#c6f04a');
  const seq = [0, 1, 2, 3, 2, 1];
  prog.forEach((c, i) => {
    const o = i * 16;
    for (let k = 0; k < 8; k++) add(bassP, bass, o + k * 2, c.b + (k % 2 ? 12 : 0), 1.5, k % 2 ? 0.7 : 0.9);
    for (const n of c.pad) add(padP, pad, o, n, 16, 0.75);
    for (let k = 0; k < 16; k++) add(arpP, arp, o + k, c.arp[seq[(o + k) % 6]], 1, k % 2 ? 0.6 : 0.85);
  });
  const mel = [[0, 76, 3], [3, 74, 1], [4, 72, 2], [6, 74, 2], [8, 76, 4], [12, 69, 4],
    [16, 72, 3], [19, 74, 1], [20, 72, 2], [22, 69, 2], [24, 72, 6],
    [32, 76, 3], [35, 74, 1], [36, 72, 2], [38, 74, 2], [40, 76, 2], [42, 79, 2], [44, 76, 4],
    [48, 74, 4], [52, 71, 2], [54, 67, 2], [56, 71, 2], [58, 74, 2], [60, 76, 4]];
  for (const [s, p, l] of mel) add(leadP, lead, s, p, l, 0.85);

  ['Beat', 'Bass', 'Chords', 'Melody', 'Arp'].forEach((n, i) => { P.song.tracks[i].name = n; });
  const clip = (p, track, start, len = 4) => P.song.clips.push({ id: uid(), pat: p.id, track, start, len });
  for (let b = 0; b < 28; b += 4) clip(padP, 2, b);
  for (const b of [0, 4, 16, 24]) clip(arpP, 4, b);
  for (const b of [4, 8, 12, 20, 24]) { clip(beat, 0, b); clip(bassP, 1, b); }
  for (const b of [8, 12, 16, 20, 24]) clip(leadP, 3, b);
  return P;
}

// Repairs anything loaded from storage or a file, so the app never trusts its input.
function normalize(P) {
  if (!P || typeof P !== 'object' || Array.isArray(P)) throw new Error('Not a DAWG project');
  const num = (v, d, a, b) => { v = +v; return isFinite(v) ? clamp(v, a, b) : d; };
  const color = (c, d) => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : d);
  P.app = 'dawg'; P.version = 1;
  P.name = String(P.name || 'Untitled').slice(0, 60);
  P.bpm = Math.round(num(P.bpm, 120, 40, 260));
  P.swing = num(P.swing, 0, 0, 1);
  P.channels = (Array.isArray(P.channels) ? P.channels : []).filter(c => c && typeof c === 'object' && INST[c.type]);
  const seen = new Set();
  for (const c of P.channels) {
    const d = INST[c.type];
    c.id = String(c.id || uid()); if (seen.has(c.id)) c.id = uid(); seen.add(c.id);
    c.name = String(c.name || d.label).slice(0, 40);
    c.color = color(c.color, COLORS[0]);
    c.vol = num(c.vol, 0.8, 0, 1.5); c.pan = num(c.pan, 0, -1, 1); c.mute = !!c.mute; c.solo = !!c.solo;
    c.mixer = Math.round(num(c.mixer, 0, 0, NUM_INS)); c.root = Math.round(num(c.root, d.root, 0, 127));
    c.sc = !!c.sc; c.choke = Math.round(num(c.choke, d.choke || 0, 0, 4));
    c.preset = typeof c.preset === 'string' && SYNTH_PRESETS[c.preset] ? c.preset : null;
    const pp = defParams(c.type), src = c.params && typeof c.params === 'object' ? c.params : {};
    for (const p of d.params) { if (p.type === 'select') { if (p.options.includes(src[p.k])) pp[p.k] = src[p.k]; } else pp[p.k] = num(src[p.k], p.def, p.min, p.max); }
    if (c.type === 'sampler') pp.end = Math.max(pp.start + 0.001, pp.end);
    c.params = pp;
    c.sample = c.type === 'sampler' ? (typeof c.sample === 'string' && c.sample ? c.sample.slice(0, 60) : 'builtin:stab') : null;
    c.engine = c.type === 'synth' && c.engine === 'wasm' ? 'wasm' : 'webaudio'; // 0.2 files have none: Web Audio
  }
  P.patterns = (Array.isArray(P.patterns) ? P.patterns : []).filter(p => p && typeof p === 'object');
  if (!P.patterns.length) P.patterns.push({ id: uid(), name: 'Pattern 1', len: 16, color: COLORS[0], notes: {} });
  const chIds = new Set(P.channels.map(c => c.id)), pSeen = new Set();
  for (const p of P.patterns) {
    p.id = String(p.id || uid()); if (pSeen.has(p.id)) p.id = uid(); pSeen.add(p.id);
    p.name = String(p.name || 'Pattern').slice(0, 40);
    p.len = [16, 32, 48, 64].includes(+p.len) ? +p.len : 16;
    p.color = color(p.color, COLORS[1]);
    const src = p.notes && typeof p.notes === 'object' ? p.notes : {};
    p.notes = {};
    for (const k in src) {
      if (!chIds.has(k) || !Array.isArray(src[k])) continue;
      const arr = src[k].filter(n => n && isFinite(n.s) && isFinite(n.p)).map(n => ({ s: clamp(+n.s, 0, 63.75), l: num(n.l, 1, 0.25, 64), p: Math.round(clamp(+n.p, 0, 127)), v: num(n.v, 0.8, 0.05, 1) }));
      if (arr.length) p.notes[k] = arr.slice(0, 4096);
    }
  }
  const S = P.song && typeof P.song === 'object' ? P.song : {};
  P.song = { tracks: (Array.isArray(S.tracks) ? S.tracks : []).slice(0, 32).map((t, i) => ({ name: String((t && t.name) || 'Track ' + (i + 1)).slice(0, 30), mute: !!(t && t.mute) })), clips: [] };
  while (P.song.tracks.length < 8) P.song.tracks.push({ name: 'Track ' + (P.song.tracks.length + 1), mute: false });
  const patIds = new Set(P.patterns.map(p => p.id));
  for (const c of Array.isArray(S.clips) ? S.clips : []) {
    if (!c || !patIds.has(c.pat)) continue;
    const track = Math.round(+c.track);
    if (!(track >= 0 && track < P.song.tracks.length)) continue;
    P.song.clips.push({ id: String(c.id || uid()), pat: c.pat, track, start: Math.round(num(c.start, 0, 0, 999)), len: Math.round(num(c.len, 1, 1, 256)) });
  }
  const M = Array.isArray(P.mixer) ? P.mixer : [], m0 = M[0] || {};
  const mixer = [{ name: 'Master', vol: num(m0.vol, 1, 0, 1.25), glue: num(m0.glue, 0.35, 0, 1) }];
  for (let i = 1; i <= NUM_INS; i++) {
    const m = M[i] || {};
    mixer.push({ name: String(m.name || 'Insert ' + i).slice(0, 20), vol: num(m.vol, 0.8, 0, 1.25), pan: num(m.pan, 0, -1, 1), mute: !!m.mute, solo: !!m.solo,
      freq: num(m.freq, 1100, 40, 16000), q: num(m.q, 0.8, 0.2, 12),
      lane: Array.isArray(m.lane) ? Array.from({ length: 16 }, (_, j) => num(m.lane[j], 1, 0, 1)) : null,
      lo: num(m.lo, 0, -12, 12), mid: num(m.mid, 0, -12, 12), hi: num(m.hi, 0, -12, 12), drive: num(m.drive, 0, 0, 1), rev: num(m.rev, 0, 0, 1), dly: num(m.dly, 0, 0, 1), pump: num(m.pump, 0, 0, 1) });
  }
  P.mixer = mixer;
  const routes = {};
  for (let n = 0; n < 128; n++) if (chIds.has(P.padMap?.[n])) routes[n] = P.padMap[n];
  P.padMap = routes;
  for (let i = 1; i <= NUM_INS; i++) {
    const bars = M[i]?.bars;
    if (!bars) continue;
    const out = {};
    for (const k of Object.keys(bars)) {
      if (!/^(0|[1-9][0-9]{0,3})$/.test(k) || +k >= 1255 || !Array.isArray(bars[k])) continue;
      out[k] = Array.from({ length: 16 }, (_, j) => num(bars[k][j], 1, 0, 1));
    }
    mixer[i].bars = out;
  }
  const F = P.fx && typeof P.fx === 'object' ? P.fx : {};
  P.fx = { rvSize: num(F.rvSize, FX_DEF.rvSize, 0, 1), rvTone: num(F.rvTone, FX_DEF.rvTone, 800, 16000), rvRet: num(F.rvRet, FX_DEF.rvRet, 0, 1.25),
    dlTime: [0.25, 0.5, 0.75, 1, 1.5].includes(+F.dlTime) ? +F.dlTime : FX_DEF.dlTime, dlFb: num(F.dlFb, FX_DEF.dlFb, 0, 0.9),
    dlTone: num(F.dlTone, FX_DEF.dlTone, 800, 16000), dlRet: num(F.dlRet, FX_DEF.dlRet, 0, 1.25) };
  return P;
}

/* ---------- lookups ---------- */
const curPat = () => P.patterns.find(p => p.id === UI.pat) || P.patterns[0];
const selCh = () => P.channels.find(c => c.id === UI.sel) || P.channels[0] || null;
const chById = id => P.channels.find(c => c.id === id);
const patBars = p => Math.ceil(p.len / 16);
function isStepMode(pat, ch) {
  const a = pat.notes[ch.id];
  if (!a || !a.length) return true;
  for (const n of a) if (n.p !== ch.root || Math.abs(n.l - 1) > 1e-6 || Math.abs(n.s - Math.round(n.s)) > 1e-6) return false;
  return true;
}
