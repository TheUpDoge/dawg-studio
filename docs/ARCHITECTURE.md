# How DAWG Studio works

DAWG Studio is one page. `tools/build.mjs` concatenates `src/js/*.js` in file-name order inside a single closure, inlines `src/style.css` (with the fonts as data URIs) and drops the result into `src/shell.html`. Everything below lives in that one script.

## The project: `P`

All song data is one plain-JSON object, `P`. Undo, autosave, project files and account sync all just copy it.

```js
P = {
  name, bpm, swing,                      // swing 0..1 delays the off-beat 16ths
  channels: [{ id, name, type, color, vol, pan, mute, solo, mixer, root, sc, choke, preset, sample, params }],
  patterns: [{ id, name, len, color, notes: { [channelId]: [{ s, l, p, v }] } }],
  song: { tracks: [{ name, mute }], clips: [{ id, pat, track, start, len }] },
  mixer: [master, insert1 … insert8],    // master: { vol, glue }; inserts: { name, vol, pan, mute, solo, lo, mid, hi, drive, rev, dly, pump }
  fx: { rvSize, rvTone, rvRet, dlTime, dlFb, dlTone, dlRet }
}
```

- Time is counted in **steps** (16th notes). A pattern is 16, 32, 48 or 64 steps long. Clip `start` and `len` are in **bars** (16 steps).
- A note is `{ s: start step, l: length in steps, p: MIDI pitch, v: velocity 0..1 }`. Starts can be fractional (1/32 snap).
- **Steps are notes.** A rack step is just a 1-step note on the channel's `root` pitch. If every note of a channel in a pattern looks like that, the rack draws step buttons; otherwise it draws a mini piano roll (`isStepMode`).
- `normalize()` in `03-model.js` repairs anything loaded from storage or a file: unknown fields go, ranges are clamped and missing parameters get defaults. Extend it when the format changes, so old songs keep opening.

### Project format

A `.dawg.json` file is `{ "format": "dawg-studio-project", "version": 1, "project": P, "samples": { id: { name, b64 } } }`. Samples are the original audio files, base64-encoded; the built-in sampler sound is `builtin:stab` and needs no data.

## Audio engine (`02-audio.js`)

Every sound is synthesised with the Web Audio API. `new Engine(ctx, live)` builds the mixer graph on any `AudioContext`; the same code runs the live context and the offline export.

```
voice ─► channel strip (gain, pan) ─► insert: EQ ─► drive ─► pump ─► fader ─► pan ─┬─► master
                                                                                  ├─► reverb send ─► reverb bus ─┐
                                                                                  └─► delay send  ─► delay bus  ─┤
master: fader ─► glue compressor ─► limiter ─► safety clipper ─► output ◄──────────────────────────────┘
```

- **Instruments** are entries in `INST`: a label, a parameter list (which also generates the editor UI) and a `play(E, ch, pitch, vel, time, dur)` function that builds a voice from oscillators, buffers, filters and gains. `dur` is the note length in seconds, or `null` for a held key (the voice then gets a `release(time)` function).
- **Pump** (sidechain feel): any channel with `sc: true` (the kick, by default) calls `E.duck(t)`, which dips every insert whose `pump` is above zero and lets it recover over about a beat.
- **Reverb** is a convolver with a procedurally generated impulse response. **Delay** is a tempo-synced ping-pong between two delay lines.
- **Choke groups**: closed and open hats share group 1, so a closed hat cuts a ringing open hat.

### The WASM engine (`09-core.js`, `worklet/core.js`, `engine/core`)

A synth channel whose `engine` is `'wasm'` plays on `engine/core` instead of `playSynth()`. `Engine` owns a `CoreHost`, which starts the engine when the audio starts (loads `worklet/core.js` from a `data:` URL, then a probe node builds the engine's tables) and keeps one `AudioWorkletNode` per such channel, connected to the channel's strip like any voice. `triggerNote()` asks `E.core.play()` first: it posts the note (time, pitch, velocity, length, parameters) to the channel's node and returns a voice object for held keys; it returns `undefined` when the engine can't take the note (not started, failed, full), and the Web Audio synth plays it. In the worklet each event is handed to the engine during the render quantum that holds its frame. `allOff()` posts a stop, which also cancels the notes the transport had queued after it. For an export, `CoreHost.preload()` hands each engine channel all of its notes, worked out by `forEachNote()` (the same code `scheduleStep()` uses), before rendering starts.

## Sequencer (`07-main.js`)

Classic look-ahead scheduling on the audio clock: every 25 ms (a `setInterval`, plus a Worker so it keeps ticking in background tabs) `tick()` schedules every step that starts within the next 160 ms. `scheduleStep()` asks `activeAt()` which patterns are sounding at that step (one pattern in Pattern mode, or every clip that covers the step in Song mode, with clips looping their pattern) and triggers their notes with sample-accurate times. A queue of `{ step, time }` lets the animation frame find out what is audible *now* to move the playheads.

## Export (`renderOffline`, `06-io.js`)

The song is rendered in an `OfflineAudioContext` faster than real time. Notes are scheduled one bar at a time while the render is suspended (`suspend()`), so only a bar or two of voices exist at once. Browsers without offline suspend schedule everything up front, which is slower. The buffer becomes a 16-bit WAV (`encodeWav`). Inside Claude's artifact viewer, which can't save `.wav`, the WAV goes into a store-only `.zip` (`zipStore`). MP3 uses lamejs, loaded on demand.

## Editors (`05-editors.js`)

The piano roll and the playlist are canvases. A `CanvasView` puts a viewport-sized canvas, `position: sticky`, inside a big empty "spacer" div in a scrolling container. The browser handles scrolling (finger, wheel, trackpad, scrollbars) and the canvas redraws only what is visible from `scrollLeft` and `scrollTop`.

`bindGestures()` turns pointer events into editor actions with two models:

| | Mouse | Touch |
| --- | --- | --- |
| empty space | press creates (drag places it); Ctrl/Shift-drag box-selects | tap creates; hold then drag draws a long note or clip |
| a note or clip | click selects; drag moves the selection; drag the end to resize | tap deletes; hold then drag moves or resizes |
| delete | right-click or right-drag | tap |

Holding before a touch drag lets an ordinary swipe scroll. Once a hold starts a drag, `touchmove` is cancelled so the page stays still.

## Saving (`06-io.js`)

- **Autosave** to `localStorage` after every change (debounced), along with which view and pattern were open.
- **Inside Claude**, the page also saves to the viewer's private account storage (the `db` capability), so a song follows them between devices, and offers files through the `downloads` capability. Both features turn themselves off anywhere else.
- **Undo** keeps up to 100 JSON snapshots of `P`. One knob gesture is one undo step.

## The web build (`manifest.webmanifest`, `sw.js`)

`index.html` links a web app manifest, and `08-extras.js` registers `sw.js` when the page is served over HTTPS (or from localhost). The service worker caches the app shell and fetches the page network-first, so updates arrive while it keeps working offline. Chrome and Edge then offer to install it as an app. Bump `VERSION` in `sw.js` when the shell changes.

## Adding things

- **A synth preset:** add an entry to `SYNTH_PRESETS`. Any parameter you leave out uses the default.
- **An instrument:** write `playThing(E, ch, p, vel, t, dur)` (use `voiceOut(E, ch)` for the output and `mkVoice(...)` to return it), then add `thing: { label, root: 60, play: playThing, params: [...] }` to `INST`. It shows up in **+ Channel**, with a generated editor.
- **A mixer effect:** add nodes in `Engine.mkInsert()`, a field in the insert defaults (`INS_DEF` and `normalize()`), an update in `Engine.updIns()` and a knob in `renderMixer()`.

## The WebAssembly engine, stage by stage (`engine/`)

The plan is to move sound generation from Web Audio nodes into one engine written in Rust, compiled to WebAssembly and run in an AudioWorklet. Stage 1 has started: the synth runs on [`engine/core`](../engine/core/) when a channel's switch is on (see above). The migration goes in stages, so the app keeps working throughout:

1. Rust instruments as AudioWorkletNodes inside today's mixer graph (a worklet node is an ordinary Web Audio node). **Done for the synth** (beta, per channel).
2. Port the drum voices, the sampler and the insert effects one at a time.
3. Move the sequencer and mixer into the engine; Web Audio becomes only the output, and export runs the same code in a Worker.
4. Native audio for a desktop build, only if latency tests call for it.

The rules the engine follows (C-style exports, no allocation on the audio thread, messages instead of shared memory, deterministic math) are in [engine/README.md](../engine/README.md).
