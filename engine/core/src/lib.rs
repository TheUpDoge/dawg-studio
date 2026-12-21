//! dawg_core: DAWG Studio's audio engine, compiled to WebAssembly and run in an
//! AudioWorklet. Step 1 of the engine roadmap: the DAWG synth (see synth.rs), one
//! instrument instance per synth channel, all sharing one set of wavetables.
//!
//! The host (src/worklet/core-worklet.js) calls, per AudioWorkletProcessor:
//!   engine_init(sampleRate) once per AudioWorkletGlobalScope (builds the tables),
//!   synth_new() -> handle, then per param change: write 19 f64 at params_ptr(),
//!   synth_set_params(h, slot); per note: synth_note_on(h, t, id, pitch, vel, dur, slot)
//!   with t in AudioContext seconds and dur in seconds (< 0 for a held key);
//!   synth_note_off(h, t, id); synth_kill(h, t) for a transport stop; and every render
//!   quantum synth_process(h, currentFrame, n), then reads n floats at synth_out_ptr(h).
//! No allocation, no panics on the audio thread; everything lives in one static block.
#![cfg_attr(target_arch = "wasm32", no_std)]

pub mod synth;
pub mod tables;

use synth::{Event, Synth, EV_KILL, EV_OFF, EV_ON, PARAM_COUNT, PARAM_SLOTS, ST_BAD, TOL};
use tables::Tables;

/// Bumped whenever the sound or the interface changes.
pub const VERSION: i32 = 1;
/// Synth channels per AudioWorkletGlobalScope (one per AudioContext).
pub const MAX_INST: usize = 16;

pub struct Engine {
    pub sr: f64,
    pub ready: bool,
    pub tables: Tables,
    pub synths: [Synth; MAX_INST],
    /// Where the host writes one parameter set before synth_set_params().
    pub staging: [f64; PARAM_COUNT],
}

impl Engine {
    /// A zeroed engine on the heap (native builds and tests). All-zero is a valid state.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn boxed() -> Box<Engine> {
        // Safety: every field is a number, bool or array of them, all valid when zero.
        unsafe { Box::<Engine>::new_zeroed().assume_init() }
    }

    pub fn init(&mut self, sample_rate: f32) -> i32 {
        if !(sample_rate >= 3000.0 && sample_rate <= 768_000.0) {
            return -1;
        }
        self.sr = sample_rate as f64;
        self.tables.build(sample_rate);
        for s in self.synths.iter_mut() {
            s.used = false;
        }
        self.staging = synth::DEFAULTS;
        self.ready = true;
        0
    }

    fn synth(&mut self, h: i32) -> Option<&mut Synth> {
        if !self.ready || h < 0 || h as usize >= MAX_INST {
            return None;
        }
        let s = &mut self.synths[h as usize];
        if s.used {
            Some(s)
        } else {
            None
        }
    }

    pub fn synth_new(&mut self) -> i32 {
        if !self.ready {
            return -1;
        }
        for (i, s) in self.synths.iter_mut().enumerate() {
            if !s.used {
                s.reset();
                s.used = true;
                return i as i32;
            }
        }
        -1
    }

    pub fn synth_free(&mut self, h: i32) {
        if let Some(s) = self.synth(h) {
            s.used = false;
        }
    }

    pub fn set_params(&mut self, h: i32, slot: i32) -> i32 {
        let p = synth::sanitize(&self.staging);
        match self.synth(h) {
            Some(s) => {
                s.params[slot.rem_euclid(PARAM_SLOTS as i32) as usize] = p;
                0
            }
            None => -1,
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn note_on(&mut self, h: i32, t: f64, id: i32, pitch: f32, vel: f32, dur: f64, slot: i32) -> i32 {
        let sr = self.sr;
        let Some(s) = self.synth(h) else { return -1 };
        if !(t.is_finite() && pitch.is_finite() && vel.is_finite() && !dur.is_nan()) {
            s.stats[ST_BAD] += 1;
            return -2;
        }
        let tf = t * sr;
        let ev = Event {
            kind: EV_ON,
            slot: slot.rem_euclid(PARAM_SLOTS as i32) as u8,
            frame: libm::ceil(tf - TOL) as i64,
            t: tf,
            dur: if dur >= 0.0 && dur.is_finite() { dur } else { -1.0 },
            id,
            pitch: pitch.clamp(0.0, 127.0),
            vel: vel.clamp(0.0, 1.0),
            seq: 0,
        };
        if s.push(ev) {
            0
        } else {
            -3
        }
    }

    fn timed(&mut self, h: i32, kind: u8, t: f64, id: i32) -> i32 {
        let sr = self.sr;
        let Some(s) = self.synth(h) else { return -1 };
        if !t.is_finite() {
            s.stats[ST_BAD] += 1;
            return -2;
        }
        let tf = t * sr;
        let ev = Event { kind, slot: 0, frame: libm::ceil(tf - TOL) as i64, t: tf, dur: 0.0, id, pitch: 0.0, vel: 0.0, seq: 0 };
        if s.push(ev) {
            0
        } else {
            -3
        }
    }

    pub fn note_off(&mut self, h: i32, t: f64, id: i32) -> i32 {
        self.timed(h, EV_OFF, t, id)
    }

    pub fn kill(&mut self, h: i32, t: f64) -> i32 {
        self.timed(h, EV_KILL, t, 0)
    }

    pub fn process(&mut self, h: i32, frame0: f64, n: i32) -> i32 {
        if !self.ready || h < 0 || h as usize >= MAX_INST || !self.synths[h as usize].used {
            return -1;
        }
        let f0 = if frame0.is_finite() { frame0 as i64 } else { 0 };
        let n = if n > 0 { n as usize } else { 0 };
        let sr = self.sr;
        let (tables, synths) = (&self.tables, &mut self.synths);
        synths[h as usize].process(f0, n, tables, sr)
    }

    pub fn out_ptr(&mut self, h: i32) -> *const f32 {
        match self.synth(h) {
            Some(s) => s.out.as_ptr(),
            None => core::ptr::null(),
        }
    }

    pub fn queue_free(&mut self, h: i32) -> i32 {
        self.synth(h).map(|s| s.queue_free() as i32).unwrap_or(-1)
    }

    pub fn stat(&mut self, h: i32, k: i32) -> i32 {
        match self.synth(h) {
            Some(s) if (0..8).contains(&k) => s.stats[k as usize] as i32,
            _ => -1,
        }
    }
}

#[cfg(target_arch = "wasm32")]
mod abi {
    use super::*;
    use core::mem::MaybeUninit;
    use core::ptr::addr_of_mut;

    static mut ENGINE: MaybeUninit<Engine> = MaybeUninit::zeroed();

    fn eng() -> &'static mut Engine {
        // Safety: zero is a valid Engine, and the AudioWorklet calls in from one thread.
        unsafe { (*addr_of_mut!(ENGINE)).assume_init_mut() }
    }

    #[no_mangle]
    pub extern "C" fn engine_version() -> i32 {
        VERSION
    }
    #[no_mangle]
    pub extern "C" fn engine_init(sample_rate: f32) -> i32 {
        eng().init(sample_rate)
    }
    #[no_mangle]
    pub extern "C" fn params_ptr() -> *mut f64 {
        eng().staging.as_mut_ptr()
    }
    #[no_mangle]
    pub extern "C" fn synth_new() -> i32 {
        eng().synth_new()
    }
    #[no_mangle]
    pub extern "C" fn synth_free(h: i32) {
        eng().synth_free(h)
    }
    #[no_mangle]
    pub extern "C" fn synth_set_params(h: i32, slot: i32) -> i32 {
        eng().set_params(h, slot)
    }
    #[no_mangle]
    pub extern "C" fn synth_note_on(h: i32, t: f64, id: i32, pitch: f32, vel: f32, dur: f64, slot: i32) -> i32 {
        eng().note_on(h, t, id, pitch, vel, dur, slot)
    }
    #[no_mangle]
    pub extern "C" fn synth_note_off(h: i32, t: f64, id: i32) -> i32 {
        eng().note_off(h, t, id)
    }
    #[no_mangle]
    pub extern "C" fn synth_kill(h: i32, t: f64) -> i32 {
        eng().kill(h, t)
    }
    #[no_mangle]
    pub extern "C" fn synth_process(h: i32, frame0: f64, n: i32) -> i32 {
        eng().process(h, frame0, n)
    }
    #[no_mangle]
    pub extern "C" fn synth_out_ptr(h: i32) -> *const f32 {
        eng().out_ptr(h)
    }
    #[no_mangle]
    pub extern "C" fn synth_queue_free(h: i32) -> i32 {
        eng().queue_free(h)
    }
    #[no_mangle]
    pub extern "C" fn synth_stat(h: i32, k: i32) -> i32 {
        eng().stat(h, k)
    }

    #[panic_handler]
    fn panic(_: &core::panic::PanicInfo) -> ! {
        core::arch::wasm32::unreachable()
    }
}
