import os, numpy as np, pathlib, math
D = pathlib.Path(os.environ.get('DAWG_MEASURE') or pathlib.Path(__file__).resolve().parent / 'out')
ld = lambda n: np.fromfile(D / (n + '.f32'), dtype=np.float32).astype(np.float64)
def envAt(dt, A, D_, S, pk):
    if dt <= 0: return 0.0
    if dt < A: return pk * dt / A
    return pk * S + (pk - pk * S) * math.exp(-(dt - A) / (D_ / 4))
def chrome_env(sr, n, t, dur, A, D_, S, R, pk):
    """Chrome AudioParam timeline as measured: a SetTarget that follows a linear ramp starts from the
    ramp's last rendered sample (not the ramp's end value); a SetTarget that follows a SetValue starts
    from that value. Within a segment the curve is the continuous formula sampled at frame times."""
    v = np.zeros(n); end = t + dur + R * 1.5 + 0.05; tauD, tauR, tgt = D_ / 4, R / 4, pk * S
    ceilf = lambda x: math.ceil(x * sr - 1e-9)
    k0, kA, kR, kE = ceilf(t), ceilf(t + A), ceilf(t + dur), ceilf(end)
    ramp = lambda k: pk * ((k / sr) - t) / A
    for k in range(k0, min(n, kE)):
        tau = k / sr
        if dur <= A:
            if k < kR: val = ramp(k)
            else:
                V0 = ramp(kR - 1) if kR - 1 >= k0 else 0.0
                val = V0 * math.exp(-(tau - (t + dur)) / tauR)
        elif k < kA: val = ramp(k)
        elif k < kR:
            V0 = ramp(kA - 1) if kA - 1 >= k0 else 0.0
            val = tgt + (V0 - tgt) * math.exp(-(tau - (t + A)) / tauD)
        else:
            val = envAt(dur, A, D_, S, pk) * math.exp(-(tau - (t + dur)) / tauR)
        v[k] = val
    return v
envs = {'lead': (0.0123456, 0.4, 0.008, 0.4, 0.75, 0.28, 0.5), 'bass': (0.0203, 0.15, 0.003, 0.25, 0.55, 0.08, 0.6),
        'pad': (0.0111, 1.1, 0.7, 1.2, 0.85, 1.8, 0.45), 'pluck': (0.0177, 0.12, 0.002, 0.25, 0.0, 0.2, 0.5),
        'short': (0.0101, 0.002, 0.005, 0.3, 0.7, 0.2, 0.5)}
worst = 0
for sr in (44100, 48000):
    for k, p in envs.items():
        y = ld(f'env_{sr}_{k}'); m = chrome_env(sr, len(y), *p); e = np.abs(y - m); i = int(np.argmax(e))
        worst = max(worst, e.max())
        print(f'{sr} {k:5s}: max err {e.max():.2e} at frame {i} (value {y[i]:.6f})')
print(f'worst {worst:.2e}')
# held note: adsrStart then cancelAndHoldAtTime(tr) + setTarget(0, tr, R/4)
for sr in (44100, 48000):
    t, tr, A, D_, S, R, pk = 0.0105, 0.3333, 0.01, 0.3, 0.7, 0.2, 0.5
    y = ld(f'held_{sr}'); n = len(y); m = np.zeros(n); tauD, tauR, tgt = D_ / 4, R / 4, pk * S
    ceilf = lambda x: math.ceil(x * sr - 1e-9)
    k0, kA, kT, kE = ceilf(t), ceilf(t + A), ceilf(tr), ceilf(tr + R * 1.5 + 0.05)
    V0d = pk * (((kA - 1) / sr) - t) / A
    dec = lambda tau: tgt + (V0d - tgt) * math.exp(-(tau - (t + A)) / tauD)
    for hold_rule in ('value-at-tr', 'last-sample'):
        for k in range(k0, min(n, kE)):
            tau = k / sr
            if k < kA: m[k] = pk * (tau - t) / A
            elif k < kT: m[k] = dec(tau)
            else:
                Vh = dec(tr) if hold_rule == 'value-at-tr' else dec((kT - 1) / sr)
                m[k] = Vh * math.exp(-(tau - tr) / tauR)
        print(f'held {sr} hold={hold_rule:11s}: max err {np.abs(y - m).max():.2e}')
