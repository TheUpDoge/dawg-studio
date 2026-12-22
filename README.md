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

## Performance preview

Press **F8** or open **Menu → Performance pads**. The Rack layout follows channel order in banks of 16. Hit the top of a pad for more velocity. On a keyboard the four rows use `1234`, `QWER`, `ASDF` and `ZXCV`. Choose **Minor**, **Major**, **Pentatonic** (minor pentatonic) or **Chromatic** to spread one instrument across all pads. Select an instrument and octave. Pitches start at the channel root.

**Record** switches to Pattern playback and arms the current pattern. Play once the clock starts. Tap **Armed** to disarm while listening. **Panic** releases notes, stops playback and disarms recording.

For a controller, choose **Connect MIDI**, then **MIDI learn** in the Rack layout. Touch a destination pad and play one MIDI note to assign it. Repeat for each pad. Reassigning a note replaces its old destination. To remove one, choose MIDI learn, select the pad and use **Clear mapping**. Save your project to keep the assignments. Mapping uses note numbers across MIDI channels while the Rack pad panel is open. Scale mode passes MIDI pitches directly to its chosen instrument. Closing the panel restores normal keyboard routing.

### Song volume automation

Start with clips in Song, then choose **Mixer → EQ + Lane** on an insert. Draw a repeating baseline, then tap the narrow song overview or select a specific bar. Use the large lane to draw 16 steps for that bar, or set **Through bar** and apply a fade. Fades overwrite each selected bar, including both endpoints. **Play here** starts Song playback at that bar. Custom bars appear pink in the overview and the selected bar appears gold. Copy and paste work within the open insert. Clear a custom bar to return it to the baseline. Pattern playback always uses the repeating lane.

Run `python test/performance_test.py` with Playwright Chromium for touch, keyboard, simulated MIDI, recording, project reload and rendered automation checks.

## Production preview

- **Rack → Add channel → Sampler**. Tap its name, load an audio file or use the built-in stab, then choose **Waveform & slices**. Drag either edge or use In and Out. Listen previews your selection. Apply trim changes only the playback range. Add slices to rack creates 2, 4, 8 or 16 equal one-shot channels sharing that sample. Program hits on the new rows. The original stays in place.
- **Mixer → EQ + Lane**. Set the mid band's frequency (40–16,000 Hz), Q and gain, plus low and high shelves. Try a narrow cut by raising Q and lowering Mid gain. Press Play and monitor the selected insert. Switch to Master for the full spectrum.
- **Draw volume** on the 16 bars below the EQ. Each bar controls a sixteenth note from silence to the fader level. The lane loops every bar in both Pattern and Song playback and exports. Try Pulse or Rise, or Clear lane to bypass. The lane also changes the signal sent to reverb and delay.
- **Menu → Export stems**. Choose Song or Pattern in the transport first. Select channels and render a ZIP of aligned 44.1 kHz stereo 16-bit WAVs. Place all files at the same starting position. Each channel runs alone through the mixer and master. Shared compression, pump and effects can differ from the full mix. Playlist and mixer mutes still apply. A channel with no hits in this arrangement produces silence.
- **Phone check**. Try a short pattern with two stems first. The size estimate covers output audio only. Rendering needs extra memory. Closing the sheet cancels the remaining queue after the current channel finishes.

Use this preview to reopen projects with automation and trims. Older builds can discard new settings. Keep a separate project file before moving between versions.

Run `python test/production_test.py` with Playwright Chromium to exercise the production workflow.

## Keep alternate mixes

Open **☰ → Mix versions**, enter a name such as “Dry vocals”, and press **Save new version**. Each take includes the song and its loaded samples. Pick a version to download it without interrupting your session, or restore it and use Undo to return to the previous song.

Versions stay in this browser on this device. Private browsing, clearing site data or moving the standalone HTML file can make them unavailable. Keep important work as a **.dawg.json** project file. If the menu button turns amber, open it to check for a storage failure or missing sample audio.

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
