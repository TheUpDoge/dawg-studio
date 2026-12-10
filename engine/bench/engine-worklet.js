// DAWG engine worklet: hosts a WebAssembly engine on the audio thread.
// Plain C-style interface, no wasm-bindgen glue, so it needs nothing the
// AudioWorkletGlobalScope lacks (it has no TextDecoder in some browsers).
class DawgEngine extends AudioWorkletProcessor {
  constructor(opts) {
    super();
    const p = opts.processorOptions;
    const mod = p.module || new WebAssembly.Module(p.bytes);
    this.x = new WebAssembly.Instance(mod, {}).exports;
    this.x.init(sampleRate);
    const cap = this.x.max_events ? this.x.max_events() : 16384;
    const n = Math.min(p.count, cap);
    new Uint8Array(this.x.memory.buffer, this.x.events_ptr(), n * 16).set(new Uint8Array(p.events, 0, n * 16));
    this.x.set_events(n);
    this.out = new Float32Array(this.x.memory.buffer, this.x.out_ptr(), 128);
  }
  process(inputs, outputs) {
    const o = outputs[0], n = o[0].length;
    this.x.process(n);
    const s = n === 128 ? this.out : this.out.subarray(0, n);
    for (let c = 0; c < o.length; c++) o[c].set(s);
    return true;
  }
}
registerProcessor('dawg-engine', DawgEngine);
