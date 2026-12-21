//! CPU benchmark: how much of one core the engine needs for N voices, rendering through
//! the public API in 128-frame blocks, the way the AudioWorklet drives it.
//!
//! usage: cargo run --release --bin bench [seconds]
//!
//! Each of N voice slots plays back-to-back 0.5 s notes, and the next note in a slot starts
//! only after the previous one has fully faded, so exactly N voices sound at once. A new
//! note every half second keeps the filter envelope moving, so the filter coefficients are
//! recomputed every sample: the busy case, not the easy one.
use dawg_core::synth::{DEFAULTS, PARAM_COUNT};
use dawg_core::Engine;
use std::time::Instant;

fn neon_lead() -> [f64; PARAM_COUNT] {
    // 'Neon Lead' from SYNTH_PRESETS in src/js/02-audio.js: saw + square an octave up,
    // two unison voices, so four oscillators per voice.
    [0.0, 1.0, 12.0, 10.0, 0.35, 2.0, 14.0, 0.0, 0.0, 0.0, 2600.0, 3.0, 0.35, 0.35, 0.008, 0.4, 0.75, 0.28, 0.5]
}

fn run(sr: f32, params: [f64; PARAM_COUNT], voices: usize, secs: f64) -> (f64, u32) {
    let mut e = Engine::boxed();
    assert_eq!(e.init(sr), 0);
    let h = e.synth_new();
    e.staging = params;
    assert_eq!(e.set_params(h, 0), 0);
    let note = 0.5;
    let tail = params[17].max(0.01) * 1.5 + 0.05 + 0.01;
    let period = note + tail;
    // every note of every slot, in time order
    let mut evs: Vec<(f64, f32)> = Vec::new();
    for v in 0..voices {
        let mut t = 0.001 + period * v as f64 / voices as f64;
        while t < secs {
            evs.push((t, 40.0 + ((v * 7) % 36) as f32));
            t += period;
        }
    }
    evs.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
    let frames = (secs * sr as f64) as usize;
    let (mut f0, mut next, mut sink) = (0usize, 0usize, 0f32);
    let start = Instant::now();
    while f0 < frames {
        let n = 128.min(frames - f0);
        let horizon = (f0 + n + 1) as f64 / sr as f64;
        while next < evs.len() && evs[next].0 < horizon {
            let (t, p) = evs[next];
            if e.note_on(h, t, next as i32, p, 0.8, note, 0) == -3 {
                break;
            }
            next += 1;
        }
        e.process(h, f0 as f64, n as i32);
        let out = unsafe { std::slice::from_raw_parts(e.out_ptr(h), n) };
        sink += out[n / 2];
        f0 += n;
    }
    let ms = start.elapsed().as_secs_f64() * 1000.0;
    std::hint::black_box(sink);
    // stat 1 = voices capped, 2 = stolen: both must stay 0 for the numbers to mean N voices
    (ms, (e.stat(h, 1) + e.stat(h, 2)) as u32)
}

fn main() {
    let secs: f64 = std::env::args().nth(1).and_then(|s| s.parse().ok()).unwrap_or(10.0);
    let sr = 48000.0;
    println!("dawg_core bench: {secs} s of audio at {sr} Hz, 128-frame blocks, one core");
    println!("{:<34} {:>7} {:>12} {:>10}", "preset", "voices", "x real time", "% of core");
    for (name, p) in [("Init (2 oscillators per voice)", DEFAULTS), ("Neon Lead (4 oscillators per voice)", neon_lead())] {
        for voices in [8usize, 32, 128] {
            let mut best = f64::MAX;
            let mut lost = 0;
            for _ in 0..3 {
                let (ms, l) = run(sr, p, voices, secs);
                best = best.min(ms);
                lost = l;
            }
            let x = secs * 1000.0 / best;
            println!("{:<34} {:>7} {:>11.1}x {:>9.1}%{}", name, voices, x, 100.0 / x,
                     if lost > 0 { "  (voices were capped or stolen: numbers invalid)" } else { "" });
        }
    }
}
