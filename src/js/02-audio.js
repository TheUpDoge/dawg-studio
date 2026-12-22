/* =====================================================================
   AUDIO: instruments, mixer graph, effects, scheduling, offline render
   Every sound is synthesised live with the Web Audio API.
   ===================================================================== */
const WAVES = ['saw', 'square', 'triangle', 'sine', 'pulse25', 'pulse12'];
const par = (k, label, min, max, def, o) => Object.assign({ k, label, min, max, def }, o || {});
const opt = (k, label, options, def) => ({ k, label, type: 'select', options, def });

function makeNoise(ctx) {
  const n = ctx.sampleRate * 2, b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  return b;
}
// Procedural stereo room: decaying noise that darkens as it fades.
function makeIR(ctx, secs) {
  const sr = ctx.sampleRate, n = Math.max(1, Math.floor(sr * secs)), b = ctx.createBuffer(2, n, sr);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c); let lp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / n, k = 0.9 - 0.75 * t;
      lp += (Math.random() * 2 - 1 - lp) * k;
      d[i] = lp * Math.pow(1 - t, 2.4);
    }
  }
  return b;
}
// Soft clipper. norm: full-scale input stays at full scale (instrument drive);
// otherwise loud parts are pulled down so a mixer insert keeps its level.
function driveCurve(a, norm) {
  const n = 2048, c = new Float32Array(n), pre = 1 + a * 8, div = norm ? Math.tanh(pre) : Math.pow(pre, 0.7);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(pre * x) / div; }
  return c;
}
function pulseWave(ctx, duty) {
  const N = 48, re = new Float32Array(N), im = new Float32Array(N);
  for (let n = 1; n < N; n++) {
    re[n] = (2 / (n * Math.PI)) * Math.sin(2 * Math.PI * n * duty);
    im[n] = (2 / (n * Math.PI)) * (1 - Math.cos(2 * Math.PI * n * duty));
  }
  return ctx.createPeriodicWave(re, im);
}
const mkPanner = c => (c.createStereoPanner ? c.createStereoPanner() : c.createGain());
const pf = (p, root) => Math.pow(2, (p - root) / 12);

/* ---------- envelopes ---------- */
function envAt(dt, A, D, S, pk) {
  if (dt <= 0) return 0;
  if (dt < A) return (pk * dt) / A;
  return pk * S + (pk - pk * S) * Math.exp(-(dt - A) / (D / 4));
}
// Whole note with a known length (sequenced notes).
function adsrNote(g, t, dur, A, D, S, R, pk) {
  g.setValueAtTime(0, t);
  if (dur <= A) g.linearRampToValueAtTime((pk * dur) / A, t + dur);
  else {
    g.linearRampToValueAtTime(pk, t + A);
    g.setTargetAtTime(pk * S, t + A, D / 4);
    g.setValueAtTime(envAt(dur, A, D, S, pk), t + dur);
  }
  g.setTargetAtTime(0, t + dur, R / 4);
  return t + dur + R * 1.5 + 0.05;
}
// Held note (keyboard / piano keys): attack now, release later.
function adsrStart(g, t, A, D, S, pk) {
  g.setValueAtTime(0, t);
  g.linearRampToValueAtTime(pk, t + A);
  g.setTargetAtTime(pk * S, t + A, D / 4);
}
function adsrRelease(g, t0, tr, A, D, S, R, pk) {
  tr = Math.max(tr, t0);
  if (typeof g.cancelAndHoldAtTime === 'function') g.cancelAndHoldAtTime(tr);
  else { const v = envAt(tr - t0, A, D, S, pk); g.cancelScheduledValues(tr); g.setValueAtTime(v, tr); }
  g.setTargetAtTime(0, tr, R / 4);
  return tr + R * 1.5 + 0.05;
}

// A voice: sources that stop together, an output gain for quick kills,
// and an optional release function for held notes.
function mkVoice(E, vca, srcs, end, rel) {
  const v = {
    vca, done: false,
    kill(t) {
      if (v.done) return;
      v.done = true;
      try { vca.gain.setTargetAtTime(0, t, 0.008); } catch (e) {}
      for (const s of srcs) { try { s.stop(t + 0.08); } catch (e) {} }
      E.voices.delete(v);
    },
    release(t) {
      if (!rel || v.done) return;
      const e2 = rel(t); rel = null;
      for (const s of srcs) { try { s.stop(e2); } catch (e) {} }
    }
  };
  if (end != null) for (const s of srcs) { try { s.stop(end); } catch (e) {} }
  if (srcs.length) {
    if (E.live) E.voices.add(v);
    srcs[0].onended = () => { v.done = true; E.voices.delete(v); try { vca.disconnect(); } catch (e) {} };
  }
  return v;
}
function voiceOut(E, ch) { const vca = E.ctx.createGain(); vca.connect(E.chIn(ch)); return vca; }
function noiseSrc(E, t) { const n = E.ctx.createBufferSource(); n.buffer = E.noise; n.start(t, Math.random() * 1.5); return n; }
function filt(c, type, f, q) { const b = c.createBiquadFilter(); b.type = type; b.frequency.value = f; if (q != null) b.Q.value = q; return b; }

/* ---------- drum machines ---------- */
function playKick(E, ch, p, vel, t) {
  const c = E.ctx, P = ch.params, vca = voiceOut(E, ch);
  const f0 = P.tune * pf(p, ch.root), o = c.createOscillator(), g = c.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(Math.min(f0 * P.punch, 12000), t);
  o.frequency.exponentialRampToValueAtTime(f0, t + P.sweep);
  const pk = vel * P.level;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(pk, t + 0.002);
  g.gain.setTargetAtTime(0, t + 0.002, P.decay / 4.5);
  let src = o;
  if (P.drive > 0.01) { const ws = c.createWaveShaper(); ws.curve = E.curve(Math.round(P.drive * 20) / 20, true); o.connect(ws); src = ws; }
  src.connect(g); g.connect(vca);
  o.start(t);
  const srcs = [o];
  if (P.click > 0.01) {
    const n = noiseSrc(E, t), hp = filt(c, 'highpass', 2500), ng = c.createGain();
    ng.gain.setValueAtTime(P.click * vel * 0.5, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.012);
    n.connect(hp); hp.connect(ng); ng.connect(vca); srcs.push(n);
  }
  return mkVoice(E, vca, srcs, t + P.decay * 1.3 + 0.06);
}
function playSnare(E, ch, p, vel, t) {
  const c = E.ctx, P = ch.params, k = pf(p, ch.root), vca = voiceOut(E, ch);
  const o = c.createOscillator(), og = c.createGain();
  o.type = 'triangle';
  o.frequency.setValueAtTime(P.tune * 1.7 * k, t);
  o.frequency.exponentialRampToValueAtTime(P.tune * k, t + 0.035);
  og.gain.setValueAtTime(0, t);
  og.gain.linearRampToValueAtTime(vel * P.body, t + 0.001);
  og.gain.setTargetAtTime(0, t + 0.001, 0.025 + P.decay * 0.12);
  o.connect(og); og.connect(vca); o.start(t);
  const n = noiseSrc(E, t), hp = filt(c, 'highpass', 700), bp = filt(c, 'bandpass', Math.min(P.tone * k, 16000), 0.6), ng = c.createGain();
  ng.gain.setValueAtTime(0, t);
  ng.gain.linearRampToValueAtTime(vel * P.snappy, t + 0.001);
  ng.gain.setTargetAtTime(0, t + 0.001, P.decay / 4);
  n.connect(hp); hp.connect(bp); bp.connect(ng); ng.connect(vca);
  return mkVoice(E, vca, [o, n], t + P.decay * 1.4 + 0.06);
}
function playClap(E, ch, p, vel, t) {
  const c = E.ctx, P = ch.params, k = pf(p, ch.root), vca = voiceOut(E, ch);
  const n = noiseSrc(E, t), hp = filt(c, 'highpass', 500), bp = filt(c, 'bandpass', P.tone * k, 1.2), g = c.createGain();
  const a = vel * P.level * 1.6, sp = P.spread;
  for (let i = 0; i < 3; i++) { const ti = t + i * sp; g.gain.setValueAtTime(a, ti); g.gain.setTargetAtTime(0, ti, 0.003); }
  const tf = t + 3 * sp;
  g.gain.setValueAtTime(a * 0.9, tf);
  g.gain.setTargetAtTime(0, tf, P.decay / 4);
  n.connect(hp); hp.connect(bp); bp.connect(g); g.connect(vca);
  return mkVoice(E, vca, [n], tf + P.decay * 1.4 + 0.06);
}
const HAT_F = [205.3, 304.4, 369.6, 522.7, 540, 800];
// Six detuned square waves (the classic analog hi-hat recipe), rendered once per engine
// into a looping buffer so each hit costs one source instead of six oscillators.
function makeMetal(ctx) {
  const sr = ctx.sampleRate, n = Math.floor(sr * 3), b = ctx.createBuffer(1, n, sr), d = b.getChannelData(0), ph = HAT_F.map(() => Math.random());
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = 0; k < 6; k++) { ph[k] += HAT_F[k] / sr; if (ph[k] >= 1) ph[k] -= 1; s += ph[k] < 0.5 ? 1 : -1; }
    d[i] = s / 6;
  }
  return b;
}
function playHat(E, ch, p, vel, t) {
  const c = E.ctx, P = ch.params, k = pf(p, ch.root) * P.tune, vca = voiceOut(E, ch);
  const m = c.createBufferSource(), mix = c.createGain(), srcs = [m];
  m.buffer = E.metal; m.loop = true; m.playbackRate.value = k;
  mix.gain.value = P.metal * 2;
  m.connect(mix); m.start(t, Math.random() * 2);
  const n = noiseSrc(E, t), ng = c.createGain();
  ng.gain.value = (1 - P.metal) * 1.2 + 0.15; n.connect(ng); srcs.push(n);
  const bp = filt(c, 'bandpass', 10000, 0.7), hp = filt(c, 'highpass', P.tone), g = c.createGain();
  mix.connect(bp); ng.connect(bp); bp.connect(hp); hp.connect(g); g.connect(vca);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vel * P.level, t + 0.001);
  g.gain.setTargetAtTime(0, t + 0.001, P.decay / 4);
  const v = mkVoice(E, vca, srcs, t + P.decay * 1.4 + 0.05);
  E.choke(ch.choke, v, t);
  return v;
}
function playTom(E, ch, p, vel, t) {
  const c = E.ctx, P = ch.params, f = P.tune * pf(p, ch.root), vca = voiceOut(E, ch);
  const o = c.createOscillator(), g = c.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(f * 1.8, t);
  o.frequency.exponentialRampToValueAtTime(f, t + 0.06);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vel * P.level, t + 0.002);
  g.gain.setTargetAtTime(0, t + 0.002, P.decay / 4);
  o.connect(g); g.connect(vca); o.start(t);
  const n = noiseSrc(E, t), bp = filt(c, 'bandpass', Math.min(f * 6, 12000), 1), ng = c.createGain();
  ng.gain.setValueAtTime(vel * 0.25, t);
  ng.gain.setTargetAtTime(0, t, 0.012);
  n.connect(bp); bp.connect(ng); ng.connect(vca);
  return mkVoice(E, vca, [o, n], t + P.decay * 1.4 + 0.06);
}
function playCowbell(E, ch, p, vel, t) {
  const c = E.ctx, P = ch.params, k = pf(p, ch.root) * P.tune, vca = voiceOut(E, ch);
  const mix = c.createGain(), srcs = [];
  mix.gain.value = 0.5;
  for (const f of [540, 800]) { const o = c.createOscillator(); o.type = 'square'; o.frequency.value = f * k; o.connect(mix); o.start(t); srcs.push(o); }
  const bp = filt(c, 'bandpass', 1800 * k, 1), g = c.createGain(), a = vel * P.level;
  mix.connect(bp); bp.connect(g); g.connect(vca);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(a, t + 0.001);
  g.gain.setTargetAtTime(a * 0.3, t + 0.001, 0.012);
  g.gain.setTargetAtTime(0, t + 0.04, P.decay / 4);
  return mkVoice(E, vca, srcs, t + 0.04 + P.decay * 1.4 + 0.05);
}

/* ---------- subtractive synth: 2 oscillators + unison + sub, filter, ADSR ---------- */
function playSynth(E, ch, p, vel, t, dur) {
  const c = E.ctx, P = ch.params, vca = voiceOut(E, ch);
  const f = mtof(p + Math.round(P.oct) * 12), uni = clamp(Math.round(P.uni), 1, 4), two = P.wave2 !== 'off';
  const fl = c.createBiquadFilter();
  fl.type = P.ftype;
  fl.Q.value = P.ftype === 'bandpass' ? 0.6 + P.res : P.res;
  const cut = clamp(P.cutoff * Math.pow(2, (p - 60) / 24), 30, 18000);
  fl.frequency.setValueAtTime(clamp(cut * Math.pow(2, P.envAmt * 6), 30, 19000), t);
  fl.frequency.setTargetAtTime(cut, t, Math.max(0.005, P.fdecay / 3));
  const mix = c.createGain();
  mix.gain.value = 1 / (uni * (1 + (two ? P.mix : 0)) + P.sub);
  const srcs = [];
  for (let u = 0; u < uni; u++) {
    const det = uni === 1 ? 0 : ((u / (uni - 1)) * 2 - 1) * P.spread;
    const o1 = E.mkOsc(P.wave1, f, t, det); o1.connect(mix); srcs.push(o1);
    if (two) {
      const o2 = E.mkOsc(P.wave2, f * Math.pow(2, Math.round(P.semi2) / 12), t, det + P.detune), g2 = c.createGain();
      g2.gain.value = P.mix; o2.connect(g2); g2.connect(mix); srcs.push(o2);
    }
  }
  if (P.sub > 0.01) { const os = E.mkOsc('sine', f / 2, t, 0), gs = c.createGain(); gs.gain.value = P.sub; os.connect(gs); gs.connect(mix); srcs.push(os); }
  const env = c.createGain();
  mix.connect(fl); fl.connect(env); env.connect(vca);
  const pk = vel * P.gain, A = Math.max(0.003, P.attack), D = Math.max(0.01, P.decay), S = P.sustain, R = Math.max(0.01, P.release);
  for (const s of srcs) s.start(t);
  if (dur != null) return mkVoice(E, vca, srcs, adsrNote(env.gain, t, dur, A, D, S, R, pk));
  adsrStart(env.gain, t, A, D, S, pk);
  return mkVoice(E, vca, srcs, null, tr => adsrRelease(env.gain, t, tr, A, D, S, R, pk));
}

/* ---------- sampler ---------- */
const SAMPLES = new Map(); // id -> {name, b64, buffer}
let decodeCtxCache = null;
function decodeCtx() {
  if (AC) return AC;
  if (!decodeCtxCache) { const C = window.OfflineAudioContext || window.webkitOfflineAudioContext; decodeCtxCache = new C(1, 1, 44100); }
  return decodeCtxCache;
}
function makeStab() { // built-in sample: a detuned power-chord stab on C4
  const sr = 44100, len = Math.floor(sr * 1.1), b = decodeCtx().createBuffer(1, len, sr), d = b.getChannelData(0);
  const f0 = mtof(60), fr = [f0, f0 * 1.0055, f0 * 0.9947, f0 * 1.5, f0 * 2, f0 * 0.5], amp = [0.5, 0.4, 0.4, 0.35, 0.25, 0.3], ph = fr.map(() => Math.random());
  let lp = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr; let s = 0;
    for (let k = 0; k < fr.length; k++) { ph[k] += fr[k] / sr; if (ph[k] >= 1) ph[k] -= 1; s += (ph[k] * 2 - 1) * amp[k]; }
    lp += (s - lp) * (0.05 + 0.6 * Math.exp(-t * 6));
    d[i] = lp * Math.min(1, t * 400) * Math.exp(-t * 3.2) * 0.45;
  }
  return b;
}
function sampleBuffer(id) {
  if (!id) return null;
  let s = SAMPLES.get(id);
  if (!s && id === 'builtin:stab') { s = { name: 'Retro stab', builtin: true, buffer: makeStab() }; SAMPLES.set(id, s); }
  return s ? s.buffer : null;
}
const REV = new WeakMap();
function reversed(buf) {
  let r = REV.get(buf);
  if (!r) {
    r = decodeCtx().createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
    for (let c = 0; c < buf.numberOfChannels; c++) { const s = buf.getChannelData(c), d = r.getChannelData(c), n = s.length; for (let i = 0; i < n; i++) d[i] = s[n - 1 - i]; }
    REV.set(buf, r);
  }
  return r;
}
function playSampler(E, ch, p, vel, t, dur) {
  let buf = sampleBuffer(ch.sample);
  if (!buf) return null;
  const c = E.ctx, P = ch.params;
  if (P.reverse === 'on') buf = reversed(buf);
  const vca = voiceOut(E, ch), src = c.createBufferSource(), g = c.createGain();
  src.buffer = buf;
  const rate = Math.pow(2, (p - ch.root + Math.round(P.tune)) / 12);
  src.playbackRate.value = rate;
  src.connect(g); g.connect(vca);
  const pk = vel * P.gain, A = Math.max(0.002, P.attack), R = Math.max(0.01, P.release);
  const off = P.start * buf.duration;
  const span = (clamp(P.end, P.start + 0.001, 1) - P.start) * buf.duration;
  const natural = span / rate;
  src.start(t, off, span);
  if (P.mode === 'gate') {
    if (dur != null) return mkVoice(E, vca, [src], Math.min(adsrNote(g.gain, t, Math.min(dur, natural), A, 0.05, 1, R, pk), t + natural + 0.01));
    adsrStart(g.gain, t, A, 0.05, 1, pk);
    return mkVoice(E, vca, [src], null, tr => adsrRelease(g.gain, t, tr, A, 0.05, 1, R, pk));
  }
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(pk, t + Math.min(A, natural / 2));
  g.gain.setValueAtTime(pk, t + natural - Math.min(0.003, natural / 3));
  g.gain.linearRampToValueAtTime(0, t + natural);
  return mkVoice(E, vca, [src], t + natural + 0.01);
}

/* ---------- instrument catalogue ---------- */
const INST = {
  kick: { label: 'Kick', root: 60, sc: true, drum: true, play: playKick, params: [
    par('tune', 'Tune', 30, 110, 48, { unit: 'Hz', log: true }), par('punch', 'Punch', 1, 10, 5),
    par('sweep', 'Sweep', 0.01, 0.25, 0.055, { unit: 's', log: true }), par('decay', 'Decay', 0.05, 2, 0.5, { unit: 's', log: true }),
    par('click', 'Click', 0, 1, 0.35, { unit: '%' }), par('drive', 'Drive', 0, 1, 0.15, { unit: '%' }), par('level', 'Level', 0, 1.5, 0.7, { unit: '%' })] },
  snare: { label: 'Snare', root: 60, drum: true, play: playSnare, params: [
    par('tune', 'Tune', 100, 320, 185, { unit: 'Hz', log: true }), par('body', 'Body', 0, 1, 0.75, { unit: '%' }),
    par('snappy', 'Snappy', 0, 2, 1.4, { unit: '%' }), par('tone', 'Tone', 1000, 10000, 4200, { unit: 'Hz', log: true }),
    par('decay', 'Decay', 0.05, 1, 0.22, { unit: 's', log: true })] },
  clap: { label: 'Clap', root: 60, drum: true, play: playClap, params: [
    par('tone', 'Tone', 600, 4000, 1300, { unit: 'Hz', log: true }), par('spread', 'Spread', 0.004, 0.025, 0.011, { unit: 's' }),
    par('decay', 'Decay', 0.05, 1, 0.25, { unit: 's', log: true }), par('level', 'Level', 0, 2, 1.4, { unit: '%' })] },
  hat: { label: 'Hat', root: 60, drum: true, choke: 1, play: playHat, params: [
    par('tune', 'Tune', 0.5, 2, 1, { fmt: v => v.toFixed(2) + 'x' }), par('decay', 'Decay', 0.02, 0.4, 0.07, { unit: 's', log: true }),
    par('tone', 'Tone', 4000, 14000, 7500, { unit: 'Hz', log: true }), par('metal', 'Metal', 0, 1, 0.6, { unit: '%' }),
    par('level', 'Level', 0, 2.5, 1.5, { unit: '%' })] },
  ohat: { label: 'Open hat', root: 60, drum: true, choke: 1, play: playHat, params: [
    par('tune', 'Tune', 0.5, 2, 1, { fmt: v => v.toFixed(2) + 'x' }), par('decay', 'Decay', 0.05, 1.5, 0.45, { unit: 's', log: true }),
    par('tone', 'Tone', 4000, 14000, 7000, { unit: 'Hz', log: true }), par('metal', 'Metal', 0, 1, 0.6, { unit: '%' }),
    par('level', 'Level', 0, 2.5, 1.3, { unit: '%' })] },
  tom: { label: 'Tom', root: 60, drum: true, play: playTom, params: [
    par('tune', 'Tune', 50, 320, 120, { unit: 'Hz', log: true }), par('decay', 'Decay', 0.05, 1.5, 0.35, { unit: 's', log: true }),
    par('level', 'Level', 0, 1.5, 0.9, { unit: '%' })] },
  cowbell: { label: 'Cowbell', root: 60, drum: true, play: playCowbell, params: [
    par('tune', 'Tune', 0.5, 2, 1, { fmt: v => v.toFixed(2) + 'x' }), par('decay', 'Decay', 0.05, 1, 0.3, { unit: 's', log: true }),
    par('level', 'Level', 0, 1.5, 0.8, { unit: '%' })] },
  synth: { label: 'Synth', root: 60, play: playSynth, params: [
    opt('wave1', 'Osc 1', WAVES, 'saw'), opt('wave2', 'Osc 2', ['off', ...WAVES], 'square'),
    par('semi2', 'Osc 2 pitch', -24, 24, 0, { step: 1, unit: 'st', bi: true }), par('detune', 'Detune', 0, 50, 8, { unit: 'ct' }),
    par('mix', 'Osc 2 level', 0, 1, 0.5, { unit: '%' }), par('uni', 'Unison', 1, 4, 1, { step: 1 }),
    par('spread', 'Spread', 0, 50, 12, { unit: 'ct' }), par('sub', 'Sub', 0, 1, 0, { unit: '%' }),
    par('oct', 'Octave', -2, 2, 0, { step: 1, bi: true, fmt: v => (v > 0 ? '+' : '') + Math.round(v) }),
    opt('ftype', 'Filter', ['lowpass', 'highpass', 'bandpass'], 'lowpass'),
    par('cutoff', 'Cutoff', 40, 18000, 2400, { unit: 'Hz', log: true }), par('res', 'Resonance', 0, 20, 2),
    par('envAmt', 'Filter env', 0, 1, 0.35, { unit: '%' }), par('fdecay', 'Env decay', 0.01, 3, 0.3, { unit: 's', log: true }),
    par('attack', 'Attack', 0.002, 3, 0.005, { unit: 's', log: true }), par('decay', 'Decay', 0.01, 3, 0.3, { unit: 's', log: true }),
    par('sustain', 'Sustain', 0, 1, 0.7, { unit: '%' }), par('release', 'Release', 0.01, 5, 0.2, { unit: 's', log: true }),
    par('gain', 'Level', 0, 1, 0.5, { unit: '%' })] },
  sampler: { label: 'Sampler', root: 60, play: playSampler, params: [
    par('tune', 'Tune', -24, 24, 0, { step: 1, unit: 'st', bi: true }), par('start', 'Start', 0, 0.999, 0, { unit: '%' }), par('end', 'End', 0.001, 1, 1, { unit: '%' }),
    par('attack', 'Attack', 0.002, 2, 0.003, { unit: 's', log: true }), par('release', 'Release', 0.01, 3, 0.15, { unit: 's', log: true }),
    opt('mode', 'Mode', ['oneshot', 'gate'], 'oneshot'), opt('reverse', 'Reverse', ['off', 'on'], 'off'),
    par('gain', 'Level', 0, 1.5, 0.8, { unit: '%' })] }
};
const SYNTH_PRESETS = {
  'Neon Lead': { wave1: 'saw', wave2: 'square', semi2: 12, detune: 10, mix: 0.35, uni: 2, spread: 14, sub: 0, oct: 0, ftype: 'lowpass', cutoff: 2600, res: 3, envAmt: 0.35, fdecay: 0.35, attack: 0.008, decay: 0.4, sustain: 0.75, release: 0.28, gain: 0.5 },
  'Saw Bass': { wave1: 'saw', wave2: 'saw', semi2: 0, detune: 9, mix: 0.6, uni: 1, spread: 0, sub: 0.55, oct: 0, ftype: 'lowpass', cutoff: 300, res: 5, envAmt: 0.5, fdecay: 0.16, attack: 0.003, decay: 0.25, sustain: 0.55, release: 0.08, gain: 0.6 },
  'Dream Pad': { wave1: 'saw', wave2: 'saw', semi2: 0, detune: 16, mix: 0.8, uni: 3, spread: 24, sub: 0, oct: 0, ftype: 'lowpass', cutoff: 1500, res: 1, envAmt: 0.12, fdecay: 1.4, attack: 0.7, decay: 1.2, sustain: 0.85, release: 1.8, gain: 0.45 },
  'Glass Pluck': { wave1: 'pulse25', wave2: 'saw', semi2: 12, detune: 6, mix: 0.35, uni: 1, spread: 0, sub: 0, oct: 0, ftype: 'lowpass', cutoff: 850, res: 7, envAmt: 0.7, fdecay: 0.17, attack: 0.002, decay: 0.25, sustain: 0, release: 0.2, gain: 0.5 },
  'Brass Stab': { wave1: 'saw', wave2: 'saw', semi2: 0, detune: 12, mix: 0.7, uni: 2, spread: 10, sub: 0, oct: 0, ftype: 'lowpass', cutoff: 700, res: 2, envAmt: 0.6, fdecay: 0.32, attack: 0.03, decay: 0.45, sustain: 0.55, release: 0.22, gain: 0.4 },
  'Chip Square': { wave1: 'pulse12', wave2: 'off', semi2: 0, detune: 0, mix: 0, uni: 1, spread: 0, sub: 0, oct: 0, ftype: 'lowpass', cutoff: 12000, res: 0, envAmt: 0, fdecay: 0.1, attack: 0.002, decay: 0.1, sustain: 0.8, release: 0.05, gain: 0.35 },
  'Sub Bass': { wave1: 'sine', wave2: 'triangle', semi2: 12, detune: 0, mix: 0.15, uni: 1, spread: 0, sub: 0, oct: -1, ftype: 'lowpass', cutoff: 900, res: 0, envAmt: 0, fdecay: 0.2, attack: 0.005, decay: 0.3, sustain: 0.9, release: 0.12, gain: 0.7 },
  'Crystal Bell': { wave1: 'sine', wave2: 'triangle', semi2: 24, detune: 7, mix: 0.45, uni: 1, spread: 0, sub: 0, oct: 0, ftype: 'lowpass', cutoff: 9000, res: 0, envAmt: 0.2, fdecay: 0.5, attack: 0.002, decay: 1.4, sustain: 0, release: 1.2, gain: 0.45 },
  'Init': {}
};

/* ---------- engine: channel strips -> mixer inserts -> master, plus FX buses ---------- */
class Engine {
  constructor(ctx, live) {
    this.ctx = ctx; this.live = live;
    this.voices = new Set(); this.chN = new Map(); this.ins = [null]; this.chokes = {}; this.curves = new Map();
    this.noise = makeNoise(ctx);
    this.metal = makeMetal(ctx);
    this.waves = { pulse25: pulseWave(ctx, 0.25), pulse12: pulseWave(ctx, 0.125) };
    this.core = new CoreHost(this); // synth channels switched to the WASM engine
    const c = ctx;
    // master: fader -> glue compressor -> limiter
    this.mIn = c.createGain(); this.mFader = c.createGain();
    this.glue = c.createDynamicsCompressor();
    this.glue.ratio.value = 2.5; this.glue.knee.value = 10; this.glue.attack.value = 0.012; this.glue.release.value = 0.22; this.glue.threshold.value = -12;
    this.lim = c.createDynamicsCompressor();
    this.lim.threshold.value = -1.5; this.lim.knee.value = 0; this.lim.ratio.value = 20; this.lim.attack.value = 0.001; this.lim.release.value = 0.06;
    // last stage: a gentle safety clipper so nothing ever goes past full scale
    this.safe = c.createWaveShaper();
    const sc = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = (i / 1023) * 2 - 1, a = Math.abs(x); sc[i] = a <= 0.8 ? x : Math.sign(x) * (0.8 + 0.19 * Math.tanh((a - 0.8) / 0.19)); }
    this.safe.curve = sc;
    this.mIn.connect(this.mFader); this.mFader.connect(this.glue); this.glue.connect(this.lim); this.lim.connect(this.safe); this.safe.connect(c.destination);
    // reverb bus
    this.rvIn = c.createGain();
    const pre = c.createDelay(0.5); pre.delayTime.value = 0.018;
    this.rvHp = filt(c, 'highpass', 240); this.rvTone = filt(c, 'lowpass', 6500); this.rvOut = c.createGain(); this.conv = null;
    this.rvIn.connect(pre); pre.connect(this.rvHp); this.rvTone.connect(this.rvOut); this.rvOut.connect(this.mIn);
    // ping-pong delay bus
    this.dlIn = c.createGain();
    const dHp = filt(c, 'highpass', 300);
    this.dlTone = filt(c, 'lowpass', 4200);
    this.dL = c.createDelay(4); this.dR = c.createDelay(4); this.fbL = c.createGain(); this.fbR = c.createGain();
    const mg = c.createChannelMerger(2); this.dlOut = c.createGain();
    this.dlIn.connect(dHp); dHp.connect(this.dlTone); this.dlTone.connect(this.dL);
    this.dL.connect(mg, 0, 0); this.dR.connect(mg, 0, 1);
    this.dL.connect(this.fbL); this.fbL.connect(this.dR); this.dR.connect(this.fbR); this.fbR.connect(this.dL);
    mg.connect(this.dlOut); this.dlOut.connect(this.mIn);
    if (live) {
      this.an = c.createAnalyser(); this.an.fftSize = 1024; this.safe.connect(this.an);
      this.rvAn = c.createAnalyser(); this.rvAn.fftSize = 512; this.rvOut.connect(this.rvAn);
      this.dlAn = c.createAnalyser(); this.dlAn.fftSize = 512; this.dlOut.connect(this.dlAn);
    }
  }
  curve(a, norm) { const key = a + (norm ? 'n' : 'c'); let c = this.curves.get(key); if (!c) { c = driveCurve(a, norm); this.curves.set(key, c); } return c; }
  // The values are set directly, not with setValueAtTime(f, t): Chrome starts an oscillator
  // whose frequency is scheduled for its start time at the wrong phase, and a frame late,
  // whenever that time falls inside a 128-frame render quantum (measured; see
  // engine/core/calibration). Chrome clamps the frequency to Nyquist before applying the
  // detune either way; clamping here only avoids its console warning.
  mkOsc(type, f, t, det) {
    const o = this.ctx.createOscillator(), ny = this.ctx.sampleRate / 2;
    if (this.waves[type]) o.setPeriodicWave(this.waves[type]); else o.type = type === 'saw' ? 'sawtooth' : type;
    o.frequency.value = f > ny ? ny : f;
    if (det) o.detune.value = det;
    return o;
  }
  mkInsert() {
    const c = this.ctx;
    const n = { in: c.createGain(), lo: filt(c, 'lowshelf', 160), mid: filt(c, 'peaking', 1100, 0.8), hi: filt(c, 'highshelf', 6000), ws: c.createWaveShaper(), duck: c.createGain(), lane: c.createGain(), fader: c.createGain(), pan: mkPanner(c), rv: c.createGain(), dl: c.createGain(), an: null, dk: -1 };
    n.in.connect(n.lo); n.lo.connect(n.mid); n.mid.connect(n.hi); n.hi.connect(n.ws); n.ws.connect(n.duck); n.duck.connect(n.lane); n.lane.connect(n.fader); n.fader.connect(n.pan);
    n.pan.connect(this.mIn); n.pan.connect(n.rv); n.rv.connect(this.rvIn); n.pan.connect(n.dl); n.dl.connect(this.dlIn);
    if (this.live) { n.an = c.createAnalyser(); n.an.fftSize = 512; n.pan.connect(n.an); }
    return n;
  }
  set(param, v) {
    if (!isFinite(v)) return;
    if (this.live) param.setTargetAtTime(v, this.ctx.currentTime, 0.012); else param.value = v;
  }
  sync(P) {
    this.P = P;
    for (let i = 1; i < P.mixer.length; i++) { if (!this.ins[i]) this.ins[i] = this.mkInsert(); this.updIns(i); }
    this.updMaster(); this.updFx();
    const ids = new Set(P.channels.map(c => c.id));
    for (const [id, n] of this.chN) if (!ids.has(id)) { try { n.g.disconnect(); n.p.disconnect(); } catch (e) {} this.chN.delete(id); }
    for (const ch of P.channels) { this.chIn(ch); this.updCh(ch); }
    this.core.sync(P.channels);
  }
  updIns(i) {
    const m = this.P.mixer[i], n = this.ins[i]; if (!m || !n) return;
    const anySolo = this.P.mixer.some((x, j) => j > 0 && x.solo);
    this.set(n.fader.gain, !m.mute && (!anySolo || m.solo) ? m.vol : 0);
    if (n.pan.pan) this.set(n.pan.pan, m.pan);
    this.set(n.mid.frequency, m.freq); this.set(n.mid.Q, m.q);
    this.set(n.lo.gain, m.lo); this.set(n.mid.gain, m.mid); this.set(n.hi.gain, m.hi);
    const dk = Math.round(m.drive * 20) / 20;
    if (n.dk !== dk) { n.dk = dk; n.ws.curve = dk > 0 ? this.curve(dk, false) : null; n.ws.oversample = dk > 0 ? '2x' : 'none'; }
    this.set(n.rv.gain, m.rev); this.set(n.dl.gain, m.dly);
  }
  updMaster() { const m = this.P.mixer[0]; this.set(this.mFader.gain, m.vol); this.set(this.glue.threshold, -4 - m.glue * 20); }
  buildConv() {
    const nc = this.ctx.createConvolver();
    nc.buffer = makeIR(this.ctx, 0.6 + this.P.fx.rvSize * 4.4);
    this.rvHp.connect(nc); nc.connect(this.rvTone);
    const old = this.conv; this.conv = nc;
    if (old) { try { this.rvHp.disconnect(old); } catch (e) {} setTimeout(() => { try { old.disconnect(); } catch (e) {} }, 6000); }
  }
  updFx() {
    const f = this.P.fx, key = f.rvSize.toFixed(2);
    if (key !== this.rvKey) {
      this.rvKey = key;
      if (!this.conv || !this.live) this.buildConv();
      else { clearTimeout(this.rvTimer); this.rvTimer = setTimeout(() => this.buildConv(), 150); }
    }
    this.set(this.rvTone.frequency, f.rvTone); this.set(this.rvOut.gain, f.rvRet);
    const dt = clamp((f.dlTime * 60) / this.P.bpm, 0.02, 3.9);
    this.set(this.dL.delayTime, dt); this.set(this.dR.delayTime, dt);
    this.set(this.fbL.gain, f.dlFb); this.set(this.fbR.gain, f.dlFb);
    this.set(this.dlTone.frequency, f.dlTone); this.set(this.dlOut.gain, f.dlRet);
  }
  chIn(ch) {
    let n = this.chN.get(ch.id);
    if (!n) { const c = this.ctx; n = { g: c.createGain(), p: mkPanner(c), route: -1 }; n.g.connect(n.p); this.chN.set(ch.id, n); }
    const r = ch.mixer | 0;
    if (n.route !== r) {
      try { n.p.disconnect(); } catch (e) {}
      n.p.connect(r > 0 && this.ins[r] ? this.ins[r].in : this.mIn); n.route = r;
    }
    return n.g;
  }
  updCh(ch) {
    const n = this.chN.get(ch.id); if (!n) return;
    const anySolo = this.P.channels.some(x => x.solo);
    this.set(n.g.gain, !ch.mute && (!anySolo || ch.solo) ? ch.vol : 0);
    if (n.p.pan) this.set(n.p.pan, ch.pan);
  }
  // Sidechain-style pump: inserts with Pump turned up dip on every trigger hit.
  duck(t) {
    const P = this.P, beat = 60 / P.bpm;
    for (let i = 1; i < P.mixer.length; i++) {
      const m = P.mixer[i], n = this.ins[i];
      if (!n || !(m.pump > 0.01)) continue;
      const g = n.duck.gain;
      g.cancelScheduledValues(t);
      g.setTargetAtTime(1 - clamp(m.pump, 0, 1) * 0.85, t, 0.004);
      g.setTargetAtTime(1, t + 0.03, beat * 0.22);
    }
  }
  choke(group, v, t) {
    if (!group) return;
    const prev = this.chokes[group];
    if (prev && prev !== v && !prev.done) { try { prev.vca.gain.setTargetAtTime(0, t, 0.005); } catch (e) {} }
    this.chokes[group] = v;
  }
  allOff() {
    const t = this.ctx.currentTime;
    for (const v of Array.from(this.voices)) v.kill(t);
    this.core.stopAll(t);
    for (let i = 1; i < this.ins.length; i++) { const n = this.ins[i]; if (!n) continue; n.duck.gain.cancelScheduledValues(t); n.duck.gain.setTargetAtTime(1, t, 0.02); }
  }
  click(t, accent) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.type = 'square'; o.frequency.value = accent ? 1760 : 1320;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(accent ? 0.2 : 0.12, t + 0.001); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
    o.connect(g); g.connect(c.destination); o.start(t); o.stop(t + 0.06);
  }
}

/* ---------- sequencing (shared by live playback and offline export) ---------- */
const patById = (P, id) => P.patterns.find(p => p.id === id);
function songEndStep(P) { let e = 0; for (const c of P.song.clips) if (c.start + c.len > e) e = c.start + c.len; return Math.max(1, e) * 16; }
// Which patterns sound at global step g, and where inside each one.
function activeAt(P, mode, patId, g) {
  if (mode !== 'song') { const p = patById(P, patId) || P.patterns[0]; return p ? [[p, g % p.len]] : []; }
  const out = [];
  for (const c of P.song.clips) {
    const tr = P.song.tracks[c.track];
    if (tr && tr.mute) continue;
    const s0 = c.start * 16;
    if (g < s0 || g >= s0 + c.len * 16) continue;
    const p = patById(P, c.pat);
    if (p) out.push([p, (g - s0) % p.len]); // a clip longer than its pattern loops it
  }
  return out;
}
function triggerNote(E, ch, p, v, t, dur) {
  const def = INST[ch.type]; if (!def) return null;
  let voice = null;
  try {
    voice = E.core ? E.core.play(ch, p, v, t, dur) : undefined;
    if (voice === undefined) voice = def.play(E, ch, p, v, t, dur);
  } catch (e) { console.warn('voice failed', e); }
  if (ch.sc) E.duck(t);
  return voice;
}
function scheduleStep(E, P, mode, patId, g, t, sd, skip) {
  for (let i = 1; i < P.mixer.length; i++) {
    const m = P.mixer[i];
    const lane = (mode === 'song' && m.bars?.[Math.floor(g / 16)]) || m.lane;
    if (lane || m.bars) E.ins[i].lane.gain.setTargetAtTime(lane ? lane[g % 16] : 1, t, 0.003);
  }
  forEachNote(P, mode, patId, g, t, sd, skip, (ch, p, v, tt, dur) => triggerNote(E, ch, p, v, tt, dur));
}
// Every note that starts in step g, with its exact time and length: the one place timing
// is worked out, for live playback, export, and the WASM engine's export preload alike.
function forEachNote(P, mode, patId, g, t, sd, skip, fn) {
  const act = activeAt(P, mode, patId, g);
  if (!act.length) return;
  const sw = (P.swing || 0) * 0.5 * sd, anySolo = P.channels.some(c => c.solo);
  for (const [pat, ls] of act) for (const ch of P.channels) {
    if (ch.mute || (anySolo && !ch.solo)) continue;
    const arr = pat.notes[ch.id]; if (!arr) continue;
    for (const n of arr) {
      if (n.s < ls - 1e-6 || n.s >= ls + 1 - 1e-6) continue;
      if (skip && skip.has(n)) { skip.delete(n); continue; }
      let tt = t + (n.s - ls) * sd;
      if ((Math.floor(n.s + 1e-6) & 1) === 1) tt += sw; // swing pushes the off-beat 16ths
      fn(ch, n.p, n.v, tt, Math.max(0.25, n.l) * sd);
    }
  }
}
// Renders faster than real time. Notes are scheduled one bar at a time while the
// render is suspended, so only a bar or two of voices exists at any moment.
async function renderOffline(P, mode, patId, onProgress) {
  const sd = 60 / P.bpm / 4;
  let steps;
  if (mode === 'song') steps = songEndStep(P);
  else { const p = patById(P, patId) || P.patterns[0]; steps = p.len * Math.max(1, Math.round(64 / p.len)); }
  const lead = 0.02, tail = 2.5 + P.fx.rvSize * 3, sr = 44100;
  const C = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const oc = new C(2, Math.ceil((lead + steps * sd + tail) * sr), sr);
  const E2 = new Engine(oc, false);
  E2.sync(P);
  await E2.core.preload(P, fn => { for (let g = 0; g < steps; g++) forEachNote(P, mode, patId, g, lead + g * sd, sd, null, fn); });
  const CH = 16, chunks = Math.ceil(steps / CH);
  const sched = k => { const a = k * CH, b = Math.min(steps, a + CH); for (let g = a; g < b; g++) scheduleStep(E2, P, mode, patId, g, lead + g * sd, sd); };
  sched(0);
  let k = 1;
  if (typeof oc.suspend === 'function') {
    for (; k < chunks; k++) {
      const kk = k, at = lead + kk * CH * sd - Math.min(0.5, CH * sd * 0.5);
      try {
        oc.suspend(at).then(() => { sched(kk); if (onProgress) onProgress(kk / chunks); oc.resume(); }, () => sched(kk));
      } catch (e) { break; }
    }
  }
  for (; k < chunks; k++) sched(k); // browsers without offline suspend: schedule the rest up front
  return await new Promise((res, rej) => {
    oc.oncomplete = e => res(e.renderedBuffer);
    const r = oc.startRendering();
    if (r && r.then) r.then(res, rej);
  });
}
function encodeWav(buf) {
  const nc = buf.numberOfChannels, n = buf.length, sr = buf.sampleRate, bytes = n * nc * 2;
  const ab = new ArrayBuffer(44 + bytes), v = new DataView(ab);
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, 'RIFF'); v.setUint32(4, 36 + bytes, true); ws(8, 'WAVE'); ws(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * nc * 2, true); v.setUint16(32, nc * 2, true); v.setUint16(34, 16, true);
  ws(36, 'data'); v.setUint32(40, bytes, true);
  const chans = []; for (let c = 0; c < nc; c++) chans.push(buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) { const s = clamp(chans[c][i], -1, 1); v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
  return ab;
}
