# engine/core: DAWG's sound engine in Rust

Step 1 of the engine roadmap: DAWG's subtractive synth, rewritten in Rust, compiled to
WebAssembly and run in an AudioWorklet. A synth channel plays on it when its editor's
**WASM engine (beta)** switch is on; everything else still plays on Web Audio. It sounds
the same as the Web Audio synth, puts every event on its exact sample, and needs far less
CPU at high polyphony.

## What is measured

All from `cargo test`, `test/engine_test.py` and the bench, on a 2-core cloud server with
Chrome 158 and on GitHub's runners (Dec 2026).

| Claim | Evidence |
|---|---|
| Same math as Chrome's Web Audio | `tests/chrome.rs`, against Chrome measurements: oscillators within -97 dB, envelopes within 4.7e-7, filter impulse responses within 1.2e-6, filter sweeps -122 dB. |
| Same notes as DAWG's Web Audio synth | `calibration/voice_check.py`: 72 notes (9 presets, 4 pitches and lengths, 44.1 and 48 kHz) of DAWG's own `playSynth()` in Chrome against the engine: worst -69.5 dB (a low Dream Pad note over 4 s, where a detuned oscillator's step differs from Chrome's in its last bit and the phase drifts), 64 of 72 between -80 and -119 dB. |
| Same song | `test/engine_test.py`, export A/B of each synth channel in the Neon Drive demo, 66 s: level 0.000 dB, timing offset 0 samples, difference -70.6 dB (Arp) to -100.4 dB (Bass); whole song -80.5 dB. |
| Browser = native | The WebAssembly in Chrome's AudioWorklet renders the same samples, bit for bit, as the native build (4 channels x 20 s), so native tests speak for the browser. |
| Exact timing | `tests/engine.rs`: notes start on the first frame at or after their time, moving a note by whole frames moves its sound exactly, releases and ends land on their frames, and the output never depends on the block size (1, 128 or random). |
| Live playback | 60 s of the demo, all four synth channels on the engine: 618 notes, 0 late, 0 dropped. |
| CPU | Same Neon Lead voices, Web Audio vs the engine, 10 s at 48 kHz offline: 2.1-2.9x less CPU at 8 voices, 4.0-5.8x at 32, 8.3-12.5x at 128 (Web Audio renders 128 voices at 0.3x real time, so it cannot play them live; the engine at 2.3-3.2x). Native, busy case (filter moving every sample): 128 Neon Lead voices take 16-24% of a core. |

Not yet measured: Safari (iPhone and Mac), Firefox, phones' CPU, and real speakers.

## How it works

- **Timing.** An event at time `t` takes effect on frame `ceil(t * sampleRate - 1e-6)`, the
  first frame at or after it, the rule Web Audio follows. Oscillators start with the
  sub-sample phase offset of the true start time; envelopes and the filter are computed
  at exact frame times. A note that reaches the engine after its frame (a stalled main
  thread) starts at once and whole, and is counted.
- **Math.** Wavetables, oscillator phase, AudioParam automation and the biquad follow
  Chrome's implementation, measured (see `calibration/`). The filter coefficients are
  recomputed every sample while the cutoff moves, as Chrome does, with `tan` as a
  [7/6] Pade ratio (relative error under 1e-12).
- **Voices.** Up to 192 per channel; the 193rd fades the oldest out over 8 ms. Stop fades
  every voice over 8 ms and cancels the notes the transport had queued after it.
- **Safety.** No allocation and no panics on the audio thread; parameters are clamped to the
  knob ranges; a non-finite sample silences the block and resets the voices (counted).
- **Interface.** Plain C-style exports, no glue code, one static block of memory (8 MB):
  `engine_init(sampleRate)`, `synth_new()`, `params_ptr()` + `synth_set_params(h, slot)`,
  `synth_note_on(h, t, id, pitch, vel, dur, slot)`, `synth_note_off(h, t, id)`,
  `synth_kill(h, t)`, `synth_process(h, frame, n)`, `synth_out_ptr(h)`, `synth_stat(h, k)`.
  Up to 16 synth channels per AudioContext.
- **In the app.** `src/worklet/core.js` hosts it (one instance per AudioContext, one
  processor per channel); `src/js/09-core.js` connects it to the mixer and transport. The
  engine starts with the audio, so building its tables (tens of milliseconds) never
  interrupts playback. For an export, every note of an engine channel is handed over
  before rendering starts.

## Files

| Path | What it is |
|---|---|
| `src/synth.rs` | The synth: voices, envelopes, filter, event queue. |
| `src/tables.rs` | Chrome-style band-limited wavetables. |
| `src/lib.rs` | The engine and its WebAssembly exports. |
| `src/bin/render.rs` | Renders a scenario file natively (used by the tests in `calibration/` and `test/engine_test.py`). |
| `src/bin/bench.rs` | CPU benchmark. |
| `tests/chrome.rs`, `tests/fixtures/` | The engine against Chrome measurements. |
| `tests/engine.rs` | Timing and robustness. |
| `calibration/` | How Chrome was measured (see its README). |
| `wasm/dawg_core.wasm` | The build the app embeds. Built by CI; committed so the app builds with Node alone. |

## Build and test

```sh
cd engine/core
cargo test --release                  # Chrome's math, timing, robustness
cargo run --release --bin bench       # CPU use
cargo build --release --bins          # the render tool, for test/engine_test.py
```

`rust-toolchain.toml` pins Rust 1.97.0 so the WebAssembly can be rebuilt byte for byte.
CI (`.github/workflows/ci.yml`, job "Core engine") runs the tests, builds
`dawg_core.wasm`, fails if `wasm/dawg_core.wasm` differs from its build, then runs
`test/engine_test.py`. To update the wasm after changing the engine, either copy the
build from the CI job (an artifact, and printed in the log as base64 with its SHA-256),
or build it yourself and commit it with the rebuilt `index.html`:

```sh
rustup target add wasm32-unknown-unknown
cargo build --release --lib --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/dawg_core.wasm wasm/
cd ../.. && node tools/build.mjs
```
