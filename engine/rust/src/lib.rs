//! DAWG Studio engine spike: the Rust twin of engine/c/dsp.c (MIT).
//!
//! Same voice, same sequencer, same float operations in the same order, so it
//! renders bit-identical samples to the C build (engine/test/run_bench.py checks this).
//! No allocation and no std on wasm32, so it is safe on the audio thread.
//!
//! Native:      cargo run --release --bin render -- events.bin out.f32
//! WebAssembly: rustup target add wasm32-unknown-unknown
//!              cargo build --release --lib --target wasm32-unknown-unknown
//!              -> target/wasm32-unknown-unknown/release/dawg_engine.wasm
//!              (--lib: the native harness uses std's panic handler, the wasm lib has its own)
//!              (load it into the bench page with "Load engine.wasm")
#![cfg_attr(target_arch = "wasm32", no_std)]

pub const MAX_VOICES: usize = 256;
pub const MAX_EVENTS: usize = 16384;
pub const BLOCK: usize = 128;
const CTRL: u32 = 16; // filter coefficients are recomputed every 16 samples

/// One note: start and length in samples, frequency in Hz, velocity 0..1.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct Event {
    pub start: u32,
    pub len: u32,
    pub freq: f32,
    pub vel: f32,
}

#[derive(Clone, Copy)]
struct Voice {
    on: bool,
    stage: u8, // 0 attack, 1 decay/sustain, 2 release
    pos: u32,
    len: u32,
    end: u32,
    p1: f32,
    p2: f32,
    d1: f32,
    d2: f32,
    env: f32,
    pk: f32,
    tgt: f32,
    cut: f32,
    exc: f32,
    ic1: f32,
    ic2: f32,
    a1: f32,
    a2: f32,
    a3: f32,
}

const OFF: Voice = Voice {
    on: false, stage: 0, pos: 0, len: 0, end: 0, p1: 0.0, p2: 0.0, d1: 0.0, d2: 0.0, env: 0.0,
    pk: 0.0, tgt: 0.0, cut: 0.0, exc: 0.0, ic1: 0.0, ic2: 0.0, a1: 0.0, a2: 0.0, a3: 0.0,
};
const NO_EVENT: Event = Event { start: 0, len: 0, freq: 0.0, vel: 0.0 };

/// Per-sample-rate constants, copied into the voice loop.
#[derive(Clone, Copy)]
struct Consts {
    inv_sr: f32,
    pi_sr: f32,
    inv_a: f32,
    c_d: f32,
    c_r: f32,
    c_f: f32,
    fmax: f32,
    tail: u32,
}

pub struct Engine {
    v: [Voice; MAX_VOICES],
    pub ev: [Event; MAX_EVENTS],
    pub out: [f32; BLOCK],
    nev: usize,
    evi: usize,
    frame: u32,
    k: Consts,
}

// Polynomials instead of libm, identical to dsp.c.
#[inline(always)]
fn sin_p(x: f32) -> f32 {
    let x2 = x * x;
    x * (1.0 + x2 * (-0.16666667 + x2 * (0.008333334 + x2 * (-0.0001984127 + x2 * (2.7557319e-06 + x2 * -2.5052108e-08)))))
}
#[inline(always)]
fn cos_p(x: f32) -> f32 {
    let x2 = x * x;
    1.0 + x2 * (-0.5 + x2 * (0.041666668 + x2 * (-0.0013888889 + x2 * (2.4801587e-05 + x2 * (-2.7557319e-07 + x2 * 2.0876757e-09)))))
}
#[inline(always)]
fn expneg(y: f32) -> f32 {
    1.0 + y * (-1.0 + y * (0.5 + y * (-0.16666667 + y * (0.041666668 + y * -0.008333334))))
}
/// Bit-trick guess plus 3 Newton steps; only used at note on. (core has no f32::sqrt.)
fn sqrt_n(x: f32) -> f32 {
    let mut y = f32::from_bits(0x1fbd1df5u32.wrapping_add(x.to_bits() >> 1));
    y = 0.5 * (y + x / y);
    y = 0.5 * (y + x / y);
    y = 0.5 * (y + x / y);
    y
}
#[inline(always)]
fn blep(t: f32, dt: f32) -> f32 {
    if t < dt {
        let x = t / dt;
        return x + x - x * x - 1.0;
    }
    if t > 1.0 - dt {
        let x = (t - 1.0) / dt;
        return x * x + x + x + 1.0;
    }
    0.0
}

/// Render one voice into out[a..b). Returns false once the voice is finished.
fn run(v: &mut Voice, out: &mut [f32; BLOCK], a: usize, b: usize, k: &Consts) -> bool {
    let mut stage = v.stage;
    let mut pos = v.pos;
    let (len, end) = (v.len, v.end);
    let (mut p1, mut p2, mut env, mut exc) = (v.p1, v.p2, v.env, v.exc);
    let (mut ic1, mut ic2, mut a1, mut a2, mut a3) = (v.ic1, v.ic2, v.a1, v.a2, v.a3);
    let (d1, d2, pk, tgt, cut) = (v.d1, v.d2, v.pk, v.tgt, v.cut);
    for o in out[a..b].iter_mut() {
        if pos == len {
            stage = 2;
        }
        if pos == end {
            v.on = false;
            return false;
        }
        if stage == 0 {
            let x = pos as f32 * k.inv_a;
            if x >= 1.0 {
                stage = 1;
                env = pk;
            } else {
                env = pk * x;
            }
        } else if stage == 1 {
            env = tgt + (env - tgt) * k.c_d;
        } else {
            env = env * k.c_r;
        }
        if pos & (CTRL - 1) == 0 {
            let mut fc = cut + exc;
            exc = exc * k.c_f;
            if fc > k.fmax {
                fc = k.fmax;
            }
            let x = fc * k.pi_sr;
            let g = sin_p(x) / cos_p(x);
            a1 = 1.0 / (1.0 + g * (g + 0.7943282));
            a2 = g * a1;
            a3 = g * a2;
        }
        let s1 = 2.0 * p1 - 1.0 - blep(p1, d1);
        let mut q = if p2 < 0.5 { 1.0 } else { -1.0 };
        let mut p3 = p2 + 0.5;
        if p3 >= 1.0 {
            p3 = p3 - 1.0;
        }
        q = q + blep(p2, d2) - blep(p3, d2);
        let m = (s1 + 0.5 * q) * 0.6666667;
        p1 = p1 + d1;
        if p1 >= 1.0 {
            p1 = p1 - 1.0;
        }
        p2 = p2 + d2;
        if p2 >= 1.0 {
            p2 = p2 - 1.0;
        }
        let v3 = m - ic2;
        let v1 = a1 * ic1 + a2 * v3;
        let v2 = ic2 + a2 * ic1 + a3 * v3;
        ic1 = 2.0 * v1 - ic1;
        ic2 = 2.0 * v2 - ic2;
        *o = *o + v2 * env;
        pos += 1;
    }
    v.stage = stage;
    v.pos = pos;
    v.p1 = p1;
    v.p2 = p2;
    v.env = env;
    v.exc = exc;
    v.ic1 = ic1;
    v.ic2 = ic2;
    v.a1 = a1;
    v.a2 = a2;
    v.a3 = a3;
    true
}

impl Engine {
    pub const fn new() -> Self {
        Engine {
            v: [OFF; MAX_VOICES],
            ev: [NO_EVENT; MAX_EVENTS],
            out: [0.0; BLOCK],
            nev: 0,
            evi: 0,
            frame: 0,
            k: Consts { inv_sr: 0.0, pi_sr: 0.0, inv_a: 0.0, c_d: 0.0, c_r: 0.0, c_f: 0.0, fmax: 0.0, tail: 0 },
        }
    }

    pub fn init(&mut self, sr: f32) {
        let inv_sr = 1.0 / sr;
        self.k = Consts {
            inv_sr,
            pi_sr: 3.14159265 * inv_sr,
            inv_a: 1.0 / (0.005 * sr),
            c_d: expneg(1.0 / (0.075 * sr)),
            c_r: expneg(1.0 / (0.05 * sr)),
            c_f: expneg(16.0 / (0.1 * sr)),
            fmax: 0.45 * sr,
            tail: (0.35 * sr + 0.5) as u32,
        };
        self.reset_voices();
        self.nev = 0;
        self.evi = 0;
        self.frame = 0;
    }

    fn reset_voices(&mut self) {
        for v in self.v.iter_mut() {
            v.on = false;
        }
    }

    /// Use the first n events of `ev` (sorted by start) and rewind to frame 0.
    pub fn set_events(&mut self, n: i32) {
        self.nev = if n < 0 { 0 } else if n as usize > MAX_EVENTS { MAX_EVENTS } else { n as usize };
        self.evi = 0;
        self.frame = 0;
        self.reset_voices();
    }

    fn trigger(&mut self, e: Event) {
        let mut k = 0usize;
        let mut oldest = 0u32;
        for i in 0..MAX_VOICES {
            if !self.v[i].on {
                k = i;
                break;
            }
            if self.v[i].pos >= oldest {
                oldest = self.v[i].pos; // no free voice: steal the oldest
                k = i;
            }
        }
        let c = self.k;
        let f = e.freq;
        let mut cut = 2400.0 * sqrt_n(f / 261.62558);
        if cut < 30.0 {
            cut = 30.0;
        } else if cut > 18000.0 {
            cut = 18000.0;
        }
        let mut f0 = cut * 4.2870939;
        if f0 < 30.0 {
            f0 = 30.0;
        } else if f0 > 19000.0 {
            f0 = 19000.0;
        }
        let pk = e.vel * 0.5;
        self.v[k] = Voice {
            on: true,
            stage: 0,
            pos: 0,
            len: e.len,
            end: e.len + c.tail,
            p1: 0.0,
            p2: 0.0,
            d1: f * c.inv_sr,
            d2: (f * 1.0046317) * c.inv_sr,
            env: 0.0,
            pk,
            tgt: pk * 0.7,
            cut,
            exc: f0 - cut,
            ic1: 0.0,
            ic2: 0.0,
            a1: 0.0,
            a2: 0.0,
            a3: 0.0,
        };
    }

    /// Render n <= 128 mono samples into `out`; returns the number of sounding voices.
    pub fn process(&mut self, n: i32) -> i32 {
        let n = if n > BLOCK as i32 { BLOCK } else if n < 0 { 0 } else { n as usize };
        for o in self.out[..n].iter_mut() {
            *o = 0.0;
        }
        let mut i0 = 0usize;
        while i0 < n {
            while self.evi < self.nev && self.ev[self.evi].start <= self.frame + i0 as u32 {
                let e = self.ev[self.evi];
                self.trigger(e);
                self.evi += 1;
            }
            let mut i1 = n;
            if self.evi < self.nev && self.ev[self.evi].start < self.frame + n as u32 {
                i1 = (self.ev[self.evi].start - self.frame) as usize;
            }
            let k = self.k;
            for v in self.v.iter_mut() {
                if v.on {
                    run(v, &mut self.out, i0, i1, &k);
                }
            }
            i0 = i1;
        }
        self.frame += n as u32;
        self.v.iter().filter(|v| v.on).count() as i32
    }
}

impl Default for Engine {
    fn default() -> Self {
        Self::new()
    }
}

// ---- C ABI for WebAssembly (same exports as dsp.c) ----
#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use core::ptr::addr_of_mut;

    static mut ENGINE: Engine = Engine::new();

    fn eng() -> &'static mut Engine {
        // Safety: the AudioWorklet calls these from one thread only.
        unsafe { &mut *addr_of_mut!(ENGINE) }
    }

    #[no_mangle]
    pub extern "C" fn init(sr: f32) {
        eng().init(sr)
    }
    #[no_mangle]
    pub extern "C" fn events_ptr() -> *mut Event {
        eng().ev.as_mut_ptr()
    }
    #[no_mangle]
    pub extern "C" fn max_events() -> i32 {
        MAX_EVENTS as i32
    }
    #[no_mangle]
    pub extern "C" fn set_events(n: i32) {
        eng().set_events(n)
    }
    #[no_mangle]
    pub extern "C" fn process(n: i32) -> i32 {
        eng().process(n)
    }
    #[no_mangle]
    pub extern "C" fn out_ptr() -> *mut f32 {
        eng().out.as_mut_ptr()
    }

    #[panic_handler]
    fn panic(_: &core::panic::PanicInfo) -> ! {
        core::arch::wasm32::unreachable()
    }
}
