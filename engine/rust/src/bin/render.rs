//! Native harness: render an event file to raw float32 samples.
//! usage: render events.bin out.f32
//! events.bin: u32 count, u32 frames, f32 sampleRate, then count x {u32 start, u32 len, f32 freq, f32 vel}
use dawg_engine::{Engine, Event, BLOCK, MAX_EVENTS};
use std::time::Instant;

fn u32_at(b: &[u8], i: usize) -> u32 {
    u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]])
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        eprintln!("usage: render events.bin out.f32");
        std::process::exit(2);
    }
    let b = std::fs::read(&args[1]).expect("read events");
    let count = (u32_at(&b, 0) as usize).min(MAX_EVENTS);
    let frames = u32_at(&b, 4) as usize;
    let sr = f32::from_bits(u32_at(&b, 8));
    let mut e = Box::new(Engine::new());
    e.init(sr);
    for i in 0..count {
        let o = 12 + i * 16;
        e.ev[i] = Event {
            start: u32_at(&b, o),
            len: u32_at(&b, o + 4),
            freq: f32::from_bits(u32_at(&b, o + 8)),
            vel: f32::from_bits(u32_at(&b, o + 12)),
        };
    }
    e.set_events(count as i32);
    let mut all = vec![0f32; frames];
    let t0 = Instant::now();
    let mut done = 0;
    while done < frames {
        let n = (frames - done).min(BLOCK);
        e.process(n as i32);
        all[done..done + n].copy_from_slice(&e.out[..n]);
        done += n;
    }
    let ms = t0.elapsed().as_secs_f64() * 1e3;
    let bytes: Vec<u8> = all.iter().flat_map(|s| s.to_le_bytes()).collect();
    std::fs::write(&args[2], bytes).expect("write output");
    println!(
        "{{\"engine\":\"rust-native\",\"frames\":{},\"ms\":{:.3},\"xRealtime\":{:.1}}}",
        frames,
        ms,
        frames as f64 / sr as f64 / (ms / 1e3)
    );
}
