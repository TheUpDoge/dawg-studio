//! The DAWG synth, voice for voice the same as playSynth() in src/js/02-audio.js, with
//! Web Audio's math as measured in Chrome (see calibration/README.md):
//!
//! * oscillators: Chrome's band-limited tables (tables.rs), double-precision phase,
//!   float step, start phase offset by the fraction of a sample the note starts after.
//! * envelope: the AudioParam curves adsrNote()/adsrStart()/adsrRelease() build, sampled
//!   at exact frame times. Like Chrome, a curve that follows a linear ramp starts from the
//!   ramp's last rendered sample, and a sample that lands exactly on a ramp's end belongs
//!   to the ramp. Matches Chrome to 7e-7.
//! * filter: the Audio EQ Cookbook biquad Web Audio uses, coefficients recomputed every
//!   sample while the filter envelope moves (as Chrome does), direct form I in double.
//!
//! Timing: an event at time t (seconds) lands on the first frame at or after t*sr, and its
//! curves are evaluated at exact frame times from t, so nothing depends on block sizes.

use crate::tables::{Tables, SINE};
use libm::{ceil, exp, exp2f, floor, pow};

pub const PARAM_COUNT: usize = 19;
pub const PARAM_SLOTS: usize = 64;
pub const MAX_VOICES: usize = 256;
/// Sounding voices per channel; the oldest is faded out (8 ms, like a stop) past this.
pub const VOICE_CAP: usize = 192;
pub const MAX_OSC: usize = 9;
pub const QUEUE: usize = 512;
pub const MAX_BLOCK: usize = 1024;
/// Frames: an event within this of a sample boundary counts as on it.
pub const TOL: f64 = 1e-6;

// Parameter slots, in the order the worklet writes them.
pub const P_WAVE1: usize = 0; // 0 saw, 1 square, 2 triangle, 3 sine, 4 pulse25, 5 pulse12
pub const P_WAVE2: usize = 1; // -1 off, else as wave1
pub const P_SEMI2: usize = 2;
pub const P_DETUNE: usize = 3;
pub const P_MIX: usize = 4;
pub const P_UNI: usize = 5;
pub const P_SPREAD: usize = 6;
pub const P_SUB: usize = 7;
pub const P_OCT: usize = 8;
pub const P_FTYPE: usize = 9; // 0 lowpass, 1 highpass, 2 bandpass
pub const P_CUTOFF: usize = 10;
pub const P_RES: usize = 11;
pub const P_ENVAMT: usize = 12;
pub const P_FDECAY: usize = 13;
pub const P_ATTACK: usize = 14;
pub const P_DECAY: usize = 15;
pub const P_SUSTAIN: usize = 16;
pub const P_RELEASE: usize = 17;
pub const P_GAIN: usize = 18;

/// The Init preset (INST.synth defaults in 02-audio.js).
pub const DEFAULTS: [f64; PARAM_COUNT] =
    [0.0, 1.0, 0.0, 8.0, 0.5, 1.0, 12.0, 0.0, 0.0, 0.0, 2400.0, 2.0, 0.35, 0.3, 0.005, 0.3, 0.7, 0.2, 0.5];
const LO: [f64; PARAM_COUNT] =
    [0.0, -1.0, -24.0, 0.0, 0.0, 1.0, 0.0, 0.0, -2.0, 0.0, 40.0, 0.0, 0.0, 0.01, 0.002, 0.01, 0.0, 0.01, 0.0];
const HI: [f64; PARAM_COUNT] =
    [5.0, 5.0, 24.0, 50.0, 1.0, 4.0, 50.0, 1.0, 2.0, 2.0, 18000.0, 20.0, 1.0, 3.0, 3.0, 3.0, 1.0, 5.0, 1.0];
const INT: [bool; PARAM_COUNT] = [
    true, true, true, false, false, true, false, false, true, true, false, false, false, false, false, false, false,
    false, false,
];

/// Clamp every value to its control's range; anything not finite gets the default.
pub fn sanitize(src: &[f64; PARAM_COUNT]) -> [f64; PARAM_COUNT] {
    let mut p = DEFAULTS;
    for i in 0..PARAM_COUNT {
        let v = src[i];
        if v.is_finite() {
            let v = if v < LO[i] {
                LO[i]
            } else if v > HI[i] {
                HI[i]
            } else {
                v
            };
            p[i] = if INT[i] { floor(v + 0.5) } else { v }; // Math.round
        }
    }
    p
}

const ATT: u8 = 0;
const DEC: u8 = 1;
const REL: u8 = 2;
pub const LP: u8 = 0;
pub const HP: u8 = 1;
pub const BP: u8 = 2;
pub const EV_ON: u8 = 0;
pub const EV_OFF: u8 = 1;
pub const EV_KILL: u8 = 2;

/// Counters a host can read: late events, voices faded at the cap, hard steals, queue
/// refusals, blocks reset for a non-finite sample, events rejected as invalid.
pub const ST_LATE: usize = 0;
pub const ST_CAPPED: usize = 1;
pub const ST_STOLEN: usize = 2;
pub const ST_QFULL: usize = 3;
pub const ST_RESET: usize = 4;
pub const ST_BAD: usize = 5;

/// One OscillatorNode: phase in table samples (double), a float step per sample.
#[derive(Clone, Copy)]
pub struct Osc {
    pub v: f64,
    pub incr: f32,
    pub fade: f32,
    pub gain: f32,
    pub hi: u16,
    pub lo: u16,
    pub wave: u8,
}

impl Osc {
    /// This sample, then advance one frame (Chrome's linear interpolation and wrap).
    #[inline(always)]
    pub fn tick(&mut self, tb: &Tables, n_tab: f64) -> f32 {
        let s = tb.sample(self.wave, self.hi, self.lo, self.fade, self.v);
        self.v += self.incr as f64;
        if self.v >= n_tab {
            self.v -= n_tab;
        }
        s
    }

    /// Put the phase where it is `pos` frames after the oscillator's true start.
    pub fn seek(&mut self, pos: f64, n_tab: f64) {
        let x = pos * self.incr as f64;
        self.v = x - floor(x / n_tab) * n_tab;
    }
}

/// The amplitude envelope of one note (the gain AudioParam of playSynth's `env` node).
#[derive(Clone, Copy)]
pub struct Env {
    pub stage: u8,
    pub held: bool,
    /// Start frame minus true start, [0, 1): the first sample is this far into the note.
    pub e0: f64,
    ramp_v: f64,
    ramp_fr: f64,
    /// Last frame (counted from the start frame) that belongs to the ramp.
    pub ja_last: i64,
    a_fr: f64,
    tgt: f64,
    v0d: f64,
    itd: f64,
    c_d: f64,
    d: f64,
    itr: f64,
    c_r: f64,
    rel_fr: f64,
    /// First release frame (i64::MAX while a key is held).
    pub jr: i64,
    v0r: f64,
    r: f64,
    end_add: f64,
    /// First silent frame: the sources stop here (i64::MAX while held).
    pub je: i64,
}

pub const ENV0: Env = Env {
    stage: 0,
    held: false,
    e0: 0.0,
    ramp_v: 0.0,
    ramp_fr: 1.0,
    ja_last: -1,
    a_fr: 1.0,
    tgt: 0.0,
    v0d: 0.0,
    itd: 0.0,
    c_d: 0.0,
    d: 0.0,
    itr: 0.0,
    c_r: 0.0,
    rel_fr: 0.0,
    jr: i64::MAX,
    v0r: 0.0,
    r: 0.0,
    end_add: 0.0,
    je: i64::MAX,
};

impl Env {
    /// adsrNote() (dur >= 0, seconds) or adsrStart() (dur < 0) for peak `pk`, with the
    /// times exactly as given (playSynth applies its minimums before calling this).
    #[allow(clippy::too_many_arguments)]
    pub fn new(pk: f64, a: f64, d: f64, s: f64, r: f64, dur: f64, e0: f64, sr: f64) -> Env {
        let mut e = ENV0;
        e.e0 = e0;
        e.tgt = (pk * s) as f32 as f64;
        e.a_fr = a * sr;
        e.itd = 1.0 / ((d / 4.0) * sr);
        e.c_d = exp(-e.itd);
        e.itr = 1.0 / ((r / 4.0) * sr);
        e.c_r = exp(-e.itr);
        e.end_add = (r * 1.5 + 0.05) * sr;
        e.ramp_v = pk as f32 as f64;
        e.ramp_fr = e.a_fr;
        if dur >= 0.0 {
            let rel = dur * sr;
            e.rel_fr = rel;
            if dur <= a {
                // linearRampToValueAtTime(pk * dur / A, t + dur), then setTargetAtTime(0, t + dur)
                e.ramp_v = (pk * dur / a) as f32 as f64;
                e.ramp_fr = rel;
                e.ja_last = floor(rel - e0 + TOL) as i64;
                e.jr = e.ja_last + 1;
                e.v0r = e.ramp_at(e.ja_last);
            } else {
                e.ja_last = floor(e.a_fr - e0 + TOL) as i64;
                e.jr = ceil(rel - e0 - TOL) as i64;
                e.v0r = env_at(dur, a, d, s, pk) as f32 as f64;
            }
            e.je = ceil(rel + e.end_add - e0 - TOL) as i64;
        } else {
            e.held = true;
            e.ja_last = floor(e.a_fr - e0 + TOL) as i64;
        }
        e.v0d = e.ramp_at(e.ja_last);
        e
    }

    /// The ramp's value at frame j (0 before the ramp has a sample).
    fn ramp_at(&self, j: i64) -> f64 {
        if j < 0 {
            return 0.0;
        }
        let x = self.ramp_v * ((j as f64 + self.e0) / self.ramp_fr);
        if x > self.ramp_v {
            self.ramp_v
        } else {
            x
        }
    }

    /// The value `pos` frames after the true start, ignoring any release.
    fn curve_at(&self, pos: f64) -> f64 {
        if pos <= self.ramp_fr + TOL {
            let x = self.ramp_v * (pos / self.ramp_fr);
            return if x > self.ramp_v {
                self.ramp_v
            } else if x < 0.0 {
                0.0
            } else {
                x
            };
        }
        self.tgt + (self.v0d - self.tgt) * exp(-(pos - self.a_fr) * self.itd)
    }

    /// Key up at `rel` frames after the true start (no earlier than frame j):
    /// cancelAndHoldAtTime + setTargetAtTime(0, t, R/4).
    pub fn release(&mut self, rel: f64, j: i64) {
        if !self.held {
            return;
        }
        // Frame j has not been rendered yet: a release after frame j-1 is on time. One that
        // is older (a late message) starts now, from the value the envelope has now.
        let now = j as f64 + self.e0;
        let rel = if rel > now - 1.0 { rel } else { now };
        self.held = false;
        self.rel_fr = rel;
        self.jr = ceil(rel - self.e0 - TOL) as i64;
        self.v0r = self.curve_at(rel) as f32 as f64;
        self.je = ceil(rel + self.end_add - self.e0 - TOL) as i64;
    }

    /// The value at frame j. Call once per frame, in order (the curves step recursively).
    #[inline(always)]
    pub fn next(&mut self, j: i64) -> f64 {
        let pos = j as f64 + self.e0;
        if j >= self.jr {
            if self.stage != REL {
                self.stage = REL;
                self.r = self.v0r * exp(-(pos - self.rel_fr) * self.itr);
            } else {
                self.r *= self.c_r;
            }
            self.r
        } else if j <= self.ja_last {
            let x = self.ramp_v * (pos / self.ramp_fr);
            if x > self.ramp_v {
                self.ramp_v
            } else {
                x
            }
        } else {
            if self.stage == ATT {
                self.stage = DEC;
                self.d = (self.v0d - self.tgt) * exp(-(pos - self.a_fr) * self.itd);
            } else {
                self.d *= self.c_d;
            }
            self.tgt + self.d
        }
    }
}

/// Web Audio's BiquadFilterNode: Audio EQ Cookbook coefficients, direct form I in double.
#[derive(Clone, Copy)]
pub struct Biquad {
    pub ftype: u8,
    /// Linear Q (lowpass/highpass take Q in dB in Web Audio; the caller converts).
    pub q: f64,
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    x1: f64,
    x2: f64,
    y1: f64,
    y2: f64,
}

pub const BIQUAD0: Biquad = Biquad { ftype: 0, q: 1.0, b0: 0.0, b1: 0.0, b2: 0.0, a1: 0.0, a2: 0.0, x1: 0.0, x2: 0.0, y1: 0.0, y2: 0.0 };

impl Biquad {
    fn set(&mut self, b0: f64, b1: f64, b2: f64, a1: f64, a2: f64) {
        self.b0 = b0;
        self.b1 = b1;
        self.b2 = b2;
        self.a1 = a1;
        self.a2 = a2;
    }

    /// Chrome's Biquad::SetLowpassParams / SetHighpassParams / SetBandpassParams, written
    /// with t = tan(w0 / 2) = N / D instead of sin and cos: the same coefficients (to about
    /// 1e-12), and only one division per update, which matters at one update per sample.
    pub fn coeffs(&mut self, freq: f64, sr: f64) {
        let c = freq / (0.5 * sr);
        let iq = 1.0 / self.q;
        match self.ftype {
            LP => {
                if c >= 1.0 {
                    self.set(1.0, 0.0, 0.0, 0.0, 0.0)
                } else if c > 0.0 {
                    let (n, d) = tan_nd(0.5 * core::f64::consts::PI * c);
                    let (n2, d2, ndq) = (n * n, d * d, n * d * iq);
                    let ia = 1.0 / (d2 + n2 + ndq);
                    self.set(n2 * ia, 2.0 * n2 * ia, n2 * ia, -2.0 * (d2 - n2) * ia, (d2 + n2 - ndq) * ia)
                } else {
                    self.set(0.0, 0.0, 0.0, 0.0, 0.0)
                }
            }
            HP => {
                if c >= 1.0 {
                    self.set(0.0, 0.0, 0.0, 0.0, 0.0)
                } else if c > 0.0 {
                    let (n, d) = tan_nd(0.5 * core::f64::consts::PI * c);
                    let (n2, d2, ndq) = (n * n, d * d, n * d * iq);
                    let ia = 1.0 / (d2 + n2 + ndq);
                    self.set(d2 * ia, -2.0 * d2 * ia, d2 * ia, -2.0 * (d2 - n2) * ia, (d2 + n2 - ndq) * ia)
                } else {
                    self.set(1.0, 0.0, 0.0, 0.0, 0.0)
                }
            }
            _ => {
                if c > 0.0 && c < 1.0 {
                    if self.q > 0.0 {
                        let (n, d) = tan_nd(0.5 * core::f64::consts::PI * c);
                        let (n2, d2, ndq) = (n * n, d * d, n * d * iq);
                        let ia = 1.0 / (d2 + n2 + ndq);
                        self.set(ndq * ia, 0.0, -ndq * ia, -2.0 * (d2 - n2) * ia, (d2 + n2 - ndq) * ia)
                    } else {
                        self.set(1.0, 0.0, 0.0, 0.0, 0.0)
                    }
                } else {
                    self.set(0.0, 0.0, 0.0, 0.0, 0.0)
                }
            }
        }
    }

    #[inline(always)]
    pub fn process(&mut self, x: f64) -> f64 {
        let y = self.b0 * x + self.b1 * self.x1 + self.b2 * self.x2 - self.a1 * self.y1 - self.a2 * self.y2;
        self.x2 = self.x1;
        self.x1 = x;
        self.y2 = self.y1;
        self.y1 = y;
        y
    }
}

#[derive(Clone, Copy)]
pub struct Voice {
    pub on: bool,
    fresh: bool,
    pub killed: bool,
    kstart: bool,
    fz: bool,
    nosc: u8,
    pub id: i32,
    pub age: u32,
    /// True start time, in absolute frames (fractional).
    pub t0: f64,
    /// Frames rendered since the start frame.
    pub j: i64,
    pub env: Env,
    // stop fade: setTargetAtTime(0, t, 0.008) on the voice's vca, sources stop 80 ms later
    kill_rel: f64,
    jk: i64,
    itk: f64,
    c_k: f64,
    km: f64,
    pub lvl: f32,
    mixg: f32,
    // filter frequency = cut + (f0 - cut) e^{-t/tau}
    cut: f64,
    exc0: f64,
    exc: f64,
    itf: f64,
    c_f: f64,
    pub filter: Biquad,
    osc: [Osc; MAX_OSC],
}

const OSC0: Osc = Osc { v: 0.0, incr: 0.0, fade: 0.0, gain: 0.0, hi: 0, lo: 0, wave: 0 };
pub const VOICE0: Voice = Voice {
    on: false,
    fresh: false,
    killed: false,
    kstart: false,
    fz: false,
    nosc: 0,
    id: 0,
    age: 0,
    t0: 0.0,
    j: 0,
    env: ENV0,
    kill_rel: 0.0,
    jk: i64::MAX,
    itk: 0.0,
    c_k: 0.0,
    km: 1.0,
    lvl: 0.0,
    mixg: 0.0,
    cut: 0.0,
    exc0: 0.0,
    exc: 0.0,
    itf: 0.0,
    c_f: 0.0,
    filter: BIQUAD0,
    osc: [OSC0; MAX_OSC],
};

fn clamp(x: f64, a: f64, b: f64) -> f64 {
    if x < a {
        a
    } else if x > b {
        b
    } else {
        x
    }
}

/// tan(x) for 0 < x < pi/2 as a ratio (N, D): the [7/6] Pade approximant on [0, pi/4]
/// (relative error below 1e-13 there) and tan(x) = 1 / tan(pi/2 - x) above it.
#[inline(always)]
pub fn tan_nd(x: f64) -> (f64, f64) {
    #[inline(always)]
    fn pade(x: f64) -> (f64, f64) {
        let x2 = x * x;
        let n = x * (135135.0 + x2 * (-17325.0 + x2 * (378.0 - x2)));
        let d = 135135.0 + x2 * (-62370.0 + x2 * (3150.0 - 28.0 * x2));
        (n, d)
    }
    if x <= core::f64::consts::FRAC_PI_4 {
        pade(x)
    } else {
        let (n, d) = pade(core::f64::consts::FRAC_PI_2 - x);
        (d, n)
    }
}

/// envAt() from 02-audio.js: the envelope's value dt seconds into a note.
pub fn env_at(dt: f64, a: f64, d: f64, s: f64, pk: f64) -> f64 {
    if dt <= 0.0 {
        return 0.0;
    }
    if dt < a {
        return (pk * dt) / a;
    }
    pk * s + (pk - pk * s) * exp(-(dt - a) / (d / 4.0))
}

/// mtof() from 01-util.js.
pub fn mtof(m: f64) -> f64 {
    440.0 * pow(2.0, (m - 69.0) / 12.0)
}

pub fn make_osc(tb: &Tables, wave: u8, freq: f32, detune: f32, gain: f32) -> Osc {
    // Chrome's OscillatorHandler::ProcessKRate: the frequency param's value is clamped to its
    // nominal range [-nyquist, nyquist] first, then multiplied in float by
    // exp2f(detune / 1200), clamped again, and turned into a float phase step. (Measured: a
    // 30 kHz oscillator detuned -1200 cents plays at 12 kHz at 48 kHz, not 15 kHz.) DAWG never
    // asks for a negative frequency, so below zero the engine plays nothing.
    let ny = tb.nyquist;
    let mut f = if freq > ny { ny } else { freq };
    f *= exp2f(detune / 1200.0);
    if !(f >= 0.0) {
        f = 0.0;
    }
    if f > ny {
        f = ny;
    }
    let (hi, lo, fade) = tb.select(f);
    Osc { v: 0.0, incr: f * tb.rate_scale, fade, gain, hi, lo, wave }
}

impl Voice {
    /// Set up a note the way playSynth() builds its nodes. `t0` is the true start in
    /// frames, `frame` the first frame at or after it, `dur` seconds (< 0: held).
    #[allow(clippy::too_many_arguments)]
    pub fn start(
        &mut self, p: &[f64; PARAM_COUNT], tb: &Tables, sr: f64, t0: f64, frame: i64, id: i32, age: u32, pitch: f64,
        vel: f64, dur: f64,
    ) {
        *self = VOICE0;
        self.on = true;
        self.fresh = true;
        self.id = id;
        self.age = age;
        self.t0 = t0;
        let e0 = frame as f64 - t0;
        let e0 = if e0 > 0.0 {
            if e0 < 1.0 {
                e0
            } else {
                0.999_999_999
            }
        } else {
            0.0
        };

        // oscillators: f = mtof(p + round(oct) * 12); unison detune spreads +-spread cents
        let f = mtof(pitch + p[P_OCT] * 12.0);
        let uni = p[P_UNI] as usize;
        let two = p[P_WAVE2] >= 0.0;
        let mix = p[P_MIX];
        let sub = p[P_SUB];
        let f2 = f * pow(2.0, p[P_SEMI2] / 12.0);
        let mut k = 0;
        for u in 0..uni {
            let det = if uni == 1 { 0.0 } else { ((u as f64 / (uni - 1) as f64) * 2.0 - 1.0) * p[P_SPREAD] };
            self.osc[k] = make_osc(tb, p[P_WAVE1] as u8, f as f32, det as f32, 1.0);
            k += 1;
            if two {
                self.osc[k] = make_osc(tb, p[P_WAVE2] as u8, f2 as f32, (det + p[P_DETUNE]) as f32, mix as f32);
                k += 1;
            }
        }
        if sub > 0.01 {
            self.osc[k] = make_osc(tb, SINE, (f / 2.0) as f32, 0.0, sub as f32);
            k += 1;
        }
        self.nosc = k as u8;
        self.mixg = (1.0 / (uni as f64 * (1.0 + if two { mix } else { 0.0 }) + sub)) as f32;

        // filter: key-tracked cutoff and an envelope from cut * 2^(envAmt * 6) back to cut
        let ft = p[P_FTYPE] as u8;
        let q32: f32 = if ft == 2 { (0.6 + p[P_RES]) as f32 } else { p[P_RES] as f32 };
        self.filter.ftype = ft;
        self.filter.q = if ft == 2 { q32 as f64 } else { pow(10.0, q32 as f64 / 20.0) };
        let cut = clamp(p[P_CUTOFF] * pow(2.0, (pitch - 60.0) / 24.0), 30.0, 18000.0);
        let f0 = clamp(cut * pow(2.0, p[P_ENVAMT] * 6.0), 30.0, 19000.0);
        self.cut = cut as f32 as f64;
        self.exc0 = (f0 as f32 as f64) - self.cut;
        let tau_f = if p[P_FDECAY] / 3.0 > 0.005 { p[P_FDECAY] / 3.0 } else { 0.005 };
        self.itf = 1.0 / (tau_f * sr);
        self.c_f = exp(-self.itf);

        // playSynth: A = max(0.003, attack), D = max(0.01, decay), R = max(0.01, release)
        let a = if p[P_ATTACK] > 0.003 { p[P_ATTACK] } else { 0.003 };
        let d = if p[P_DECAY] > 0.01 { p[P_DECAY] } else { 0.01 };
        let r = if p[P_RELEASE] > 0.01 { p[P_RELEASE] } else { 0.01 };
        self.env = Env::new(vel * p[P_GAIN], a, d, p[P_SUSTAIN], r, dur, e0, sr);
        self.itk = 1.0 / (0.008 * sr);
        self.c_k = exp(-self.itk);
    }

    pub fn held(&self) -> bool {
        self.env.held
    }

    /// Key up at absolute frame t.
    pub fn release_at(&mut self, t: f64) {
        if !self.killed {
            self.env.release(t - self.t0, self.j);
        }
    }

    /// Transport stop or voice cap: vca setTargetAtTime(0, t, 0.008), sources stop at t + 0.08.
    pub fn kill_at(&mut self, t: f64, sr: f64) {
        if self.killed {
            return;
        }
        // As for a release: on time if after the last rendered frame, otherwise from now.
        let now = self.j as f64 + self.env.e0;
        let mut kr = t - self.t0;
        if !(kr > now - 1.0) {
            kr = now;
        }
        self.killed = true;
        self.kill_rel = kr;
        self.jk = ceil(kr - self.env.e0 - TOL) as i64;
        let je = ceil(kr + 0.08 * sr - self.env.e0 - TOL) as i64;
        if je < self.env.je {
            self.env.je = je;
        }
    }

    /// Add this voice into out (one sample per element), advancing its state.
    pub fn render(&mut self, out: &mut [f32], tb: &Tables, sr: f64) {
        let n_tab = tb.n as f64;
        for o in out.iter_mut() {
            if self.j >= self.env.je {
                self.on = false;
                return;
            }
            let pos = self.j as f64 + self.env.e0;
            if self.fresh {
                // first rendered sample: phases and filter excursion from the true start time
                self.fresh = false;
                for k in 0..self.nosc as usize {
                    self.osc[k].seek(pos, n_tab);
                }
                self.exc = self.exc0 * exp(-pos * self.itf);
            }
            let env = self.env.next(self.j);
            let km = if self.killed && self.j >= self.jk {
                if !self.kstart {
                    self.kstart = true;
                    self.km = exp(-(pos - self.kill_rel) * self.itk);
                } else {
                    self.km *= self.c_k;
                }
                self.km
            } else {
                1.0
            };
            let mut s = 0.0f32;
            for k in 0..self.nosc as usize {
                let os = &mut self.osc[k];
                s += os.tick(tb, n_tab) * os.gain;
            }
            if !self.fz {
                let f = self.cut + self.exc;
                self.filter.coeffs(f, sr);
                self.exc *= self.c_f;
                if self.exc <= self.cut * 1e-7 {
                    self.fz = true; // the filter envelope has arrived: coefficients stay put
                }
            }
            let y = self.filter.process((s * self.mixg) as f64);
            *o += ((y as f32) * (env as f32)) * (km as f32);
            self.lvl = (env * km) as f32;
            self.j += 1;
        }
    }
}

#[derive(Clone, Copy)]
pub struct Event {
    pub kind: u8,
    pub slot: u8,
    pub frame: i64,
    /// Absolute time in frames.
    pub t: f64,
    pub dur: f64,
    pub id: i32,
    pub pitch: f32,
    pub vel: f32,
    pub seq: u32,
}
const EVENT0: Event = Event { kind: 0, slot: 0, frame: 0, t: 0.0, dur: 0.0, id: 0, pitch: 0.0, vel: 0.0, seq: 0 };

/// One synth channel: its parameter sets, voices, pending events and output block.
pub struct Synth {
    pub used: bool,
    pub params: [[f64; PARAM_COUNT]; PARAM_SLOTS],
    pub voices: [Voice; MAX_VOICES],
    q: [Event; QUEUE],
    qh: usize,
    qt: usize,
    pub out: [f32; MAX_BLOCK],
    age: u32,
    seq: u32,
    pub stats: [u32; 8],
}

impl Synth {
    pub fn reset(&mut self) {
        for s in self.params.iter_mut() {
            *s = DEFAULTS;
        }
        for v in self.voices.iter_mut() {
            *v = VOICE0;
        }
        for e in self.q.iter_mut() {
            *e = EVENT0;
        }
        self.qh = 0;
        self.qt = 0;
        for x in self.out.iter_mut() {
            *x = 0.0;
        }
        self.age = 0;
        self.seq = 0;
        self.stats = [0; 8];
    }

    pub fn queue_free(&self) -> usize {
        QUEUE - (self.qt - self.qh)
    }

    /// Queue an event, kept sorted by frame (then arrival). False if the queue is full.
    pub fn push(&mut self, mut ev: Event) -> bool {
        if self.qt == QUEUE && self.qh > 0 {
            let n = self.qt - self.qh;
            for i in 0..n {
                self.q[i] = self.q[self.qh + i];
            }
            self.qh = 0;
            self.qt = n;
        }
        if self.qt == QUEUE {
            self.stats[ST_QFULL] += 1;
            return false;
        }
        // A stop cancels the notes that were queued to start at or after it: the transport
        // has already scheduled them, and none of them may sound once it has stopped.
        if ev.kind == EV_KILL {
            let mut w = self.qh;
            for r in self.qh..self.qt {
                let e = self.q[r];
                if !(e.kind == EV_ON && e.frame >= ev.frame) {
                    self.q[w] = e;
                    w += 1;
                }
            }
            self.qt = w;
        }
        self.seq = self.seq.wrapping_add(1);
        ev.seq = self.seq;
        let mut i = self.qt;
        while i > self.qh && self.q[i - 1].frame > ev.frame {
            self.q[i] = self.q[i - 1];
            i -= 1;
        }
        self.q[i] = ev;
        self.qt += 1;
        true
    }

    /// Render n frames starting at absolute frame `frame0`, applying due events exactly.
    pub fn process(&mut self, frame0: i64, n: usize, tb: &Tables, sr: f64) -> i32 {
        let n = if n > MAX_BLOCK { MAX_BLOCK } else { n };
        for x in self.out[..n].iter_mut() {
            *x = 0.0;
        }
        let mut i = 0usize;
        while i < n {
            let now = frame0 + i as i64;
            while self.qh < self.qt && self.q[self.qh].frame <= now {
                let ev = self.q[self.qh];
                self.qh += 1;
                self.apply(ev, now, tb, sr);
            }
            let mut next = n;
            if self.qh < self.qt {
                let d = self.q[self.qh].frame - frame0;
                if d < n as i64 {
                    next = d as usize;
                }
            }
            for v in self.voices.iter_mut() {
                if v.on {
                    v.render(&mut self.out[i..next], tb, sr);
                }
            }
            i = next;
        }
        if self.qh == self.qt {
            self.qh = 0;
            self.qt = 0;
        }
        // A non-finite sample never reaches the speakers: silence the block and the voices.
        if self.out[..n].iter().any(|x| !x.is_finite()) {
            for x in self.out[..n].iter_mut() {
                *x = 0.0;
            }
            for v in self.voices.iter_mut() {
                v.on = false;
            }
            self.stats[ST_RESET] += 1;
        }
        self.voices.iter().filter(|v| v.on).count() as i32
    }

    fn apply(&mut self, ev: Event, now: i64, tb: &Tables, sr: f64) {
        if ev.frame < now {
            self.stats[ST_LATE] += 1;
        }
        match ev.kind {
            EV_ON => {
                let active = self.voices.iter().filter(|v| v.on && !v.killed).count();
                if active >= VOICE_CAP {
                    let mut k = usize::MAX;
                    for (i, v) in self.voices.iter().enumerate() {
                        if v.on && !v.killed && (k == usize::MAX || v.age < self.voices[k].age) {
                            k = i;
                        }
                    }
                    if k != usize::MAX {
                        self.voices[k].kill_at(ev.t, sr);
                        self.stats[ST_CAPPED] += 1;
                    }
                }
                let mut slot = self.voices.iter().position(|v| !v.on).unwrap_or(usize::MAX);
                if slot == usize::MAX {
                    let mut k = 0;
                    for i in 1..MAX_VOICES {
                        if self.voices[i].lvl < self.voices[k].lvl {
                            k = i;
                        }
                    }
                    slot = k;
                    self.stats[ST_STOLEN] += 1;
                }
                self.age = self.age.wrapping_add(1);
                let p = self.params[ev.slot as usize % PARAM_SLOTS];
                // A note that arrives after its time (a stalled message) starts now, whole: its
                // attack matters more than its first milliseconds of timing. Counted in ST_LATE.
                let (t0, frame) = if ev.frame < now { (now as f64, now) } else { (ev.t, ev.frame) };
                self.voices[slot].start(&p, tb, sr, t0, frame, ev.id, self.age, ev.pitch as f64, ev.vel as f64, ev.dur);
            }
            EV_OFF => {
                for v in self.voices.iter_mut() {
                    if v.on && v.held() && v.id == ev.id {
                        v.release_at(ev.t);
                    }
                }
            }
            _ => {
                for v in self.voices.iter_mut() {
                    if v.on {
                        v.kill_at(ev.t, sr);
                    }
                }
            }
        }
    }
}
