//! Timing and robustness: the properties that make the engine safe to trust with music.

use dawg_core::synth::{DEFAULTS, PARAM_COUNT, QUEUE, ST_CAPPED, ST_LATE, ST_QFULL};
use dawg_core::Engine;

/// (kind 0 on / 1 off / 2 kill, t seconds, id, pitch, vel, dur seconds or -1, slot)
type Ev = (u8, f64, i32, f32, f32, f64, i32);

fn preset(over: &[(usize, f64)]) -> [f64; PARAM_COUNT] {
    let mut p = DEFAULTS;
    for &(i, v) in over {
        p[i] = v;
    }
    p
}

/// Render through the public API the way the worklet does: before each block, hand over
/// the events whose frame, ceil(t * sr - 1e-6), falls before its end, then process it.
fn render(sr: f32, sets: &[[f64; PARAM_COUNT]], evs: &[Ev], frames: usize, mut block: impl FnMut() -> usize) -> Vec<f32> {
    let mut e = Engine::boxed();
    assert_eq!(e.init(sr), 0);
    let h = e.synth_new();
    for (slot, p) in sets.iter().enumerate() {
        e.staging = *p;
        assert_eq!(e.set_params(h, slot as i32), 0);
    }
    let mut evs = evs.to_vec();
    evs.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap());
    let (mut out, mut f0, mut next) = (vec![0f32; frames], 0usize, 0usize);
    while f0 < frames {
        let n = block().clamp(1, 1024).min(frames - f0);
        while next < evs.len() && ((evs[next].1 * sr as f64 - 1e-6).ceil() as i64) < (f0 + n) as i64 {
            let (k, t, id, p, v, d, s) = evs[next];
            let r = match k {
                0 => e.note_on(h, t, id, p, v, d, s),
                1 => e.note_off(h, t, id),
                _ => e.kill(h, t),
            };
            if r == -3 {
                break;
            }
            next += 1;
        }
        e.process(h, f0 as f64, n as i32);
        let p = e.out_ptr(h);
        out[f0..f0 + n].copy_from_slice(unsafe { std::slice::from_raw_parts(p, n) });
        f0 += n;
    }
    out
}

fn first_nonzero(x: &[f32]) -> usize {
    x.iter().position(|v| *v != 0.0).unwrap_or(usize::MAX)
}
fn last_nonzero(x: &[f32]) -> usize {
    x.iter().rposition(|v| *v != 0.0).unwrap_or(usize::MAX)
}

/// A small xorshift so the "random" tests are the same every run.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn f(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    fn range(&mut self, a: usize, b: usize) -> usize {
        a + (self.next() % (b - a + 1) as u64) as usize
    }
}

fn busy_song(seed: u64, secs: f64) -> (Vec<[f64; PARAM_COUNT]>, Vec<Ev>) {
    let mut r = Rng(seed);
    let sets = vec![
        preset(&[]),
        preset(&[(0, 4.0), (1, 0.0), (2, 12.0), (5, 2.0), (7, 0.5), (11, 7.0), (12, 0.7), (16, 0.0)]),
        preset(&[(0, 0.0), (1, 0.0), (5, 3.0), (6, 24.0), (9, 2.0), (14, 0.2), (17, 1.0)]),
    ];
    let mut evs = Vec::new();
    let mut id = 1;
    while evs.len() < 400 {
        let t = 0.01 + r.f() * (secs - 1.0);
        let pitch = 36.0 + r.range(0, 48) as f32;
        let held = r.f() < 0.25;
        let dur = if held { -1.0 } else { 0.02 + r.f() * 0.8 };
        evs.push((0, t, id, pitch, 0.4 + r.f() as f32 * 0.6, dur, r.range(0, 2) as i32));
        if held {
            evs.push((1, t + 0.005 + r.f() * 0.6, id, 0.0, 0.0, 0.0, 0));
        }
        id += 1;
    }
    evs.push((2, secs - 0.6, 0, 0.0, 0.0, 0.0, 0));
    (sets, evs)
}

#[test]
fn block_size_never_changes_the_output() {
    for (sr, seed) in [(44100.0f32, 7u64), (48000.0, 11)] {
        let (sets, evs) = busy_song(seed, 4.0);
        let frames = (4.0 * sr) as usize;
        let a = render(sr, &sets, &evs, frames, || 128);
        let b = render(sr, &sets, &evs, frames, || 1);
        let mut r = Rng(seed * 31 + 1);
        let c = render(sr, &sets, &evs, frames, || r.range(1, 1024));
        assert!(a.iter().any(|v| *v != 0.0));
        assert!(a == b, "{sr} Hz: 1-frame blocks differ from 128-frame blocks");
        assert!(a == c, "{sr} Hz: random blocks differ from 128-frame blocks");
    }
}

#[test]
fn notes_start_on_the_first_frame_at_or_after_their_time() {
    for sr in [44100.0f32, 48000.0] {
        for tf in [1000.37f64, 1000.0, 999.999_999_9, 1000.000_000_1, 1023.5, 1024.9] {
            let t = tf / sr as f64;
            let p = preset(&[(0, 4.0)]);
            let y = render(sr, &[p], &[(0, t, 1, 60.0, 0.8, 0.3, 0)], 4000, || 128);
            let start = (t * sr as f64 - 1e-6).ceil() as usize;
            assert!(y[..start].iter().all(|v| *v == 0.0), "{sr}: sound before frame {start} (t*sr {tf})");
            // the attack ramp is 0 exactly at the true start, so allow the start frame itself to be 0
            assert!(first_nonzero(&y) <= start + 1, "{sr}: t*sr {tf} first sound at {} not {start}", first_nonzero(&y));
        }
    }
}

#[test]
fn moving_a_note_by_whole_frames_moves_its_sound_exactly() {
    let sr = 48000.0f32;
    let p = preset(&[(0, 0.0), (5, 3.0), (7, 0.3)]);
    let base = render(sr, &[p], &[(0, 0.25 / sr as f64 + 0.01, 1, 57.0, 0.9, 0.4, 0)], 30000, || 128);
    for k in [1usize, 37, 128, 1000] {
        let t = 0.25 / sr as f64 + 0.01 + k as f64 / sr as f64;
        let y = render(sr, &[p], &[(0, t, 1, 57.0, 0.9, 0.4, 0)], 30000 + k, || 128);
        let mut worst = 0.0f32;
        for i in 0..30000 {
            worst = worst.max((y[i + k] - base[i]).abs());
        }
        assert!(worst < 2e-6, "shift by {k} frames: difference {worst}");
    }
}

#[test]
fn release_and_end_land_on_their_frames() {
    for sr in [44100.0f32, 48000.0] {
        let (t, dur, rel) = (0.0123456f64, 0.25f64, 0.2f64);
        let p = preset(&[(0, 4.0), (17, rel)]);
        let y = render(sr, &[p], &[(0, t, 1, 60.0, 0.8, dur, 0)], 40000, || 128);
        let end = ((t + dur + rel * 1.5 + 0.05) * sr as f64 - 1e-6).ceil() as usize;
        assert_eq!(last_nonzero(&y), end - 1, "{sr} Hz: last sound");
        assert!(y[end..].iter().all(|v| *v == 0.0));
    }
}

#[test]
fn held_notes_release_when_the_key_comes_up() {
    let sr = 48000.0f32;
    let (t, toff, rel) = (0.0101f64, 0.3333f64, 0.3f64);
    let p = preset(&[(0, 4.0), (16, 0.8), (17, rel)]);
    let y = render(sr, &[p], &[(0, t, 9, 64.0, 0.9, -1.0, 0), (1, toff, 9, 0.0, 0.0, 0.0, 0)], 60000, || 128);
    let end = ((toff + rel * 1.5 + 0.05) * sr as f64 - 1e-6).ceil() as usize;
    assert_eq!(last_nonzero(&y), end - 1);
    // The key-up is smooth: until it the sound is the held note's, sample for sample, and after
    // it each sample is the held note's times the release decay so far.
    let k = (toff * sr as f64 - 1e-6).ceil() as usize;
    let long = render(sr, &[p], &[(0, t, 9, 64.0, 0.9, -1.0, 0), (1, toff + 5.0, 9, 0.0, 0.0, 0.0, 0)], 60000, || 128);
    assert!(y[..k] == long[..k], "the release changed samples before the key-up");
    // ...and after it the ratio to the held note starts at 1 (no step) and falls with the
    // release time constant R/4 (4 time constants later it is below 3%).
    let tau = rel / 4.0 * sr as f64;
    let ratio = |i: usize| y[i] as f64 / long[i] as f64;
    for i in (k..k + 6).filter(|&i| long[i].abs() > 1e-3) {
        assert!(ratio(i) > 0.995 && ratio(i) < 1.0001, "step at key-up: frame {i} ratio {}", ratio(i));
    }
    let i4 = k + (4.0 * tau) as usize;
    let i4 = (i4..i4 + 400).find(|&i| long[i].abs() > 1e-2).unwrap();
    assert!(ratio(i4).abs() < 0.03, "release too slow: ratio {} after 4 time constants", ratio(i4));
    // A note-off for another key does nothing.
    let z = render(sr, &[p], &[(0, t, 9, 64.0, 0.9, -1.0, 0), (1, toff, 10, 0.0, 0.0, 0.0, 0)], 60000, || 128);
    assert!(z[end + 100] != 0.0);
}

#[test]
fn stop_fades_everything_out_within_80_ms() {
    let sr = 44100.0f32;
    let (sets, mut evs) = busy_song(3, 3.0);
    evs.retain(|e| e.0 != 2);
    let tk = 1.2345f64;
    evs.retain(|e| e.1 < tk);
    evs.push((2, tk, 0, 0.0, 0.0, 0.0, 0));
    let y = render(sr, &sets, &evs, (3.0 * sr) as usize, || 128);
    let silent = ((tk + 0.08) * sr as f64 - 1e-6).ceil() as usize;
    assert!(y[silent..].iter().all(|v| *v == 0.0), "sound after the stop fade");
    let k = (tk * sr as f64).ceil() as usize;
    let peak = |a: usize, b: usize| y[a..b].iter().fold(0f32, |m, v| m.max(v.abs()));
    assert!(peak(k + 1764, k + 1900) < peak(k - 200, k) * 0.02 + 1e-6, "not faded 40 ms after the stop");
}

#[test]
fn a_stop_cancels_the_notes_queued_after_it() {
    // The transport schedules notes ahead; a stop must cancel the ones still to come,
    // even those already handed to the engine, and must not touch notes queued after it.
    let sets = vec![preset(&[])];
    let sr = 48000.0f64;
    let mut e = Engine::boxed();
    e.init(sr as f32);
    let h = e.synth_new();
    e.staging = sets[0];
    e.set_params(h, 0);
    let early = 100.0 / sr;
    let stop = 1000.0 / sr;
    assert_eq!(e.note_on(h, early, 1, 60.0, 1.0, 1.0, 0), 0);
    assert_eq!(e.note_on(h, stop, 2, 64.0, 1.0, 1.0, 0), 0); // exactly at the stop: cancelled
    assert_eq!(e.note_on(h, 1100.0 / sr, 3, 67.0, 1.0, 1.0, 0), 0); // after it: cancelled
    assert_eq!(e.kill(h, stop), 0);
    assert_eq!(e.note_on(h, 20000.0 / sr, 4, 72.0, 1.0, 0.2, 0), 0); // queued after the stop: plays
    let mut out = vec![0f32; 48000];
    for b in 0..(48000 / 128) {
        e.process(h, (b * 128) as f64, 128);
        out[b * 128..b * 128 + 128].copy_from_slice(unsafe { std::slice::from_raw_parts(e.out_ptr(h), 128) });
    }
    // only note 1 sounds before the restart, and it is gone 80 ms after the stop
    let quiet_from = 1000 + (0.08 * sr) as usize + 1;
    assert!(out[100..1000].iter().any(|v| *v != 0.0));
    assert!(out[quiet_from..20000].iter().all(|v| *v == 0.0), "a cancelled note sounded");
    assert!(out[20000..20200].iter().any(|v| *v != 0.0), "the note after the stop is missing");
}

#[test]
fn the_voice_cap_fades_the_oldest_voices() {
    let sr = 48000.0f32;
    let p = preset(&[(0, 3.0), (1, -1.0), (16, 1.0), (14, 0.002), (18, 0.05)]);
    let evs: Vec<Ev> = (0..200).map(|i| (0, 0.01 + i as f64 * 0.001, i, 40.0 + (i % 40) as f32, 0.5, 2.0, 0)).collect();
    let mut e = Engine::boxed();
    e.init(sr);
    let h = e.synth_new();
    e.staging = p;
    e.set_params(h, 0);
    for ev in &evs {
        assert_eq!(e.note_on(h, ev.1, ev.2, ev.3, ev.4, ev.5, 0), 0);
    }
    let mut peak = 0f32;
    let mut active = 0;
    for b in 0..200 {
        active = e.process(h, (b * 128) as f64, 128);
        let o = unsafe { std::slice::from_raw_parts(e.out_ptr(h), 128) };
        assert!(o.iter().all(|v| v.is_finite()));
        peak = peak.max(o.iter().fold(0f32, |m, v| m.max(v.abs())));
    }
    assert_eq!(e.stat(h, ST_CAPPED as i32), 8, "200 notes against a cap of 192");
    assert!(active <= 192, "{active} voices still sounding");
    assert!(peak < 50.0);
}

#[test]
fn a_late_note_starts_at_once_and_whole() {
    // A note handed over after its start frame has passed (a stalled message) plays in full from
    // the first frame it can: exactly like a note scheduled for that frame.
    let sr = 48000.0f32;
    let p = preset(&[(5, 2.0)]);
    let mut e = Engine::boxed();
    e.init(sr);
    let h = e.synth_new();
    e.staging = p;
    e.set_params(h, 0);
    let mut late = vec![0f32; 20000];
    for b in 0..(20000 / 128) {
        if b == 12 {
            e.note_on(h, 0.0213, 1, 62.0, 0.8, 0.5, 0); // due at frame 1023, handed over at 1536
        }
        e.process(h, (b * 128) as f64, 128);
        late[b * 128..b * 128 + 128].copy_from_slice(unsafe { std::slice::from_raw_parts(e.out_ptr(h), 128) });
    }
    assert_eq!(e.stat(h, ST_LATE as i32), 1);
    let at_1536 = render(sr, &[p], &[(0, 1536.0 / sr as f64, 1, 62.0, 0.8, 0.5, 0)], 20000, || 128);
    assert!(late[..19968] == at_1536[..19968], "a late note should equal one scheduled for the frame it started on");
}

#[test]
fn parameter_sets_apply_per_note() {
    let sr = 44100.0f32;
    let a = preset(&[(10, 300.0)]);
    let b = preset(&[(10, 8000.0), (0, 1.0)]);
    let n1 = (0, 0.01, 1, 48.0, 0.8, 0.3, 0);
    let n2 = (0, 0.2, 2, 55.0, 0.8, 0.3, 1);
    let both = render(sr, &[a, b], &[n1, n2], 30000, || 128);
    let only1 = render(sr, &[a, b], &[n1], 30000, || 128);
    let only2 = render(sr, &[a, b], &[n2], 30000, || 128);
    assert!((0..30000).all(|i| both[i] == only1[i] + only2[i]), "voices do not sum independently");
    let solo2_as_a = render(sr, &[a, b], &[(0, 0.2, 2, 55.0, 0.8, 0.3, 0)], 30000, || 128);
    assert!(only2 != solo2_as_a, "slot 1 sounded like slot 0");
}

#[test]
fn garbage_in_never_reaches_the_speakers() {
    let sr = 48000.0f32;
    let mut e = Engine::boxed();
    e.init(sr);
    let h = e.synth_new();
    let mut r = Rng(99);
    let wild = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -1e300, 1e300, -0.0, 0.0, 1e-310, 3.7];
    for slot in 0..64 {
        for i in 0..PARAM_COUNT {
            e.staging[i] = wild[r.range(0, wild.len() - 1)];
        }
        e.set_params(h, slot);
    }
    let fw = [f32::NAN, f32::INFINITY, -1e30, 0.0, 60.0, 1e30, 127.0];
    let tw = [f64::NAN, f64::INFINITY, -5.0, 0.0, 1e12, 0.5, 0.01];
    for b in 0..2000 {
        for _ in 0..r.range(0, 6) {
            let t = if r.f() < 0.2 { tw[r.range(0, tw.len() - 1)] } else { b as f64 * 128.0 / sr as f64 + r.f() * 0.05 };
            match r.range(0, 9) {
                0 => {
                    e.kill(h, t);
                }
                1 | 2 => {
                    e.note_off(h, t, r.range(0, 20) as i32);
                }
                _ => {
                    let d = wild[r.range(0, wild.len() - 1)];
                    e.note_on(h, t, r.range(0, 20) as i32, fw[r.range(0, fw.len() - 1)], fw[r.range(0, fw.len() - 1)] / 100.0, d, r.range(0, 70) as i32);
                }
            }
        }
        e.process(h, (b * 128) as f64, r.range(0, 1100) as i32);
        let o = unsafe { std::slice::from_raw_parts(e.out_ptr(h), 128) };
        assert!(o.iter().all(|v| v.is_finite() && v.abs() < 100.0), "block {b}: {o:?}");
    }
    assert_eq!(e.process(-1, 0.0, 128), -1);
    assert_eq!(e.process(99, 0.0, 128), -1);
    assert!(e.out_ptr(5).is_null());
}

#[test]
fn a_full_queue_says_so_and_loses_nothing_it_accepted() {
    let mut e = Engine::boxed();
    e.init(44100.0);
    let h = e.synth_new();
    let mut ok = 0;
    for i in 0..(QUEUE + 50) {
        if e.note_on(h, 1.0 + i as f64 * 1e-3, i as i32, 60.0, 0.5, 0.01, 0) == 0 {
            ok += 1;
        }
    }
    assert_eq!(ok, QUEUE);
    assert_eq!(e.stat(h, ST_QFULL as i32), 50);
    assert_eq!(e.queue_free(h), 0);
}

#[test]
fn every_sample_rate_works() {
    for sr in [22050.0f32, 32000.0, 44100.0, 48000.0, 88200.0, 96000.0, 192000.0] {
        let y = render(sr, &[preset(&[(5, 2.0), (7, 0.4)])], &[(0, 0.01, 1, 69.0, 0.9, 0.2, 0)], (0.6 * sr) as usize, || 128);
        let peak = y.iter().fold(0f32, |m, v| m.max(v.abs()));
        assert!(peak > 0.01 && peak < 2.0 && y.iter().all(|v| v.is_finite()), "{sr} Hz: peak {peak}");
    }
}

#[test]
fn same_input_same_output_every_time() {
    let (sets, evs) = busy_song(5, 3.0);
    let a = render(48000.0, &sets, &evs, 144000, || 128);
    let b = render(48000.0, &sets, &evs, 144000, || 128);
    assert!(a == b);
    // FNV-1a of the samples: changes only when the sound changes on purpose (then update it).
    let mut hsh: u64 = 0xcbf29ce484222325;
    for v in &a {
        for byte in v.to_le_bytes() {
            hsh ^= byte as u64;
            hsh = hsh.wrapping_mul(0x100000001b3);
        }
    }
    println!("render fingerprint: {hsh:#018x}");
    assert_eq!(hsh, GOLDEN, "the engine's output changed; if on purpose, update GOLDEN");
}

const GOLDEN: u64 = 0x946ada8c2bcbf60b;
