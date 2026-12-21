# Contributing to DAWG Studio

Thanks for helping. Bug reports, sounds, presets, docs and code are all welcome.

## Reporting a bug

Open an issue that says:

- what you did, what you expected and what happened
- your browser and device (for example "Chrome 131 on Windows 11" or "Safari on iPhone 15")
- if you can, the project file (**☰ → Save project file**) and any error from the browser console (F12)

## Making a change

1. Fork the repository and create a branch.
2. Edit the files in `src/`, not `index.html`, which is generated.
3. Run `node tools/build.mjs` to rebuild `index.html`, then open it in a browser and try your change on a desktop and at a phone size (the browser's device toolbar works).
4. Run the smoke test if you can:
   ```sh
   pip install playwright && python -m playwright install chromium
   python test/smoke_test.py
   ```
5. Commit both your `src/` changes and the rebuilt `index.html`, then open a pull request that says what changed and why.

CI runs `node tools/build.mjs --check`. It fails when the JavaScript has a syntax error or `index.html` is out of date.

The app needs only Node and a browser: the WASM engine it embeds is committed as `engine/core/wasm/dawg_core.wasm`. Working on the engine itself needs Rust (pinned in `engine/core/rust-toolchain.toml`) and Python with Playwright and numpy; CI rebuilds the wasm, fails if the committed file differs, and runs `test/engine_test.py`. Build steps are in [engine/core/README.md](engine/core/README.md); the earlier spike's are in [engine/README.md](engine/README.md).

## Ground rules

- **One file, no dependencies.** The app must keep working as a single `index.html` that someone can double-click. No frameworks, no npm packages at runtime and no build step beyond `tools/build.mjs`.
- **Plain modern JavaScript** for current Chrome, Edge, Firefox and Safari. All files share one closure, so keep top-level names distinct.
- **User text is text.** Anything that comes from a project file or a person (names, notes) goes into the page with `textContent` (the `h()` helper's `text`), never `innerHTML`.
- **Touch and mouse both work.** Test new interactions with a mouse and with touch emulation.
- **Keep it fast.** Draw only what is visible, and keep audio voices light (they are created for every note).
- **Old projects keep opening.** If you change the project format, extend `normalize()` in `03-model.js` so older files still load.

## Good first contributions

- A new synth preset in `SYNTH_PRESETS` (`src/js/02-audio.js`)
- A new drum voice: write a `playX(E, ch, pitch, vel, t, dur)` function and add an `INST` entry with its parameters; the editor UI is generated from that list
- Translations of the help text
- Accessibility improvements: labels, focus order, keyboard access to the rack

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the pieces fit together.
