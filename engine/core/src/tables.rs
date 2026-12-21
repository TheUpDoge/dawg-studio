//! Band-limited wavetables, built the way Chrome builds them for OscillatorNode and
//! PeriodicWave (Blink's periodic_wave.cc), so the oscillators match Web Audio.
//! Checked against Chrome's own output at -91 to -133 dB: see calibration/.
//!
//! Per waveform there are `ranges` tables (3 per octave). Range r keeps the first
//! 2^(-r/3) * n/2 partials, every table is scaled by the peak of range 0, and an
//! oscillator crossfades between the two ranges around its pitch, exactly as Chrome.

use core::f64::consts::PI;

pub const SAW: u8 = 0;
pub const SQUARE: u8 = 1;
pub const TRIANGLE: u8 = 2;
pub const SINE: u8 = 3;
pub const PULSE25: u8 = 4;
pub const PULSE12: u8 = 5;
pub const WAVES: usize = 6;
pub const MAX_N: usize = 4096;
pub const MAX_RANGES: usize = 36;
/// DAWG's pulseWave() hands createPeriodicWave() 48 coefficients.
const PULSE_COMPONENTS: usize = 48;

pub struct Tables {
    /// Table length: Chrome uses 2048 up to 24 kHz and 4096 up to 88.2 kHz. Above that
    /// Chrome switches to 16384; this engine stays at 4096 (full band down to 23 Hz at 96 kHz).
    pub n: usize,
    pub ranges: usize,
    /// Lowest fundamental that still gets every partial: nyquist / (n / 2).
    pub lowest: f32,
    /// n / sample rate: turns a frequency into a table step per sample.
    pub rate_scale: f32,
    pub nyquist: f32,
    /// [wave][range][sample], with one guard sample (= sample 0) at index n.
    pub data: [[[f32; MAX_N + 1]; MAX_RANGES]; WAVES],
    re: [f64; MAX_N],
    im: [f64; MAX_N],
    tw: [(f64, f64); MAX_N / 2],
}

/// Fourier coefficients (cosine, sine) of partial k, computed the way the browser does:
/// Chrome's GenerateBasicWaveform() in float for the built-in shapes, and DAWG's
/// pulseWave() in double, stored in a Float32Array.
pub fn coeff(wave: u8, k: usize, half: usize) -> (f32, f32) {
    match wave {
        PULSE25 | PULSE12 => {
            if k == 0 || k >= PULSE_COMPONENTS {
                return (0.0, 0.0);
            }
            let duty = if wave == PULSE25 { 0.25 } else { 0.125 };
            let kk = k as f64;
            let a = (2.0 / (kk * PI)) * libm::sin(2.0 * PI * kk * duty);
            let b = (2.0 / (kk * PI)) * (1.0 - libm::cos(2.0 * PI * kk * duty));
            (a as f32, b as f32)
        }
        _ => {
            if k == 0 || k >= half {
                return (0.0, 0.0);
            }
            let pf: f32 = 2.0 / (k as f32 * core::f32::consts::PI);
            let b: f32 = match wave {
                SINE => {
                    if k == 1 {
                        1.0
                    } else {
                        0.0
                    }
                }
                SQUARE => {
                    if k & 1 == 1 {
                        2.0 * pf
                    } else {
                        0.0
                    }
                }
                SAW => pf * if k & 1 == 1 { 1.0 } else { -1.0 },
                TRIANGLE => {
                    if k & 1 == 1 {
                        2.0 * (pf * pf) * if ((k - 1) >> 1) & 1 == 1 { -1.0 } else { 1.0 }
                    } else {
                        0.0
                    }
                }
                _ => 0.0,
            };
            (0.0, b)
        }
    }
}

/// How many coefficient bins range r keeps: partials 1 .. keep_end-1.
pub fn keep_end(range: usize, components: usize, half: usize) -> usize {
    // Chrome: cents_to_cull = range * 400 (float); culling_scale = pow(2, -cents/1200)
    // (double pow, stored as float); partials = (unsigned)(culling_scale * half).
    let cents: f32 = range as f32 * 400.0;
    let x: f32 = -cents / 1200.0;
    let scale = libm::pow(2.0, x as f64) as f32;
    let partials = (scale * half as f32) as usize;
    components.min(partials + 1)
}

impl Tables {
    pub fn build(&mut self, sample_rate: f32) {
        let n = if sample_rate <= 24000.0 { 2048 } else { 4096 };
        self.n = n;
        self.ranges = (0.5f32 + 3.0 * libm::log2f(n as f32)) as usize;
        let half = n / 2;
        self.nyquist = 0.5 * sample_rate;
        self.lowest = self.nyquist / half as f32;
        self.rate_scale = n as f32 / sample_rate;
        for k in 0..half {
            let a = 2.0 * PI * k as f64 / n as f64;
            self.tw[k] = (libm::cos(a), libm::sin(a));
        }
        for w in 0..WAVES as u8 {
            self.build_wave(w);
        }
    }

    /// Two ranges per inverse FFT: table A in the real part, table B in the imaginary part.
    fn build_wave(&mut self, w: u8) {
        let n = self.n;
        let half = n / 2;
        let comps = if w == PULSE25 || w == PULSE12 { PULSE_COMPONENTS.min(half) } else { half };
        let mut scale: f32 = 1.0;
        let mut r = 0;
        while r < self.ranges {
            let rb = if r + 1 < self.ranges { r + 1 } else { usize::MAX };
            let ka = keep_end(r, comps, half);
            let kb = if rb == usize::MAX { 0 } else { keep_end(rb, comps, half) };
            for i in 0..n {
                self.re[i] = 0.0;
                self.im[i] = 0.0;
            }
            for k in 1..ka.max(kb) {
                // Z[k] = cos coeff - i * sin coeff, so Re(sum Z[k] e^{+i theta k}) = sum a cos + b sin.
                let (cr, ci) = coeff(w, k, half);
                let za = if k < ka { (cr as f64, -(ci as f64)) } else { (0.0, 0.0) };
                let zb = if k < kb { (cr as f64, -(ci as f64)) } else { (0.0, 0.0) };
                // H[k] = (Za + i Zb) / 2 and H[n-k] = (conj Za + i conj Zb) / 2 keep both tables real.
                self.re[k] = 0.5 * (za.0 - zb.1);
                self.im[k] = 0.5 * (za.1 + zb.0);
                self.re[n - k] = 0.5 * (za.0 + zb.1);
                self.im[n - k] = 0.5 * (-za.1 + zb.0);
            }
            self.ifft();
            if r == 0 {
                // Chrome normalizes every range by the peak of the first (fullest) table.
                let mut peak: f32 = 0.0;
                for i in 0..n {
                    let v = (self.re[i] as f32).abs();
                    if v > peak {
                        peak = v;
                    }
                }
                scale = if peak > 0.0 { 1.0 / peak } else { 1.0 };
            }
            for i in 0..n {
                self.data[w as usize][r][i] = (self.re[i] as f32) * scale;
            }
            self.data[w as usize][r][n] = self.data[w as usize][r][0];
            if rb != usize::MAX {
                for i in 0..n {
                    self.data[w as usize][rb][i] = (self.im[i] as f32) * scale;
                }
                self.data[w as usize][rb][n] = self.data[w as usize][rb][0];
            }
            r += 2;
        }
    }

    /// In-place radix-2 inverse FFT (e^{+i}), unscaled.
    fn ifft(&mut self) {
        let n = self.n;
        let mut j = 0usize;
        for i in 1..n {
            let mut bit = n >> 1;
            while j & bit != 0 {
                j ^= bit;
                bit >>= 1;
            }
            j |= bit;
            if i < j {
                self.re.swap(i, j);
                self.im.swap(i, j);
            }
        }
        let mut len = 2;
        while len <= n {
            let step = n / len;
            let h = len / 2;
            let mut s = 0;
            while s < n {
                for k in 0..h {
                    let (wr, wi) = self.tw[k * step];
                    let a = s + k;
                    let b = a + h;
                    let tr = self.re[b] * wr - self.im[b] * wi;
                    let ti = self.re[b] * wi + self.im[b] * wr;
                    self.re[b] = self.re[a] - tr;
                    self.im[b] = self.im[a] - ti;
                    self.re[a] += tr;
                    self.im[a] += ti;
                }
                s += len;
            }
            len <<= 1;
        }
    }

    /// The two tables around a pitch and the crossfade between them (Chrome's
    /// WaveDataForFundamentalFrequency, float math). Returns (more partials, fewer, fade).
    pub fn select(&self, freq: f32) -> (u16, u16, f32) {
        let f = freq.abs();
        let ratio: f32 = if f > 0.0 { f / self.lowest } else { 0.5 };
        let cents: f32 = libm::log2f(ratio) * 1200.0;
        let mut pr: f32 = 1.0 + cents / (1200.0f32 / 3.0);
        pr = pr.max(0.0);
        pr = pr.min((self.ranges - 1) as f32);
        let r1 = pr as usize;
        let r2 = if r1 < self.ranges - 1 { r1 + 1 } else { r1 };
        (r1 as u16, r2 as u16, pr - r1 as f32)
    }

    /// One oscillator sample: linear interpolation inside both tables, then the crossfade.
    #[inline(always)]
    pub fn sample(&self, wave: u8, hi: u16, lo: u16, fade: f32, phase: f64) -> f32 {
        let i0 = phase as u32 as usize;
        let fr: f32 = (phase as f32) - (i0 as f32);
        let th = &self.data[wave as usize][hi as usize];
        let tl = &self.data[wave as usize][lo as usize];
        let sh = (1.0 - fr) * th[i0] + fr * th[i0 + 1];
        let sl = (1.0 - fr) * tl[i0] + fr * tl[i0 + 1];
        (1.0 - fade) * sh + fade * sl
    }
}
