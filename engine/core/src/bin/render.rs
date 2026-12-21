//! Native harness: render a scenario file through the engine, exactly as the worklet does.
//!
//! usage: render scenario.bin out.f32
//!
//! scenario.bin, little-endian:
//!   b"DWGC", u32 version (1), f32 sample rate, u32 frames, u32 block (0 = 128),
//!   u32 parameter sets, u32 events,
//!   per set:   u32 slot, 19 x f64
//!   per event: u32 kind (0 on, 1 off, 2 kill), f64 t (seconds), i32 id, f32 pitch,
//!              f32 vel, f64 dur (seconds, < 0 held), i32 slot
//! out.f32: frames x f32. Events are handed over the way the worklet (src/worklet/core.js)
//! hands them over.
use dawg_core::synth::PARAM_COUNT;
use dawg_core::Engine;

struct Rd<'a>(&'a [u8], usize);
impl Rd<'_> {
    fn take<const N: usize>(&mut self) -> [u8; N] {
        let a: [u8; N] = self.0[self.1..self.1 + N].try_into().expect("scenario too short");
        self.1 += N;
        a
    }
    fn u32(&mut self) -> u32 {
        u32::from_le_bytes(self.take())
    }
    fn i32(&mut self) -> i32 {
        i32::from_le_bytes(self.take())
    }
    fn f32(&mut self) -> f32 {
        f32::from_le_bytes(self.take())
    }
    fn f64(&mut self) -> f64 {
        f64::from_le_bytes(self.take())
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        eprintln!("usage: render scenario.bin out.f32");
        std::process::exit(2);
    }
    let bytes = std::fs::read(&args[1]).expect("read scenario");
    let mut r = Rd(&bytes, 0);
    assert_eq!(&r.take::<4>(), b"DWGC", "not a scenario file");
    assert_eq!(r.u32(), 1, "unknown scenario version");
    let sr = r.f32();
    let frames = r.u32() as usize;
    let block = match r.u32() {
        0 => 128,
        b => b as usize,
    };
    let nsets = r.u32();
    let nev = r.u32();
    let mut e = Engine::boxed();
    assert_eq!(e.init(sr), 0);
    let h = e.synth_new();
    for _ in 0..nsets {
        let slot = r.u32() as i32;
        for i in 0..PARAM_COUNT {
            e.staging[i] = r.f64();
        }
        e.set_params(h, slot);
    }
    let mut evs = Vec::new();
    for _ in 0..nev {
        evs.push((r.u32(), r.f64(), r.i32(), r.f32(), r.f32(), r.f64(), r.i32()));
    }
    evs.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap());
    let mut next = 0;
    let mut out = vec![0f32; frames];
    let mut f0 = 0usize;
    let t0 = std::time::Instant::now();
    while f0 < frames {
        let n = block.min(frames - f0);
        // the worklet's rule (src/worklet/core.js): an event is handed over in the quantum
        // that holds its frame, ceil(t * sr - 1e-6), or at once if that frame has passed
        while next < evs.len() && ((evs[next].1 * sr as f64 - 1e-6).ceil() as i64) < (f0 + n) as i64 {
            let (k, t, id, p, v, d, s) = evs[next];
            let ok = match k {
                0 => e.note_on(h, t, id, p, v, d, s),
                1 => e.note_off(h, t, id),
                _ => e.kill(h, t),
            };
            if ok == -3 {
                break;
            }
            next += 1;
        }
        e.process(h, f0 as f64, n as i32);
        let p = e.out_ptr(h);
        out[f0..f0 + n].copy_from_slice(unsafe { std::slice::from_raw_parts(p, n) });
        f0 += n;
    }
    let ms = t0.elapsed().as_secs_f64() * 1e3;
    let b: Vec<u8> = out.iter().flat_map(|x| x.to_le_bytes()).collect();
    std::fs::write(&args[2], b).expect("write output");
    println!(
        "{{\"frames\":{},\"ms\":{:.3},\"late\":{},\"capped\":{},\"stolen\":{}}}",
        frames,
        ms,
        e.stat(h, 0),
        e.stat(h, 1),
        e.stat(h, 2)
    );
}
