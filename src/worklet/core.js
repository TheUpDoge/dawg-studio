/* DAWG Studio: the core engine's AudioWorklet host.
   Runs engine/core (dawg_core.wasm, Rust compiled to WebAssembly) on the audio thread.
   One WebAssembly instance per AudioWorkletGlobalScope (one per AudioContext), shared by
   one processor per synth channel. Only the plain C-style exports are used; no glue code.

   Messages from the main thread, times in AudioContext seconds:
     { k: 0, t, id, p, v, d, pid, pv }  note on: MIDI pitch p, velocity v, length d seconds
                                        (-1 while a key is held), parameter set number pid
                                        with its 19 values pv
     { k: 1, t, id }                    key up for held note id
     { k: 2, t }                        stop: everything fades out, and the notes queued
                                        to start at or after t are cancelled
     { k: 3 }                           report counters: answers { k: 'stats', ... }
     { k: 9 }                           remove: frees the instrument for another channel
   processorOptions: { wasm: the module bytes, probe: true to only start the engine,
     notes: Float64Array of (t, p, v, d) for every note when exporting, pv: their params }
   Every event is handed to the engine during the render quantum it falls in, and the
   engine places it on its exact frame. */
'use strict';
const PARAMS = 19, SLOTS = 64, MAX_BLOCK = 1024, ENGINE_VERSION = 1, TOL = 1e-6;
let core = null, coreError = null;

function getCore(wasm) {
  if (core) return core;
  if (coreError) throw coreError;
  try {
    const x = new WebAssembly.Instance(new WebAssembly.Module(wasm), {}).exports;
    if (x.engine_version() !== ENGINE_VERSION) throw new Error('engine version ' + x.engine_version() + ', expected ' + ENGINE_VERSION);
    if (x.engine_init(sampleRate) !== 0) throw new Error('the engine cannot run at ' + sampleRate + ' Hz');
    core = { x };
    return core;
  } catch (e) {
    coreError = e;
    throw e;
  }
}
const frameOf = t => Math.ceil(t * sampleRate - TOL); // the same rule as the engine

class DawgCoreProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.alive = false;
    this.h = -1;
    try {
      this.x = getCore(o.wasm).x;
      if (o.probe) { this.port.postMessage({ k: 'ready', probe: true }); return; }
      this.h = this.x.synth_new();
      if (this.h < 0) throw new Error('every synth instance is in use');
    } catch (e) {
      this.port.postMessage({ k: 'error', msg: String((e && e.message) || e) });
      return;
    }
    this.alive = true;
    this.ev = []; // pending events, in time order (ties in arrival order)
    this.head = 0;
    this.seq = 0;
    this.block = 0;
    this.slotPid = new Float64Array(SLOTS).fill(-1);
    this.slotBlock = new Float64Array(SLOTS).fill(-1);
    this.nextSlot = 0;
    this.outV = null;
    this.prmV = null;
    this.got = 0; // messages taken
    this.cancelled = 0; // notes a stop cancelled before they reached the engine
    this.waits = 0; // events held over to the next quantum (engine queue or param slots full)
    if (o.notes) {
      const n = o.notes, pv = o.pv;
      for (let i = 0; i + 3 < n.length; i += 4) this.ev.push({ k: 0, t: n[i], id: 0, p: n[i + 1], v: n[i + 2], d: n[i + 3], pid: 1, pv, s: this.seq++ });
      this.ev.sort((a, b) => a.t - b.t || a.s - b.s);
    }
    this.port.onmessage = e => this.recv(e.data);
    this.port.postMessage({ k: 'ready', h: this.h });
  }

  recv(m) {
    if (!this.alive || !m || typeof m !== 'object') return;
    this.got++;
    if (m.k === 0 || m.k === 1) {
      if (typeof m.t === 'number' && isFinite(m.t)) this.add(m);
    } else if (m.k === 2) {
      if (typeof m.t === 'number' && isFinite(m.t)) this.stop(m.t);
    } else if (m.k === 3) {
      const x = this.x, h = this.h, st = k => x.synth_stat(h, k);
      this.port.postMessage({ k: 'stats', late: st(0), capped: st(1), stolen: st(2), queueFull: st(3), resets: st(4), bad: st(5), got: this.got, cancelled: this.cancelled, waits: this.waits, pending: this.ev.length - this.head });
    } else if (m.k === 9) {
      this.x.synth_free(this.h);
      this.h = -1;
      this.alive = false;
      this.ev = [];
    }
  }

  add(m) {
    m.s = this.seq++;
    const a = this.ev;
    let i = a.length;
    while (i > this.head && a[i - 1].t > m.t) i--; // events nearly always arrive in order
    if (i === a.length) a.push(m);
    else a.splice(i, 0, m);
  }

  // The transport stopped at t: drop the notes it queued for t or later. The engine does the
  // same for the ones already handed over, then fades every voice out.
  stop(t) {
    const a = this.ev, f = frameOf(t);
    let w = this.head;
    for (let r = this.head; r < a.length; r++) {
      const e = a[r];
      if (e.k === 0 && frameOf(e.t) >= f) this.cancelled++;
      else a[w++] = e;
    }
    a.length = w;
    this.add({ k: 2, t });
  }

  // An engine parameter slot holding set pid. Slots used in this quantum are never reused
  // in it: every event handed over is applied before the quantum ends.
  slotFor(e) {
    const x = this.x;
    let s = this.slotPid.indexOf(e.pid);
    if (s < 0) {
      for (let i = 0; i < SLOTS; i++) {
        const k = (this.nextSlot + i) % SLOTS;
        if (this.slotBlock[k] !== this.block) { s = k; break; }
      }
      if (s < 0) return -1;
      this.nextSlot = (s + 1) % SLOTS;
      if (!this.prmV || this.prmV.buffer !== x.memory.buffer) this.prmV = new Float64Array(x.memory.buffer, x.params_ptr(), PARAMS);
      const pv = e.pv;
      for (let i = 0; i < PARAMS; i++) this.prmV[i] = pv && i < pv.length ? +pv[i] : NaN; // NaN: the engine uses its default
      x.synth_set_params(this.h, s);
      this.slotPid[s] = e.pid;
    }
    this.slotBlock[s] = this.block;
    return s;
  }

  // Hand the engine every event due before frame `end` (late ones too: they play at once).
  feed(end) {
    const a = this.ev, x = this.x, h = this.h;
    while (this.head < a.length) {
      const e = a[this.head];
      if (frameOf(e.t) >= end) break;
      let r;
      if (e.k === 0) {
        const s = this.slotFor(e);
        if (s < 0) { this.waits++; break; }
        r = x.synth_note_on(h, e.t, e.id | 0, +e.p, +e.v, +e.d, s);
      } else if (e.k === 1) r = x.synth_note_off(h, e.t, e.id | 0);
      else r = x.synth_kill(h, e.t);
      if (r === -3) { this.waits++; break; } // engine queue full: the rest wait one quantum
      this.head++;
    }
    if (this.head > 4096 && this.head * 2 > a.length) { a.splice(0, this.head); this.head = 0; }
  }

  process(inputs, outputs) {
    if (!this.alive) return false;
    const out = outputs[0] && outputs[0][0], n = out ? out.length : 128, x = this.x, h = this.h;
    for (let done = 0; done < n;) {
      const m = Math.min(MAX_BLOCK, n - done), f = currentFrame + done;
      this.block++;
      this.feed(f + m);
      x.synth_process(h, f, m);
      if (out) {
        if (!this.outV || this.outV.buffer !== x.memory.buffer) this.outV = new Float32Array(x.memory.buffer, x.synth_out_ptr(h), MAX_BLOCK);
        const v = this.outV;
        for (let i = 0; i < m; i++) out[done + i] = v[i];
      }
      done += m;
    }
    return true;
  }
}
registerProcessor('dawg-core', DawgCoreProcessor);
