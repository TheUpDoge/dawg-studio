import os, numpy as np, json, pathlib
from scipy.signal import lfilter
D = pathlib.Path(os.environ.get('DAWG_MEASURE') or pathlib.Path(__file__).resolve().parent / 'out')
ld = lambda n: np.fromfile(D / (n + '.f32'), dtype=np.float32).astype(np.float64)
def coeffs(ty, N=4096):
    k = np.arange(N); a = np.zeros(N); b = np.zeros(N)
    if ty == 'sine': b[1] = 1
    elif ty == 'square': b[1:] = (2 / (k[1:] * np.pi)) * (1 - (-1.0) ** k[1:])
    elif ty == 'sawtooth': b[1:] = ((-1.0) ** (k[1:] + 1)) * 2 / (k[1:] * np.pi)
    elif ty == 'triangle': b[1:] = 8 * np.sin(k[1:] * np.pi / 2) / (k[1:] * np.pi) ** 2
    else:
        duty = 0.25 if ty == 'pulse25' else 0.125; M = 48
        kk = np.arange(1, M); a[1:M] = (2 / (kk * np.pi)) * np.sin(2 * np.pi * kk * duty); b[1:M] = (2 / (kk * np.pi)) * (1 - np.cos(2 * np.pi * kk * duty))
    return a, b
def synth(a, b, f, sr, n, K):
    t = np.arange(n) / sr; x = np.zeros(n)
    for k in range(1, K + 1):
        if a[k] or b[k]: x += a[k] * np.cos(2 * np.pi * k * f * t) + b[k] * np.sin(2 * np.pi * k * f * t)
    return x
def fullpeak(a, b, K):  # peak of one period with K partials, fine grid
    ph = np.arange(65536) / 65536; x = np.zeros_like(ph)
    for k in range(1, K + 1):
        if a[k] or b[k]: x += a[k] * np.cos(2 * np.pi * k * ph) + b[k] * np.sin(2 * np.pi * k * ph)
    return np.abs(x).max()
print('== 1. oscillator shape and normalization (fit y = s * bandlimited Fourier series)')
for ty in ('sawtooth', 'square', 'triangle', 'sine', 'pulse25', 'pulse12'):
    a, b = coeffs(ty); row = []
    for sr in (44100, 48000):
        for f in (27.5, 440, 7040):
            y = ld(f'osc_{sr}_{ty}_{f}'); n = len(y); K = int((sr / 2) / f)
            if ty.startswith('pulse'): K = min(K, 47)
            x = synth(a, b, f, sr, n, K); s = (x @ y) / (x @ x); err = y - s * x
            row.append(f'{sr}/{f}: s={s:.4f} err={20*np.log10(np.sqrt((err**2).mean())/np.sqrt((y**2).mean())+1e-12):.0f}dB rms={20*np.log10(np.sqrt((y**2).mean())):.2f}dB pk={np.abs(y).max():.3f}')
    Kfull = 47 if ty.startswith('pulse') else 2047
    print(f'{ty:9s} 1/fullpeak(K={Kfull})={1/fullpeak(a,b,Kfull):.4f} |', ' | '.join(row))
print('\n== 2. oscillator start timing (saw 441 Hz)')
for sr in (44100, 48000):
    for st in (0.01, 0.0100104, 0.010010416666):
        y = ld(f'oscstart_{sr}_{st}'); nz = np.nonzero(y)[0]; i0 = nz[0] if len(nz) else -1
        print(f'sr {sr} start {st}: start*sr={st*sr:.4f} first nonzero frame {i0} values {np.round(y[i0:i0+3],5)}')
print('\n== 3. detune accuracy (saw 440 Hz +8 cents, expect %.4f Hz)' % (440 * 2 ** (8 / 1200)))
for sr in (44100, 48000):
    y = ld(f'oscdetune_{sr}'); n = len(y)
    # frequency from phase of the fundamental via complex demodulation around expected f
    fe = 440 * 2 ** (8 / 1200); t = np.arange(n) / sr
    best = max(((abs((y * np.exp(-2j*np.pi*fq*t)).sum()), fq) for fq in np.linspace(fe - 0.05, fe + 0.05, 2001)))
    print(f'sr {sr}: measured {best[1]:.4f} Hz (error {best[1]-fe:+.4f} Hz)')
print('\n== 4. envelopes vs the Web Audio formulas evaluated at frame times')
def env_formula(sr, n, t, dur, A, D_, S, R, pk, conv='time'):
    tau = np.arange(n) / sr; v = np.zeros(n); end = t + dur + R * 1.5 + 0.05
    def envAt(dt):
        if dt <= 0: return 0.0
        if dt < A: return pk * dt / A
        return pk * S + (pk - pk * S) * np.exp(-(dt - A) / (D_ / 4))
    for i, x in enumerate(tau):
        if x < t: v[i] = 0
        elif dur <= A and x < t + dur: v[i] = pk * (x - t) / A
        elif x < t + A and dur > A: v[i] = pk * (x - t) / A
        elif x < t + dur: v[i] = pk * S + (pk - pk * S) * np.exp(-(x - (t + A)) / (D_ / 4))
        else: v[i] = envAt(dur) * np.exp(-(x - (t + dur)) / (R / 4))
        if x >= end: v[i] = 0
    return v
envs = {'lead': (0.0123456, 0.4, 0.008, 0.4, 0.75, 0.28, 0.5), 'bass': (0.0203, 0.15, 0.003, 0.25, 0.55, 0.08, 0.6),
        'pad': (0.0111, 1.1, 0.7, 1.2, 0.85, 1.8, 0.45), 'pluck': (0.0177, 0.12, 0.002, 0.25, 0.0, 0.2, 0.5),
        'short': (0.0101, 0.002, 0.005, 0.3, 0.7, 0.2, 0.5)}
for sr in (44100, 48000):
    for k, p in envs.items():
        y = ld(f'env_{sr}_{k}'); v = env_formula(sr, len(y), *p); e = np.abs(y - v)
        t, dur, A, D_, S, R, pk = p; i = int(np.argmax(e))
        nz = np.nonzero(y)[0]
        print(f'sr {sr} {k:5s}: max err {e.max():.2e} at frame {i} (t*sr={t*sr:.3f}, rel={(t+dur)*sr:.3f}, end={(t+dur+R*1.5+.05)*sr:.3f}); first/last nonzero {nz[0]}/{nz[-1]}; err excluding 2 frames around events {np.sort(e)[-5:].round(7)}')
print('\n== 5. biquad impulse responses vs the cookbook (double precision)')
def cook(ty, f, q, sr):
    w0 = 2 * np.pi * f / sr; cw, sw = np.cos(w0), np.sin(w0)
    if ty in ('lowpass', 'highpass'): Q = 10 ** (q / 20); al = sw / (2 * Q)
    else: al = sw / (2 * q)
    if ty == 'lowpass': bb = [(1 - cw) / 2, 1 - cw, (1 - cw) / 2]
    elif ty == 'highpass': bb = [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2]
    else: bb = [al, 0, -al]
    aa = [1 + al, -2 * cw, 1 - al]; return np.array(bb) / aa[0], np.array(aa) / aa[0]
worst = 0
for sr in (44100, 48000):
    for ty, q in (('lowpass', 0), ('lowpass', 3), ('lowpass', 7), ('lowpass', 20), ('highpass', 3), ('bandpass', 0.6), ('bandpass', 7.6)):
        for f in (100, 1000, 5000, 15000):
            y = ld(f'bq_{sr}_{ty}_{q}_{f}'); imp = np.zeros(len(y)); imp[0] = 1; bb, aa = cook(ty, f, q, sr)
            r = lfilter(bb, aa, imp); worst = max(worst, np.abs(y - r).max())
print(f'max abs IR difference over all 56 cases: {worst:.2e}')
print('\n== 6. filter envelope sweep: does Chrome update coefficients every sample?')
for sr in (44100, 48000):
    y, x = ld(f'sweep_{sr}_out'), ld(f'sweep_{sr}_in'); n = len(y)
    f0, cut, tau, q = 11146.4, 2600, 0.35 / 3, 3
    def run(fk):
        out = np.zeros(n); x1 = x2 = y1 = y2 = 0.0
        for i in range(n):
            bb, aa = cook('lowpass', fk[i], q, sr)
            o = bb[0]*x[i] + bb[1]*x1 + bb[2]*x2 - aa[1]*y1 - aa[2]*y2
            x2, x1, y2, y1 = x1, x[i], y1, o; out[i] = o
        return out
    tt = np.arange(n) / sr
    exact = cut + (f0 - cut) * np.exp(-tt / tau)
    rec = np.empty(n); v = f0; c = 1 - np.exp(-1 / (sr * tau))
    for i in range(n): rec[i] = v; v += (cut - v) * c
    block = np.repeat(exact[::128], 128)[:n]
    for name, fk in (('per-sample exact', exact), ('per-sample recursion', rec), ('per-128-block', block)):
        e = y - run(fk); print(f'sr {sr} {name:22s}: error rms {20*np.log10(np.sqrt((e**2).mean())/np.sqrt((y**2).mean())):.1f} dB')
