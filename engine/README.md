# DAWG engine

DAWG Studio's next sound engine: **Rust compiled to WebAssembly, running on the browser's
audio thread**. One engine can then serve the web app, phones and a future desktop app
(Tauri), with the same sound everywhere.

- **[`core/`](core/): the engine the app uses.** Step 1 is done: the DAWG synth, matched to
  Chrome's Web Audio and sample-accurate. A synth channel plays on it when its editor's
  "WASM engine (beta)" switch is on. Results, design and build steps are in
  [core/README.md](core/README.md).
- **Everything else here is the spike** that tested the idea first, kept with its bench.

## The spike

This part of the folder holds the spike that tested the idea. It renders DAWG's **Init synth voice**
(saw + square detuned 8 cents, key-tracked lowpass with a filter envelope, ADSR) in two
engines and compares them:

- **Web Audio nodes:** a copy of today's `playSynth` from `src/js/02-audio.js`, seven nodes per note.
- **The WebAssembly engine:** one AudioWorkletNode; the voices and a sample-accurate sequencer run inside it.

Run it in a browser: open `engine/bench/index.html` from a local server, or, with GitHub
Pages on, `https://<your-user>.github.io/<repo>/engine/bench/`
(for this repository: https://theupdoge.github.io/dawg-studio/engine/bench/).

## Results (Dec 2026, 2-core cloud server, headless Chrome)

Ten seconds of a generated note pattern at 48 kHz, nine runs. "×" is how many times faster
than real time; 1× means it just keeps up when playing live.

| Voices | Web Audio nodes (today) | WebAssembly engine | WebAssembly is |
|-------:|------------------------:|-------------------:|---------------:|
| 8      | 31–39×                  | 225–267×           | 6–8× faster    |
| 32     | 6.4–7.2×                | 79–94×             | 11–14× faster  |
| 128    | 1.3–1.4× (≈75% of a core) | 22–27× (≈4% of a core) | 16–20× faster |

- **Bit-identical:** the WebAssembly build inside Chrome's AudioWorklet, native C and native
  Rust render the same 480,000 samples, bit for bit.
- **Near native:** at 32 and 128 voices the WebAssembly build ran as fast as native Rust on
  the same machine (native Rust: 79× and 25×).
- **Not a settings problem:** making the Web Audio filter envelope cheaper (k-rate) only took
  it from 6.9× to 9.7× at 32 voices and 1.4× to 1.7× at 128. The cost is the seven nodes per
  note, each processed separately. Building the nodes on the main thread took 10–110 ms of
  each run, so nearly all of it is the audio graph itself.
- **Machines differ:** on a GitHub Actions runner (Playwright's Chromium) the same test gave 6.1×,
  8.5× and 9.2× faster at 8, 32 and 128 voices. Web Audio ran faster there (2.3× real time at
  128 voices) while the WebAssembly engine stayed near 21×. The Rust build of the engine, compiled
  to WebAssembly in that job, rendered the same samples as the C build, bit for bit.
- **Runs in sandboxed pages:** in a Claude artifact the worklet loads from an inline blob URL;
  `engine-worklet.js` ships beside the page for hosts that block that.

Phones and other PCs will differ: run the bench on yours.

## Files

| Path | What it is |
|---|---|
| `c/dsp.c` | The engine kernel in C: voices + a sample-accurate sequencer, no libc, no allocation. The bench page embeds this build (clang, the same LLVM backend Rust uses). |
| `c/native_c.c` | Native harness for `dsp.c`: renders an event file to raw float32. |
| `rust/` | The Rust twin (crate `dawg_engine`): the same operations in the same order, so it gives identical samples. `no_std` on wasm32; native harness in `src/bin/render.rs`. This is the one that grows into the real engine. |
| `bench/template.html` | The bench page source. Edit this, then rebuild. |
| `bench/index.html`, `bench/engine-worklet.js`, `bench/dsp.wasm` | Built and committed, so GitHub Pages can serve the bench as is. |
| `tools/build_bench.py` | Compiles `c/dsp.c` and builds the page (`--no-compile`, `--check`). |
| `test/run_bench.py` | Runs the bench in headless Chromium and checks bit-exactness against the native builds and an engine loaded from a file. |

## Build and test

From the repository root. You need clang with the wasm32 target and `wasm-ld` (package `lld`
on Ubuntu), Rust, and Python with Playwright.

```sh
python3 engine/tools/build_bench.py               # compile c/dsp.c, rebuild the page
python3 -m http.server -d engine/bench 8000       # then open http://localhost:8000

clang -O2 -ffp-contract=off -o engine/c/native_c engine/c/native_c.c
cargo build --release --manifest-path engine/rust/Cargo.toml
pip install playwright && python -m playwright install chromium
python3 engine/test/run_bench.py --shots          # screenshots go to engine/test/out/

# the Rust engine as WebAssembly, checked against the built-in engine
rustup target add wasm32-unknown-unknown
cargo build --release --lib --target wasm32-unknown-unknown --manifest-path engine/rust/Cargo.toml
python3 engine/test/run_bench.py --rust-wasm engine/rust/target/wasm32-unknown-unknown/release/dawg_engine.wasm
```

`--lib` matters: the native harness uses std's panic handler and the wasm library has its own.
CI's **Engine** job runs all of this, including the Rust WebAssembly build, and fails if any
samples differ. You can also load a `.wasm` into the bench page with **Load engine.wasm**:
after a run it reports whether its samples match the built-in engine.

## Where this is going

1. **Rust instruments inside today's mixer.** An AudioWorkletNode is an ordinary Web Audio
   node, so a Rust synth can plug into the existing channel strips and inserts while the rest
   of the app stays JavaScript.
2. **Port the rest one at a time:** drum voices, sampler, then the insert effects. The current
   engine keeps working throughout.
3. **Move the sequencer and mixer into the engine.** Web Audio becomes only the output; export
   runs the same code in a Worker, faster than real time, and the look-ahead timer goes away.
4. **Native audio for the desktop app** (cpal, ASIO on Windows), only if latency tests call for it.

## Rules for the real engine

- **Plain C-style exports, no wasm-bindgen glue inside the worklet.** The audio thread's global
  scope lacks things like TextDecoder in some browsers, which wasm-bindgen's JavaScript expects.
- **No allocation and no panics on the audio thread.** Voices live in a fixed pool; the Rust build
  uses `panic = "abort"` and traps instead of unwinding.
- **Messages, not shared memory.** Notes and parameters go in by message or by writing into the
  engine's memory before playback, so no cross-origin isolation headers are needed and any static
  host works.
- **The sequencer lives in the engine.** Events carry sample positions; voices start and stop exactly.
- **Determinism.** No libm: sine, cosine, exp and square root are written as polynomials and Newton
  steps, identical in C and Rust, and nothing is fused or reordered (`-ffp-contract=off`; Rust never
  contracts). Same input, same samples, on every machine.
- **Commit the built `.wasm`**, the way `index.html` is committed, so people working only on the app
  need nothing but Node.
