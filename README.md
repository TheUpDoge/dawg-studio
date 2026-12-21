# DAWG Studio

An open-source, pattern-based music studio that runs in your browser. It has drum machines, synths, a sampler, a step-sequencer rack, a piano roll, a song playlist and a mixer, all in **one HTML file** with no install, no account and no server.

![The song playlist with the Neon Drive demo playing](docs/screenshots/desktop-song.png)

**[Open DAWG Studio](https://theupdoge.github.io/dawg-studio/)** · MIT licensed · Works on PC, Mac, Linux, Android and iPhone

## Features

- **Channel rack**: a step sequencer with 1–4 bar patterns, swing and per-step accents.
- **Piano roll**: draw, select, box-select, copy, paste, duplicate and transpose. It has a velocity lane, ghost notes from other channels and a playable keyboard.
- **Song playlist**: arrange pattern clips on tracks. A clip stretched past its pattern loops it.
- **Mixer**: 8 inserts with 3-band EQ, drive, pan, reverb and delay sends, and a sidechain-style **pump** triggered by the kick. The master has a glue compressor, a limiter and a safety clipper.
- **Instruments**: kick, snare, clap, closed and open hats, tom, cowbell, a two-oscillator synth with unison and 8 presets, and a sampler for your own sounds. Every sound is synthesised live with the Web Audio API.
- **Playing and recording**: use a MIDI keyboard (Chrome and Edge) or your computer keyboard, and record into patterns, quantised.
- **Export**: WAV or MP3, plus project files that carry your samples.
- **Desktop-class editing**: FL-style shortcuts (F5 to F9), Ctrl+wheel zoom, multi-select and undo/redo.
- **Phones and tablets**: tap to add, hold to drag and swipe to scroll.
- **Offline**: the web build works without a connection and installs as an app.

| Rack | Piano roll | Mixer |
| --- | --- | --- |
| ![Channel rack](docs/screenshots/desktop-rack.png) | ![Piano roll](docs/screenshots/desktop-piano.png) | ![Mixer](docs/screenshots/desktop-mixer.png) |

## Quick start

- **Online:** open the link above and press play to hear the demo song, *Neon Drive*.
- **Offline, no setup:** download `index.html` and double-click it. That file is the whole app.
- **Install it on your PC:** in Chrome or Edge, open the site and click the install icon in the address bar (or open the ☰ menu and choose **Install as an app**). DAWG Studio then gets its own window and works offline.

## Keyboard and mouse

| Keys | What they do |
| --- | --- |
| Space | Play / stop |
| F5 · F6 · F7 · F9 | Song · Rack · Piano roll · Mixer |
| Z S X D C V … / Q 2 W 3 E … | Play the selected channel (two octaves); `-` and `=` change octave |
| Ctrl+A | Select every note in the piano roll |
| Ctrl+C · Ctrl+X · Ctrl+V | Copy, cut and paste notes |
| Ctrl+D | Duplicate the selected notes or clip right after itself |
| Delete | Delete the selected notes or clip |
| Arrow keys | Move notes by the snap (Shift: a beat), transpose (Shift: an octave), or move the selected clip |
| Ctrl+Z · Ctrl+Shift+Z | Undo · redo |
| Ctrl+S | Save the project file |
| ? | Help |

In the piano roll and the song playlist, **click** to add, **drag** to move, drag the right edge to resize, **Ctrl-drag** to box-select, **right-click or right-drag** to delete and **Ctrl+wheel** to zoom. Knobs and faders drag up and down; double-click resets them.

## Put it on GitHub Pages

1. Push these files to a GitHub repository (or fork this one).
2. In the repository, open **Settings → Pages**. Under **Build and deployment**, choose **Deploy from a branch**, pick `main` and `/ (root)`, and save.
3. After a minute your studio is live at `https://<your-user>.github.io/<repo>/`.

Nothing needs building on the server: `index.html` is already the finished app.

## Develop

The app is plain JavaScript with no dependencies and no framework.

```
src/
  shell.html      page skeleton (markup only)
  style.css       all styles; fonts are embedded at build time
  fonts/          Barlow Semi Condensed, Michroma, Share Tech Mono (OFL)
  js/             app code, concatenated in file-name order inside one closure
    01-util.js      helpers, icons
    02-audio.js     instruments, mixer graph, effects, scheduler, offline render, WAV
    03-model.js     project format, demo song, validation
    04-ui.js        knobs, faders, sheets, rack, channel editor, mixer view
    05-editors.js   canvas piano roll and song playlist
    06-io.js        autosave, project files, export (WAV/ZIP/MP3)
    07-main.js      transport, live notes, recording, undo, keys, startup
    08-extras.js    MIDI input, full screen, install-as-app, offline support
    09-core.js      the WASM engine (beta): synth channels on engine/core
    99-boot.js      starts the app
  worklet/core.js   the AudioWorklet that runs the WASM engine
tools/build.mjs   builds index.html (zero dependencies)
test/smoke_test.py   headless browser test
test/engine_test.py  WASM engine test: A/B against Web Audio, bit-exact against native
engine/           the Rust/WebAssembly engine (engine/core) and its spike (see engine/README.md)
```

```sh
node tools/build.mjs            # rebuild index.html after editing src/
node tools/build.mjs --check    # what CI runs: syntax check + "is index.html up to date?"
node tools/build.mjs --artifact # dist/artifact.html: a build without the manifest or service worker, for embedding

pip install playwright && python -m playwright install chromium
python test/smoke_test.py       # add --shots to save screenshots
pip install numpy && python test/engine_test.py   # the WASM engine; bit-exact check needs engine/core built
```

`index.html` is committed on purpose so GitHub Pages can serve it as is. Rebuild it after every source change; CI fails if you forget. For how the audio engine, sequencer and editors fit together, read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Project files

Songs save as `.dawg.json`: plain JSON with the song plus any loaded samples (base64). Open [`examples/neon-drive.dawg.json`](examples/neon-drive.dawg.json) from **☰ → Open project file** to load the demo. The format is described in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#project-format).

## Engine (beta)

[`engine/core`](engine/core/) is the next sound engine: Rust compiled to WebAssembly, running on the browser's audio thread, so one engine can serve the web app, phones and a future desktop app. Synth channels can use it now: turn on **WASM engine (beta)** in a synth channel's editor. It sounds the same as the Web Audio synth (an export of the demo song matches it to -80 dB, with every note on the same sample), its WebAssembly renders bit for bit like its native build, and at 128 voices it needs about 8–12× less CPU than Web Audio. Drums and the sampler still play on Web Audio. Details, numbers and build steps are in [engine/core/README.md](engine/core/README.md); the spike that came first is in [engine/README.md](engine/README.md).

## Roadmap

Ideas, roughly in order. Pull requests are welcome.

- A Rust sound engine compiled to WebAssembly, ported one instrument at a time: the synth is done ([`engine/core`](engine/core/)); drums, the sampler and effects are next
- A desktop app with Tauri: installers, native open and save dialogs, MIDI on macOS
- Automation lanes (filter sweeps, volume rides)
- Filter, chorus and bitcrusher effects; routing an insert into another insert
- Record audio into the sampler (in browsers that allow the microphone)
- MIDI file import and export
- Pattern variations and clip colours; markers and a loop region in the song
- Themes, including a light one

## Contributing

Bug reports, ideas and pull requests are all welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © 2026 TheUpDoge and DAWG Studio contributors.
The embedded fonts are under the SIL Open Font License 1.1. MP3 export loads the lamejs encoder (LGPL-3.0) from jsDelivr the first time it is used. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
