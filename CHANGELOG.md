# Changelog

## Unreleased

- Experimental `engine/`: a Rust/WebAssembly synth engine spike and a bench page that compares it with today's Web Audio voices on your own device
- CI builds the Rust engine to WebAssembly and checks that it renders the same samples, bit for bit, as the C and native builds

## 0.2.0: desktop polish

- Piano roll: click selects, Ctrl/Shift-drag box-selects, drag moves or resizes the whole selection, and right-click or right-drag deletes
- Shortcuts: Ctrl+A, Ctrl+C/X/V, Ctrl+D, Delete, arrow keys (move and transpose), F5/F6/F7/F9 to switch views, Esc, and ? for help
- Ctrl+wheel and trackpad pinch zoom in the piano roll (add Shift for vertical zoom) and the song playlist
- Song playlist: click selects a clip, double-click opens its pattern, Ctrl+D duplicates and Delete removes it
- MIDI keyboard input with velocity and sustain pedal (Chrome and Edge); records into patterns
- Ghost notes from other channels in the piano roll, plus a hover highlight on rows and keys
- Channel editor: fill every 2, 4 or 8 steps, nudge left or right, clear
- Full-screen button, redo button and themed scrollbars
- Installable as an app with offline support (web manifest + service worker); fonts are now embedded
- Lighter hi-hat voices (one source per hit instead of six oscillators)
- The export shows elapsed time in browsers that render without progress updates

## 0.1.0: first release

- Channel rack with step sequencing, swing and accents
- Canvas piano roll with velocity lane and touch support
- Song playlist with looping clips
- Mixer: 8 inserts with EQ, drive, pan, sends and pump; reverb and ping-pong delay buses; master glue and limiter
- Drum machines, a two-oscillator synth with presets, and a sampler
- WAV and MP3 export, project files, autosave and undo/redo
- Demo song: *Neon Drive*
