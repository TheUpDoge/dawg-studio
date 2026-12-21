#!/usr/bin/env python3
"""Measure Chrome's Web Audio behaviour that the WASM engine must match. Writes calibration/out/* (or $DAWG_MEASURE).

usage: python3 measure.py [CHROME_BIN]"""
import base64, functools, http.server, json, os, pathlib, sys, tempfile, threading
from playwright.sync_api import sync_playwright
out = pathlib.Path(os.environ.get('DAWG_MEASURE') or pathlib.Path(__file__).resolve().parent / 'out'); out.mkdir(parents=True, exist_ok=True)
www = pathlib.Path(tempfile.mkdtemp())
(www / 'index.html').write_text('<!DOCTYPE html><title>m</title>')
h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(www)); h.log_message = lambda *a: None
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), h); threading.Thread(target=srv.serve_forever, daemon=True).start()
JS = r"""
const enc = f32 => { const u = new Uint8Array(f32.buffer.slice(0)); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
function pulseWave(ctx, duty) { const N = 48, re = new Float32Array(N), im = new Float32Array(N);
  for (let n = 1; n < N; n++) { re[n] = (2 / (n * Math.PI)) * Math.sin(2 * Math.PI * n * duty); im[n] = (2 / (n * Math.PI)) * (1 - Math.cos(2 * Math.PI * n * duty)); }
  return ctx.createPeriodicWave(re, im); }
function envAt(dt, A, D, S, pk) { if (dt <= 0) return 0; if (dt < A) return (pk * dt) / A; return pk * S + (pk - pk * S) * Math.exp(-(dt - A) / (D / 4)); }
function adsrNote(g, t, dur, A, D, S, R, pk) { g.setValueAtTime(0, t);
  if (dur <= A) g.linearRampToValueAtTime((pk * dur) / A, t + dur);
  else { g.linearRampToValueAtTime(pk, t + A); g.setTargetAtTime(pk * S, t + A, D / 4); g.setValueAtTime(envAt(dur, A, D, S, pk), t + dur); }
  g.setTargetAtTime(0, t + dur, R / 4); return t + dur + R * 1.5 + 0.05; }
window.M = {
  async osc(sr, type, f, secs, start, detune) {
    const c = new OfflineAudioContext(1, Math.round(sr * secs), sr), o = c.createOscillator();
    if (type === 'pulse25') o.setPeriodicWave(pulseWave(c, 0.25)); else if (type === 'pulse12') o.setPeriodicWave(pulseWave(c, 0.125)); else o.type = type;
    o.frequency.value = f; if (detune) o.detune.value = detune; o.connect(c.destination); o.start(start || 0);
    return enc((await c.startRendering()).getChannelData(0));
  },
  async env(sr, secs, t, dur, A, D, S, R, pk) {
    const c = new OfflineAudioContext(1, Math.round(sr * secs), sr), s = c.createConstantSource(), g = c.createGain();
    s.connect(g); g.connect(c.destination); const end = adsrNote(g.gain, t, dur, A, D, S, R, pk); s.start(t); s.stop(end);
    return enc((await c.startRendering()).getChannelData(0));
  },
  async held(sr, secs, t, tr, A, D, S, R, pk) {  // adsrStart then adsrRelease (cancelAndHoldAtTime)
    const c = new OfflineAudioContext(1, Math.round(sr * secs), sr), s = c.createConstantSource(), g = c.createGain();
    s.connect(g); g.connect(c.destination); const G = g.gain;
    G.setValueAtTime(0, t); G.linearRampToValueAtTime(pk, t + A); G.setTargetAtTime(pk * S, t + A, D / 4);
    G.cancelAndHoldAtTime(tr); G.setTargetAtTime(0, tr, R / 4); s.start(t); s.stop(tr + R * 1.5 + 0.05);
    return enc((await c.startRendering()).getChannelData(0));
  },
  async biquad(sr, type, f, q, n) {
    const c = new OfflineAudioContext(1, n, sr), b = c.createBuffer(1, n, sr); b.getChannelData(0)[0] = 1;
    const s = c.createBufferSource(); s.buffer = b; const fl = c.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
    s.connect(fl); fl.connect(c.destination); s.start(0); return enc((await c.startRendering()).getChannelData(0));
  },
  async sweep(sr, secs, f0, cut, tau, q) {  // DAWG's filter envelope on white-ish input: impulse train
    const n = Math.round(sr * secs), c = new OfflineAudioContext(1, n, sr), b = c.createBuffer(1, n, sr), d = b.getChannelData(0);
    let x = 12345; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; d[i] = (x / 4294967296) * 2 - 1; }
    const s = c.createBufferSource(); s.buffer = b; const fl = c.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = q;
    fl.frequency.setValueAtTime(f0, 0); fl.frequency.setTargetAtTime(cut, 0, tau);
    s.connect(fl); fl.connect(c.destination); s.start(0);
    return { out: enc((await c.startRendering()).getChannelData(0)), inp: enc(d) };
  }
};
"""
res = {}
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=sys.argv[1] if len(sys.argv) > 1 else os.environ.get('CHROME') or None, headless=True)
    pg = b.new_page(); pg.goto(f'http://127.0.0.1:{srv.server_address[1]}/index.html'); pg.evaluate(JS)
    res['ua'] = pg.evaluate('navigator.userAgent')
    def save(name, b64): (out / (name + '.f32')).write_bytes(base64.b64decode(b64))
    for sr in (44100, 48000):
        for ty in ('sawtooth', 'square', 'triangle', 'sine', 'pulse25', 'pulse12'):
            for f in (27.5, 110, 440, 1760, 7040):
                save(f'osc_{sr}_{ty}_{f}', pg.evaluate('([a,b,c]) => M.osc(a,b,c,0.25,0,0)', [sr, ty, f]))
        # start timing: oscillator started off-grid
        for st in (0.01, 0.0100104, 0.010010416666):
            save(f'oscstart_{sr}_{st}', pg.evaluate('([a,s]) => M.osc(a,"sawtooth",441,0.03,s,0)', [sr, st]))
        save(f'oscdetune_{sr}', pg.evaluate('([a]) => M.osc(a,"sawtooth",440,1.0,0,8)', [sr]))
        # envelopes: Neon Lead / Saw Bass / Dream Pad / Glass Pluck / Init timings, off-grid start
        envs = {'lead': (0.0123456, 0.4, 0.008, 0.4, 0.75, 0.28, 0.5), 'bass': (0.0203, 0.15, 0.003, 0.25, 0.55, 0.08, 0.6),
                'pad': (0.0111, 1.1, 0.7, 1.2, 0.85, 1.8, 0.45), 'pluck': (0.0177, 0.12, 0.002, 0.25, 0.0, 0.2, 0.5),
                'short': (0.0101, 0.002, 0.005, 0.3, 0.7, 0.2, 0.5)}
        for k, (t, dur, A, D, S, R, pk) in envs.items():
            save(f'env_{sr}_{k}', pg.evaluate('(a) => M.env(...a)', [sr, 3.2 if k == 'pad' else 1.2, t, dur, A, D, S, R, pk]))
        save(f'held_{sr}', pg.evaluate('(a) => M.held(...a)', [sr, 1.0, 0.0105, 0.3333, 0.01, 0.3, 0.7, 0.2, 0.5]))
        for ty, q in (('lowpass', 0), ('lowpass', 3), ('lowpass', 7), ('lowpass', 20), ('highpass', 3), ('bandpass', 0.6), ('bandpass', 7.6)):
            for f in (100, 1000, 5000, 15000):
                save(f'bq_{sr}_{ty}_{q}_{f}', pg.evaluate('(a) => M.biquad(...a)', [sr, ty, f, q, 8192]))
        r = pg.evaluate('(a) => M.sweep(...a)', [sr, 0.5, 11146.4, 2600, 0.35 / 3, 3])
        save(f'sweep_{sr}_out', r['out']); save(f'sweep_{sr}_in', r['inp'])
    b.close()
srv.shutdown()
(out / 'meta.json').write_text(json.dumps(res))
print('files:', len(list(out.glob('*.f32'))), res['ua'][-40:])
