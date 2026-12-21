#!/usr/bin/env python3
"""Cut test fixtures out of Chrome measurements (from measure.py) for tests/chrome.rs.

usage: python3 make_fixtures.py [MEASURE_OUT_DIR]   (default calibration/out; writes ../tests/fixtures/*.bin)
"""
import math, os, pathlib, struct, sys
import numpy as np
src = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path(os.environ.get('DAWG_MEASURE') or pathlib.Path(__file__).resolve().parent / 'out')
dst = pathlib.Path(__file__).resolve().parent.parent / 'tests' / 'fixtures'; dst.mkdir(parents=True, exist_ok=True)
ld = lambda n: np.fromfile(src / (n + '.f32'), dtype='<f4')
WAVES = {'sawtooth': 0, 'square': 1, 'triangle': 2, 'sine': 3, 'pulse25': 4, 'pulse12': 5}

out = [struct.pack('<I', 24)]
for name, code in WAVES.items():
    for sr in (44100, 48000):
        for f in (110, 1760):
            y = ld(f'osc_{sr}_{name}_{f}')[:512]
            out.append(struct.pack('<IIfI', sr, code, f, len(y)) + y.astype('<f4').tobytes())
(dst / 'osc.bin').write_bytes(b''.join(out))

envs = {'lead': (0.0123456, 0.4, 0.008, 0.4, 0.75, 0.28, 0.5), 'bass': (0.0203, 0.15, 0.003, 0.25, 0.55, 0.08, 0.6),
        'pad': (0.0111, 1.1, 0.7, 1.2, 0.85, 1.8, 0.45), 'pluck': (0.0177, 0.12, 0.002, 0.25, 0.0, 0.2, 0.5),
        'short': (0.0101, 0.002, 0.005, 0.3, 0.7, 0.2, 0.5)}
entries = []
def windows(y, marks):
    w = []
    for a, b in marks:
        a, b = max(0, a), min(len(y), b)
        if b > a: w.append((a, y[a:b]))
    return w
for sr in (44100, 48000):
    c = lambda x: math.ceil(x * sr - 1e-9)
    for k, (t, dur, A, D, S, R, pk) in envs.items():
        y = ld(f'env_{sr}_{k}'); k0 = c(t); kA = c(t + A); kR = c(t + dur); kE = c(t + dur + R * 1.5 + 0.05)
        w = windows(y, [(k0 - 2, k0 + 300), (kA - 40, kA + 300), (kR - 40, kR + 300), (kE - 200, kE + 4)])
        entries.append((sr, t, dur, A, D, S, R, pk, -1.0, w))
    t, toff, A, D, S, R, pk = 0.0105, 0.3333, 0.01, 0.3, 0.7, 0.2, 0.5
    y = ld(f'held_{sr}'); k0 = c(t); kA = c(t + A); kT = c(toff); kE = c(toff + R * 1.5 + 0.05)
    # Chrome plays one sample at the default gain when a start lands on a frame (48 kHz case): skip it
    w = windows(y, [(k0 + 1, k0 + 300), (kA - 40, kA + 300), (kT - 40, kT + 300), (kE - 200, kE + 4)])
    entries.append((sr, t, -1.0, A, D, S, R, pk, toff, w))
out = [struct.pack('<I', len(entries))]
for sr, t, dur, A, D, S, R, pk, toff, w in entries:
    out.append(struct.pack('<I8dI', sr, t, dur, A, D, S, R, pk, toff, len(w)))
    for a, ys in w: out.append(struct.pack('<II', a, len(ys)) + ys.astype('<f4').tobytes())
(dst / 'env.bin').write_bytes(b''.join(out))

FT = {'lowpass': 0, 'highpass': 1, 'bandpass': 2}
cases = [(sr, ty, q, f) for sr in (44100, 48000) for ty, q in (('lowpass', 0), ('lowpass', 3), ('lowpass', 7), ('lowpass', 20), ('highpass', 3), ('bandpass', 0.6), ('bandpass', 7.6)) for f in (100, 1000, 5000, 15000)]
out = [struct.pack('<I', len(cases))]
for sr, ty, q, f in cases:
    y = ld(f'bq_{sr}_{ty}_{q}_{f}')[:256]
    out.append(struct.pack('<IIffI', sr, FT[ty], f, q, len(y)) + y.astype('<f4').tobytes())
(dst / 'biquad.bin').write_bytes(b''.join(out))

out = [struct.pack('<I', 2)]
for sr in (44100, 48000):
    x, y = ld(f'sweep_{sr}_in')[:4096], ld(f'sweep_{sr}_out')[:4096]
    out.append(struct.pack('<IffdfI', sr, 11146.4, 2600, 0.35 / 3, 3, len(x)) + x.astype('<f4').tobytes() + y.astype('<f4').tobytes())
(dst / 'sweep.bin').write_bytes(b''.join(out))
print({p.name: p.stat().st_size for p in sorted(dst.glob('*.bin'))})
