/* =====================================================================
   WASM ENGINE (beta): a synth channel can play on engine/core, DAWG's
   Rust engine compiled to WebAssembly, running in an AudioWorklet
   (src/worklet/core.js). Same sound as the Web Audio synth, every note on
   its exact sample. One CoreHost per AudioContext, one worklet node per
   synth channel switched to it. Where the engine cannot run, or before it
   has started, the channel plays on Web Audio as before.
   ===================================================================== */
const CORE_KEYS = ['wave1', 'wave2', 'semi2', 'detune', 'mix', 'uni', 'spread', 'sub', 'oct', 'ftype', 'cutoff', 'res', 'envAmt', 'fdecay', 'attack', 'decay', 'sustain', 'release', 'gain'];
const CORE_FTYPES = ['lowpass', 'highpass', 'bandpass'];
const CORE_MAX = 16; // synth instances per AudioContext: MAX_INST in engine/core/src/lib.rs
const coreWanted = ch => !!ch && ch.type === 'synth' && ch.engine === 'wasm';
let coreBin = null, coreURLs = null;
function coreBytes() {
  if (!coreBin) {
    const s = atob(CORE_WASM_B64), b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
    coreBin = b;
  }
  return coreBin;
}
// The worklet is part of this file. A data: URL loads it everywhere, a page opened from disk
// included (where Chrome refuses blob: worklets); a blob: URL is the fallback for hosts
// whose security policy refuses data: scripts.
function coreLoad(ctx) {
  if (!coreURLs) coreURLs = ['data:text/javascript;base64,' + btoa(unescape(encodeURIComponent(CORE_WORKLET_SRC))), URL.createObjectURL(new Blob([CORE_WORKLET_SRC], { type: 'text/javascript' }))];
  return ctx.audioWorklet.addModule(coreURLs[0]).catch(() => ctx.audioWorklet.addModule(coreURLs[1]));
}
// A synth channel's parameters as the engine's 19 numbers (see PARAM_COUNT in synth.rs).
function coreParams(P) {
  const a = new Float64Array(CORE_KEYS.length);
  for (let i = 0; i < CORE_KEYS.length; i++) {
    const k = CORE_KEYS[i], v = P[k];
    a[i] = k === 'wave1' ? WAVES.indexOf(v) : k === 'wave2' ? (v === 'off' ? -1 : WAVES.indexOf(v)) : k === 'ftype' ? CORE_FTYPES.indexOf(v) : +v;
  }
  return a;
}
const coreChanged = () => { if (typeof onCoreState === 'function') onCoreState(); }; // UI hook
const coreNode = (ctx, opts) => new AudioWorkletNode(ctx, 'dawg-core', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: Object.assign({ wasm: coreBytes() }, opts) });

class CoreHost {
  constructor(E) {
    this.E = E; this.ctx = E.ctx;
    this.state = 'off'; // off -> loading -> ready | failed
    this.why = '';
    this.nodes = new Map(); // channel id -> { node, ready, dead, pid, pv, ids }
    this.preloaded = new Set(); // export: channels whose every note is already in the worklet
    this.started = null;
  }
  supported() {
    return !!(this.ctx.audioWorklet && typeof AudioWorkletNode === 'function' && typeof WebAssembly === 'object' && typeof CORE_WASM_B64 === 'string' && CORE_WASM_B64.length);
  }
  fail(why) { this.state = 'failed'; this.why = String(why || 'unknown error'); this.nodes.forEach((r, id) => this.drop(id)); }
  // Start the engine for this context: load the worklet, then build the engine's tables once
  // (tens of ms on the audio thread), now rather than in the middle of playback.
  start() {
    if (this.started) return this.started;
    if (!this.supported()) { this.fail('this browser cannot run AudioWorklet WebAssembly'); return (this.started = Promise.resolve(false)); }
    this.state = 'loading';
    this.started = coreLoad(this.ctx)
      .then(() => new Promise(res => {
        let probe;
        try { probe = coreNode(this.ctx, { probe: true }); } catch (e) { res(e.message || String(e)); return; }
        const timer = setTimeout(() => res('the engine did not answer'), 8000);
        probe.port.onmessage = e => { clearTimeout(timer); const d = e.data || {}; res(d.k === 'ready' ? true : d.msg || 'the engine failed to start'); };
        probe.onprocessorerror = () => { clearTimeout(timer); res('the engine failed to start'); };
      }))
      .then(r => {
        if (r !== true) { this.fail(r); return false; }
        this.state = 'ready';
        if (this.E.P) this.sync(this.E.P.channels);
        // ready once the channels' own nodes are (a few ms), so playback starts on the engine
        const all = Promise.all(Array.from(this.nodes.values()).map(n => n.up));
        return Promise.race([all, new Promise(res => setTimeout(res, 3000))]).then(() => true);
      }, e => { this.fail((e && e.message) || e); return false; })
      .then(ok => { coreChanged(); return ok; });
    return this.started;
  }
  // Match the worklet nodes to the channels: one per synth channel switched to the engine.
  sync(chs) {
    if (!this.E.live) return;
    const ids = new Set(chs.map(c => c.id));
    for (const id of Array.from(this.nodes.keys())) if (!ids.has(id)) this.drop(id);
    if (this.state !== 'ready') return;
    for (const ch of chs) {
      if (!coreWanted(ch) || this.nodes.has(ch.id)) continue;
      // a channel switched back to Web Audio keeps its node (its notes ring out) until the room is needed
      if (this.nodes.size >= CORE_MAX) for (const c of chs) if (this.nodes.size >= CORE_MAX && !coreWanted(c) && this.nodes.has(c.id)) this.drop(c.id);
      if (this.nodes.size < CORE_MAX) this.add(ch);
    }
  }
  add(ch) {
    let node;
    try { node = coreNode(this.ctx, {}); } catch (e) { return; }
    const r = { node, ready: false, dead: false, pid: 0, pv: null, ids: 0, wait: [], up: null, upDone: null };
    r.up = new Promise(res => (r.upDone = res));
    node.port.onmessage = e => {
      const d = e.data || {};
      if (d.k === 'ready') { r.ready = !r.dead; r.upDone(r.ready); coreChanged(); }
      else if (d.k === 'error') { this.why = d.msg || ''; this.drop(ch.id); coreChanged(); }
      else if (d.k === 'stats') { const w = r.wait; r.wait = []; w.forEach(f => f(d)); }
    };
    node.onprocessorerror = () => { this.why = 'the engine stopped'; this.drop(ch.id); coreChanged(); };
    node.connect(this.E.chIn(ch));
    this.nodes.set(ch.id, r);
  }
  drop(id) {
    const r = this.nodes.get(id);
    if (!r) return;
    this.nodes.delete(id);
    r.dead = true; r.ready = false; r.upDone(false);
    try { r.node.port.postMessage({ k: 9 }); } catch (e) {}
    try { r.node.disconnect(); } catch (e) {}
    r.wait.forEach(f => f(null)); r.wait = [];
  }
  // 'wasm' when the channel's notes go to the engine, else why they don't.
  status(ch) {
    if (!coreWanted(ch)) return 'off';
    if (this.state !== 'ready') return this.state;
    const r = this.nodes.get(ch.id);
    if (r && r.ready) return 'wasm';
    return r ? 'loading' : this.nodes.size >= CORE_MAX ? 'full' : 'loading';
  }
  // Play a note if this channel belongs to the engine. Returns undefined when it doesn't (the
  // caller plays it on Web Audio), else a voice (null for notes preloaded by an export).
  play(ch, p, v, t, dur) {
    if (!coreWanted(ch)) return undefined;
    if (this.preloaded.has(ch.id)) return null;
    const r = this.nodes.get(ch.id);
    if (!r || !r.ready) return undefined;
    const pv = coreParams(ch.params);
    if (!r.pv || r.pv.some((x, i) => x !== pv[i])) { r.pv = pv; r.pid++; }
    const id = (r.ids = (r.ids % 0x7ffffffe) + 1), port = r.node.port;
    port.postMessage({ k: 0, t, id, p, v, d: dur == null ? -1 : dur, pid: r.pid, pv: r.pv });
    const voice = {
      done: false,
      release(tr) { if (dur == null && !voice.done) { voice.done = true; port.postMessage({ k: 1, t: tr, id }); } },
      kill() { voice.done = true; }
    };
    return voice;
  }
  // Transport stop: every engine voice fades out over 8 ms, like Engine.allOff() does for
  // Web Audio voices, and notes queued for after t never start.
  stopAll(t) { this.nodes.forEach(r => { try { r.node.port.postMessage({ k: 2, t }); } catch (e) {} }); }
  // Counters from every engine node (late notes, voice caps, ...), summed.
  stats() {
    const rs = Array.from(this.nodes.values()).filter(r => r.ready);
    return Promise.all(rs.map(r => new Promise(res => { r.wait.push(res); r.node.port.postMessage({ k: 3 }); })))
      .then(list => list.filter(Boolean).reduce((a, d) => { for (const k in d) if (typeof d[k] === 'number') a[k] = (a[k] || 0) + d[k]; return a; }, { nodes: rs.length }));
  }
  // Export: hand each engine channel all of its notes before rendering starts, worked out by
  // the same code the transport uses (forEachNote), so nothing depends on message timing.
  async preload(P, eachNote) {
    const chs = P.channels.filter(coreWanted).slice(0, CORE_MAX);
    if (!chs.length || !this.supported()) return;
    const notes = new Map(chs.map(c => [c.id, []]));
    eachNote((ch, p, v, t, d) => { const a = notes.get(ch.id); if (a) a.push(t, p, v, d); });
    try { await coreLoad(this.ctx); } catch (e) { return; }
    const waits = [];
    for (const ch of chs) {
      let node;
      try { node = coreNode(this.ctx, { notes: Float64Array.from(notes.get(ch.id)), pv: coreParams(ch.params) }); } catch (e) { continue; }
      waits.push(new Promise(res => {
        const timer = setTimeout(() => res(false), 8000);
        node.port.onmessage = e => { clearTimeout(timer); res(!!(e.data && e.data.k === 'ready')); };
        node.onprocessorerror = () => { clearTimeout(timer); res(false); };
      }).then(ok => {
        if (ok) { node.connect(this.E.chIn(ch)); this.preloaded.add(ch.id); }
        else { try { node.port.postMessage({ k: 9 }); } catch (e) {} }
      }));
    }
    await Promise.all(waits); // a channel whose engine did not start plays on Web Audio
    this.state = this.preloaded.size ? 'ready' : 'failed';
  }
}
