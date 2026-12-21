//! The engine's building blocks against Chrome's own Web Audio output (fixtures cut from
//! calibration/measure.py renders by calibration/make_fixtures.py, Chrome 158).

use dawg_core::synth::{make_osc, tan_nd, Env, BIQUAD0, BP, TOL};
use dawg_core::Engine;

struct Rd<'a>(&'a [u8], usize);
impl Rd<'_> {
    fn take<const N: usize>(&mut self) -> [u8; N] {
        let a: [u8; N] = self.0[self.1..self.1 + N].try_into().unwrap();
        self.1 += N;
        a
    }
    fn u32(&mut self) -> u32 {
        u32::from_le_bytes(self.take())
    }
    fn f32(&mut self) -> f32 {
        f32::from_le_bytes(self.take())
    }
    fn f64(&mut self) -> f64 {
        f64::from_le_bytes(self.take())
    }
    fn f32s(&mut self, n: usize) -> Vec<f32> {
        (0..n).map(|_| self.f32()).collect()
    }
}

fn err_db(got: &[f32], want: &[f32]) -> f64 {
    let (mut e, mut s) = (0.0f64, 0.0f64);
    for (g, w) in got.iter().zip(want) {
        e += ((*g as f64) - (*w as f64)).powi(2);
        s += (*w as f64).powi(2);
    }
    10.0 * (e / s).log10()
}

fn engine(sr: u32) -> Box<Engine> {
    let mut e = Engine::boxed();
    assert_eq!(e.init(sr as f32), 0);
    e
}

#[test]
fn oscillators_match_chrome() {
    let mut r = Rd(include_bytes!("fixtures/osc.bin"), 0);
    let (e44, e48) = (engine(44100), engine(48000));
    let mut worst = f64::MIN;
    for _ in 0..r.u32() {
        let (sr, wave, f, n) = (r.u32(), r.u32(), r.f32(), r.u32() as usize);
        let want = r.f32s(n);
        let e = if sr == 44100 { &e44 } else { &e48 };
        let mut o = make_osc(&e.tables, wave as u8, f, 0.0, 1.0);
        let got: Vec<f32> = (0..n).map(|_| o.tick(&e.tables, e.tables.n as f64)).collect();
        let d = err_db(&got, &want);
        assert!(d < -85.0, "wave {wave} at {f} Hz, {sr} Hz: {d:.1} dB");
        worst = worst.max(d);
    }
    println!("oscillators: worst difference from Chrome {worst:.1} dB");
}

#[test]
fn envelopes_match_chrome() {
    let mut r = Rd(include_bytes!("fixtures/env.bin"), 0);
    let mut worst = 0.0f64;
    for _ in 0..r.u32() {
        let sr = r.u32() as f64;
        let (t, dur, a, d, s, rel, pk, toff) = (r.f64(), r.f64(), r.f64(), r.f64(), r.f64(), r.f64(), r.f64(), r.f64());
        let mut wins = Vec::new();
        for _ in 0..r.u32() {
            let (start, len) = (r.u32() as i64, r.u32() as usize);
            wins.push((start, r.f32s(len)));
        }
        let tf = t * sr;
        let k0 = (tf - TOL).ceil() as i64;
        let mut env = Env::new(pk, a, d, s, rel, dur, k0 as f64 - tf, sr);
        let last = wins.iter().map(|(s, w)| s + w.len() as i64).max().unwrap();
        let koff = if toff > 0.0 { (toff * sr - TOL).ceil() as i64 } else { i64::MAX };
        let mut vals = vec![0.0f64; last as usize];
        for k in k0..last {
            let j = k - k0;
            if k == koff {
                env.release(toff * sr - tf, j);
            }
            vals[k as usize] = if j >= env.je { 0.0 } else { env.next(j) };
        }
        for (start, w) in &wins {
            for (i, want) in w.iter().enumerate() {
                let k = *start as usize + i;
                let diff = (vals[k] - *want as f64).abs();
                assert!(diff < 1.5e-6, "{sr} Hz, t {t}, dur {dur}: frame {k} engine {} chrome {want}", vals[k]);
                worst = worst.max(diff);
            }
        }
    }
    println!("envelopes: largest difference from Chrome {worst:.2e}");
}

#[test]
fn filter_impulse_responses_match_chrome() {
    let mut r = Rd(include_bytes!("fixtures/biquad.bin"), 0);
    let mut worst = 0.0f64;
    for _ in 0..r.u32() {
        let (sr, ft, f, q, n) = (r.u32() as f64, r.u32() as u8, r.f32(), r.f32(), r.u32() as usize);
        let want = r.f32s(n);
        let mut b = BIQUAD0;
        b.ftype = ft;
        b.q = if ft == BP { q as f64 } else { 10f64.powf(q as f64 / 20.0) };
        b.coeffs(f as f64, sr);
        for (i, w) in want.iter().enumerate() {
            let y = b.process(if i == 0 { 1.0 } else { 0.0 }) as f32;
            let diff = (y as f64 - *w as f64).abs();
            assert!(diff < 3e-6, "type {ft} {f} Hz Q {q} at {sr}: sample {i} engine {y} chrome {w}");
            worst = worst.max(diff);
        }
    }
    println!("filter impulse responses: largest difference from Chrome {worst:.2e}");
}

#[test]
fn filter_envelope_sweep_matches_chrome() {
    let mut r = Rd(include_bytes!("fixtures/sweep.bin"), 0);
    for _ in 0..r.u32() {
        let (sr, f0, cut, tau, q, n) = (r.u32() as f64, r.f32(), r.f32(), r.f64(), r.f32(), r.u32() as usize);
        let (x, want) = (r.f32s(n), r.f32s(n));
        let mut b = BIQUAD0;
        b.q = 10f64.powf(q as f64 / 20.0);
        let (cut, mut exc) = (cut as f64, f0 as f64 - cut as f64);
        let c = (-1.0 / (tau * sr)).exp();
        let got: Vec<f32> = x
            .iter()
            .map(|&xi| {
                b.coeffs(cut + exc, sr);
                exc *= c;
                b.process(xi as f64) as f32
            })
            .collect();
        let d = err_db(&got, &want);
        assert!(d < -100.0, "{sr} Hz sweep: {d:.1} dB");
        println!("filter sweep at {sr} Hz: {d:.1} dB from Chrome");
    }
}

#[test]
fn the_filter_tangent_is_exact_to_1e_12() {
    let mut worst = 0.0f64;
    for i in 1..200_000 {
        let x = i as f64 / 200_000.0 * (std::f64::consts::FRAC_PI_2 - 1e-4);
        let (n, d) = tan_nd(x);
        let rel = (n / d / x.tan() - 1.0).abs();
        worst = worst.max(rel);
    }
    assert!(worst < 1e-12, "tan_nd relative error {worst:.2e}");
    println!("filter tangent: worst relative error {worst:.2e}");
}

#[test]
fn frequency_is_clamped_to_nyquist_before_detune() {
    // Measured in Chrome 158 at 48 kHz: frequency 30000 with detune -1200 plays at 12000 Hz
    // (the frequency param is clamped to 24000 first), and 20000 detuned +1200 is clamped
    // to Nyquist, where the wavetable holds no partials and the oscillator is silent.
    let e = engine(48000);
    let t = &e.tables;
    let o = make_osc(t, 3, 30000.0, -1200.0, 1.0);
    assert_eq!(o.incr, 12000.0f32 * t.rate_scale);
    let mut o = make_osc(t, 3, 20000.0, 1200.0, 1.0);
    assert_eq!(o.incr, 24000.0f32 * t.rate_scale);
    let peak = (0..4800).map(|_| o.tick(t, t.n as f64).abs()).fold(0.0f32, f32::max);
    assert!(peak < 1e-6, "an oscillator at Nyquist must be silent, peak {peak}");
}
