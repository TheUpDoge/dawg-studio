#!/usr/bin/env python3
"""Whole-voice check: DAWG's own playSynth() (extracted from src/js) in Chrome vs the
native engine (engine/core render binary), for every preset, several pitches and lengths.

usage: python3 voice_check.py [CHROME_BIN]   (run from anywhere; needs a release build of render)
"""
import functools, http.server, json, os, pathlib, re, struct, subprocess, sys, tempfile, threading
import numpy as np
from playwright.sync_api import sync_playwright
core = pathlib.Path(__file__).resolve().parent.parent
repo = core.parent.parent
render = core / 'target' / 'release' / 'render'
js2 = (repo / 'src' / 'js' / '02-audio.js').read_text()
js1 = (repo / 'src' / 'js' / '01-util.js').read_text()
def grab(src, start):  # a top-level function or const block, by brace matching
    i = src.index(start); j = src.index('{', i); depth = 0
    for k in range(j, len(src)):
        depth += src[k] == '{'; depth -= src[k] == '}'
        if depth == 0: return src[i:k + 1]
parts = [re.search(r'const mtof = .*;', js1).group(0), re.search(r'const clamp = .*;', js1).group(0)]
for name in ('function pulseWave', 'function envAt', 'function adsrNote', 'function adsrStart', 'function adsrRelease', 'function mkVoice', 'function voiceOut', 'function playSynth'):
    parts.append(grab(js2, name))
parts.append('const SYNTH_PRESETS = ' + grab(js2, 'const SYNTH_PRESETS = ')[len('const SYNTH_PRESETS = '):] + ';')
mk = grab(js2, '  mkOsc(type, f, t, det)')
HARNESS = '\n'.join(parts) + r"""
const DEF = { wave1: 'saw', wave2: 'square', semi2: 0, detune: 8, mix: 0.5, uni: 1, spread: 12, sub: 0, oct: 0, ftype: 'lowpass', cutoff: 2400, res: 2, envAmt: 0.35, fdecay: 0.3, attack: 0.005, decay: 0.3, sustain: 0.7, release: 0.2, gain: 0.5 };
window.voice = async (sr, preset, pitch, vel, t, dur, toff, secs, exact) => {
  const oc = new OfflineAudioContext(1, Math.round(sr * secs), sr);
  const E = { ctx: oc, live: false, voices: new Set(), waves: { pulse25: pulseWave(oc, 0.25), pulse12: pulseWave(oc, 0.125) }, chIn: () => oc.destination };
  E.mkOsc = function """ + mk[len('  mkOsc'):] + r""";
  // exact: set the oscillator frequency directly. Chrome starts an oscillator whose frequency
  // is scheduled (setValueAtTime, as mkOsc does) at the wrong phase when the start falls inside
  // a 128-frame render quantum; with the value set directly it starts sample-accurately.
  if (exact) E.mkOsc = function (type, f, t, det) { const o = this.ctx.createOscillator();
    if (this.waves[type]) o.setPeriodicWave(this.waves[type]); else o.type = type === 'saw' ? 'sawtooth' : type;
    o.frequency.value = f; if (det) o.detune.value = det; return o; };
  const ch = { params: Object.assign({}, DEF, SYNTH_PRESETS[preset]) };
  const v = playSynth(E, ch, pitch, vel, t, dur);
  if (dur == null) v.release(toff);
  const d = (await oc.startRendering()).getChannelData(0);
  let s = ''; const u = new Uint8Array(d.buffer); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return { b64: btoa(s), params: ch.params };
};
true;
"""
WAVES = ['saw', 'square', 'triangle', 'sine', 'pulse25', 'pulse12']; FT = ['lowpass', 'highpass', 'bandpass']
KEYS = ['wave1', 'wave2', 'semi2', 'detune', 'mix', 'uni', 'spread', 'sub', 'oct', 'ftype', 'cutoff', 'res', 'envAmt', 'fdecay', 'attack', 'decay', 'sustain', 'release', 'gain']
def enc(p):
    out = []
    for k in KEYS:
        v = p[k]
        if k in ('wave1', 'wave2'): v = -1 if v == 'off' else WAVES.index(v)
        elif k == 'ftype': v = FT.index(v)
        out.append(float(v))
    return out
def scenario(sr, params, pitch, vel, t, dur, toff, frames):
    b = b'DWGC' + struct.pack('<IfIIII', 1, sr, frames, 128, 1, 2 if dur is None else 1)
    b += struct.pack('<I19d', 0, *enc(params))
    b += struct.pack('<Idiffdi', 0, t, 7, pitch, vel, -1.0 if dur is None else dur, 0)
    if dur is None: b += struct.pack('<Idiffdi', 1, toff, 7, 0, 0, 0, 0)
    return b
www = tempfile.mkdtemp(); pathlib.Path(www, 'index.html').write_text('<!DOCTYPE html><title>v</title>')
h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=www); h.log_message = lambda *a: None
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), h); threading.Thread(target=srv.serve_forever, daemon=True).start()
presets = ['Init', 'Neon Lead', 'Saw Bass', 'Dream Pad', 'Glass Pluck', 'Brass Stab', 'Chip Square', 'Sub Bass', 'Crystal Bell']
cases = []
for sr in (44100, 48000):
    for pr in presets:
        for pitch, t, dur in ((36, 0.0123456, 0.5), (60, 0.0203, 0.15), (84, 0.0111, 0.9), (57, 0.0177, None)):
            cases.append((sr, pr, pitch, 0.8, t, dur, 0.4012 if dur is None else None))
rows, worst, worst_loud = [], -999, 0
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=sys.argv[1] if len(sys.argv) > 1 else os.environ.get('CHROME') or None, headless=True)
    pg = b.new_page(); pg.goto(f'http://127.0.0.1:{srv.server_address[1]}/index.html'); pg.evaluate(HARNESS)
    for sr, pr, pitch, vel, t, dur, toff in cases:
        secs = 4.0 if pr in ('Dream Pad', 'Crystal Bell') else 2.0
        r = pg.evaluate('(a) => voice(...a)', [sr, pr, pitch, vel, t, dur, toff, secs, True])
        want = np.frombuffer(__import__('base64').b64decode(r['b64']), dtype='<f4').astype(np.float64)
        rd = pg.evaluate('(a) => voice(...a)', [sr, pr, pitch, vel, t, dur, toff, secs, False])
        dawg = np.frombuffer(__import__('base64').b64decode(rd['b64']), dtype='<f4').astype(np.float64)
        with tempfile.TemporaryDirectory() as d:
            sc, of = pathlib.Path(d, 's.bin'), pathlib.Path(d, 'o.f32')
            sc.write_bytes(scenario(sr, r['params'], pitch, vel, t, dur, toff, len(want)))
            subprocess.run([str(render), str(sc), str(of)], check=True, capture_output=True)
            got = np.fromfile(of, dtype='<f4').astype(np.float64)
        diff = got - want; e = 20 * np.log10(np.sqrt((diff ** 2).mean()) / np.sqrt((want ** 2).mean()))
        loud = 10 * np.log10((got ** 2).mean() / (dawg ** 2).mean())  # vs DAWG's Web Audio voice as it is
        worst = max(worst, e); worst_loud = max(worst_loud, abs(loud))
        rows.append((sr, pr, pitch, 'held' if dur is None else dur, e, np.abs(diff).max(), loud))
    b.close()
srv.shutdown()
for r in rows: print(f'{r[0]} {r[1]:12s} pitch {r[2]:3d} dur {str(r[3]):5s}: {r[4]:7.1f} dB  max |diff| {r[5]:.2e}  loudness vs DAWG today {r[6]:+.3f} dB')
print(f'worst whole-voice difference from Chrome (sample-accurate oscillators): {worst:.1f} dB over {len(rows)} notes')
print(f'largest loudness difference from the Web Audio voice DAWG plays today: {worst_loud:.3f} dB')
