import os, numpy as np, pathlib, math
D = pathlib.Path(os.environ.get('DAWG_MEASURE') or pathlib.Path(__file__).resolve().parent / 'out')
ld = lambda n: np.fromfile(D / (n + '.f32'), dtype=np.float32).astype(np.float64)
f32 = np.float32
def wave_size(sr): return 2048 if sr <= 24000 else 4096 if sr <= 88200 else 16384
def coeffs(ty, sr):
    N = wave_size(sr); half = N // 2
    if ty.startswith('pulse'):
        duty = 0.25 if ty == 'pulse25' else 0.125; M = 48; re = np.zeros(M, f32); im = np.zeros(M, f32)
        for n in range(1, M):
            re[n] = f32((2 / (n * math.pi)) * math.sin(2 * math.pi * n * duty)); im[n] = f32((2 / (n * math.pi)) * (1 - math.cos(2 * math.pi * n * duty)))
        return re, im
    re = np.zeros(half, f32); im = np.zeros(half, f32)
    for n in range(1, half):
        pf = f32(2) / (f32(n) * f32(math.pi))
        if ty == 'sine': b = 1.0 if n == 1 else 0.0
        elif ty == 'square': b = 2 * pf if n & 1 else 0.0
        elif ty == 'sawtooth': b = pf * (1 if n & 1 else -1)
        elif ty == 'triangle': b = (2 * pf * pf * (-1 if ((n - 1) >> 1) & 1 else 1)) if n & 1 else 0.0
        im[n] = f32(b)
    return re, im
def tables(ty, sr):
    N = wave_size(sr); half = N // 2; re, im = coeffs(ty, sr); nc = min(len(re), half)
    R = int(0.5 + 3 * math.log2(N)); tabs = []; scale = None
    nn = np.arange(N)
    for r in range(R):
        npart = int(2 ** (-(r * 400.0) / 1200) * half)
        keep = min(nc, npart + 1)
        x = np.zeros(N)
        for k in range(1, keep):
            if re[k] or im[k]: x += float(re[k]) * np.cos(2 * np.pi * k * nn / N) + float(im[k]) * np.sin(2 * np.pi * k * nn / N)
        x = x.astype(f32)
        if r == 0: scale = f32(1) / f32(np.abs(x).max())
        tabs.append((x * scale).astype(f32))
    return tabs
TAB = {}
def osc_model(ty, sr, f, n, start=0.0):
    key = (ty, sr)
    if key not in TAB: TAB[key] = tables(ty, sr)
    tabs = TAB[key]; N = wave_size(sr); R = len(tabs); nyq = 0.5 * sr
    lowest = nyq / (N // 2); rate_scale = f32(N / sr)
    ratio = f / lowest if f > 0 else 0.5
    pr = 1 + (math.log2(ratio) * 1200) / (1200 / 3); pr = min(max(pr, 0.0), R - 1.0); pr = float(f32(pr))
    i1 = int(pr); i2 = i1 + 1 if i1 < R - 1 else i1; tf = f32(pr - i1)
    lo, hi = tabs[i2], tabs[i1]
    incr = f32(f32(f) * rate_scale); out = np.zeros(n)
    sf = start * sr; s0 = math.ceil(sf - 1e-9)  # first frame at/after start
    v = (s0 - sf) * float(incr) if s0 > sf else 0.0
    for k in range(s0, n):
        i0 = int(v); ia = i0 & (N - 1); ib = (i0 + 1) & (N - 1)
        fr = f32(f32(v) - f32(i0))
        sh = (1 - fr) * hi[ia] + fr * hi[ib]; sl = (1 - fr) * lo[ia] + fr * lo[ib]
        out[k] = (1 - tf) * sh + tf * sl
        v += float(incr); v -= math.floor(v / N) * N
    return out
print('== oscillator model (Chrome PeriodicWave reconstruction) vs measured')
worst = -999
for ty in ('sawtooth', 'square', 'triangle', 'sine', 'pulse25', 'pulse12'):
    row = []
    for sr in (44100, 48000):
        for f in (27.5, 110, 440, 1760, 7040):
            y = ld(f'osc_{sr}_{ty}_{f}')[:6000]; m = osc_model(ty, sr, f, len(y))
            e = 20 * np.log10(np.sqrt(((y - m) ** 2).mean()) / np.sqrt((y ** 2).mean()) + 1e-300); worst = max(worst, e)
            row.append(f'{e:.0f}')
    print(f'{ty:9s} error dB (44.1k: 27.5..7040 | 48k): {" ".join(row)}')
print('worst', round(worst, 1), 'dB')
for sr in (44100, 48000):
    for st in (0.0100104, 0.010010416666):
        y = ld(f'oscstart_{sr}_{st}'); m = osc_model('sawtooth', sr, 441, len(y), st)
        print(f'start {sr} {st}: max abs err {np.abs(y - m).max():.2e}')
