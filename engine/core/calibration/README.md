# Calibration: measuring Chrome so the engine can match it

The WASM synth has to sound like the Web Audio synth it replaces, so its math is taken
from measurements of Chrome rather than from guesses. The pipeline, in order:

| Step | Script | What it does |
|---|---|---|
| 1 | `measure.py [CHROME]` | Renders oscillators, PeriodicWaves, envelopes and filters in headless Chrome (OfflineAudioContext) and saves the raw samples to `out/`. |
| 2 | `analyze.py`, `model.py`, `envmodel2.py` | Python models of Chrome's wavetables, oscillator phase, AudioParam automation and biquad, checked against `out/` to float precision. |
| 3 | `make_fixtures.py [OUT]` | Cuts the measurements into `../tests/fixtures/*.bin`. |
| 4 | `cargo test --release` | `tests/chrome.rs` checks the Rust engine against those fixtures. |
| 5 | `voice_check.py [CHROME]` | Whole notes: DAWG's own `playSynth()` (pulled from `src/js`) in Chrome vs the native engine, for every preset. Needs `cargo build --release` first. |

`out/` is not committed (about 20 MB); the fixtures are. Set `DAWG_MEASURE` to use
another folder. Needs Python 3, numpy and Playwright.

What the measurements found, and the engine follows:

- Wavetables: 2048 points up to 24 kHz, 4096 above (we stop at 4096); 36 pitch ranges;
  partials per range halve every 3 ranges; normalised by range 0's peak; neighbouring
  ranges cross-faded by pitch.
- Oscillator: phase kept in double, increment in float, linear interpolation, the start
  phase offset by the fraction of a frame the start time falls past a frame.
- AudioParam: an event takes effect on the first frame at or after its time; a target
  curve that follows a ramp starts from the ramp's last rendered value.
- Biquad: the Audio EQ Cookbook in double, coefficients recomputed every frame while the
  cutoff moves (Q in dB for low- and high-pass, linear for band-pass).
- A Chrome bug: an oscillator whose frequency is set with `setValueAtTime` (as DAWG
  0.2.0 does) starts at the wrong phase and a frame late when its start time falls inside
  a 128-frame render quantum. With `frequency.value` it starts exactly. The engine follows
  the correct behaviour.
