"""DAWG Studio WASM engine test (headless Chromium via Playwright): the Phase 1 gate.

    pip install playwright numpy && python -m playwright install chromium
    python test/engine_test.py              # tests index.html
    CHROME=/path/to/chrome python test/engine_test.py

Checks: the engine starts; synth channels play on it live, with no late notes, held keys
release and stop cancels what was queued; old projects open unchanged; an export A/B of
every synth channel in the Neon Drive demo, WASM engine against the Web Audio synth (level,
timing, waveform); the browser's WebAssembly renders bit-identical to the native build of
the same source (needs `cargo build --release` in engine/core, else skipped); and CPU use
against Web Audio for the same voices.
"""
import base64, json, os, pathlib, struct, subprocess, sys, tempfile, time
import numpy as np
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
PAGE = (ROOT / "index.html").as_uri()
RENDER = ROOT / "engine" / "core" / "target" / "release" / "render"
FAIL = []

def check(cond, msg):
    print(("  ok   " if cond else "  FAIL ") + msg)
    if not cond: FAIL.append(msg)

def offline_only(route):
    url = route.request.url
    route.continue_() if url.startswith(("file:", "data:", "blob:")) else route.abort()

# Seeded Math.random, so both renders of an A/B get the same reverb and noise.
SEED = "window.__seed = s => { let x = s >>> 0 || 1; Math.random = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; };"

HELPERS = r"""
window.__b64 = f32 => { const u = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
window.__render = async (setup) => { // renders the song with channels set up by setup(P); restores the project after
  const keep = JSON.stringify(DAWG.project), P = DAWG.project;
  setup(P); __seed(1);
  try { const b = await DAWG.renderOffline('song'); return [b.getChannelData(0).slice(), b.getChannelData(1).slice()]; }
  finally { const o = JSON.parse(keep); for (const k in o) P[k] = o[k]; }
};
window.__cmp = (a, b) => { // b against reference a: error and level in dB, sample lag by cross-correlation
  let sa = 0, sb = 0, sd = 0, pk = 0, n = 0;
  for (let c = 0; c < 2; c++) { const x = a[c], y = b[c]; for (let i = 0; i < x.length; i++) { const d = y[i] - x[i]; sa += x[i] * x[i]; sb += y[i] * y[i]; sd += d * d; if (Math.abs(d) > pk) pk = Math.abs(d); } n += x.length; }
  let best = 0, bestLag = 0;
  for (let lag = -4; lag <= 4; lag++) { let s = 0; const x = a[0], y = b[0]; for (let i = 4; i < x.length - 4; i++) s += x[i] * y[i + lag]; if (s > best) { best = s; bestLag = lag; } }
  return { err: 10 * Math.log10(sd / sa), level: 10 * Math.log10(sb / sa), peakDiff: pk, rms: 10 * Math.log10(sa / n), lag: bestLag };
};
true; // (a script ending in a function would be called by evaluate)
"""

def main():
    with sync_playwright() as p:
        launch = {"args": ["--autoplay-policy=no-user-gesture-required"]}
        if os.environ.get("CHROME"): launch["executable_path"] = os.environ["CHROME"]
        b = p.chromium.launch(**launch)
        ctx = b.new_context(viewport={"width": 1366, "height": 768})
        ctx.route("**/*", offline_only)
        ctx.add_init_script(SEED)
        page = ctx.new_page(); logs = []
        page.on("console", lambda m: logs.append(f"{m.type}: {m.text}") if m.type == "error" else None)
        page.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
        page.goto(PAGE); page.wait_for_timeout(400)
        page.evaluate(HELPERS)
        print(f"engine test in {b.browser_type.name} {b.version}")

        print("start")
        check(page.evaluate("() => DAWG.core.state()") == "off", "nothing starts before the first gesture")
        page.click("#btnPlay"); page.wait_for_timeout(300); page.click("#btnPlay")
        t0 = time.time()
        while page.evaluate("() => DAWG.core.state()") == "loading" and time.time() - t0 < 10: page.wait_for_timeout(50)
        st = page.evaluate("() => DAWG.core.state()")
        check(st == "ready", f"the engine starts with the audio ({st} {page.evaluate('() => DAWG.core.why()')})")

        print("projects")
        old = page.evaluate("""() => { const o = JSON.parse(JSON.stringify(DAWG.project)); for (const c of o.channels) delete c.engine;
            const P = DAWG.lib.normalize(o); return P.channels.map(c => c.engine); }""")
        check(old and all(e == "webaudio" for e in old), "a 0.2.0 project opens with every channel on Web Audio")
        kept = page.evaluate("""() => { const o = JSON.parse(JSON.stringify(DAWG.project));
            for (const c of o.channels) c.engine = c.type === 'kick' ? 'wasm' : c.type === 'synth' ? 'wasm' : 'warp';
            const P = DAWG.lib.normalize(o); return P.channels.map(c => [c.type, c.engine]); }""")
        check(all((e == "wasm") == (t == "synth") for t, e in kept), "the engine setting survives a save; only synth channels can use it")

        print("live playback on the engine")
        page.evaluate("() => { for (const c of DAWG.project.channels) if (c.type === 'synth') c.engine = 'wasm'; DAWG.core.sync(); }")
        page.wait_for_timeout(300)
        stat = page.evaluate("() => DAWG.project.channels.filter(c => c.type === 'synth').map(c => DAWG.core.status(c))")
        check(stat and all(s == "wasm" for s in stat), f"every synth channel is on the engine ({stat})")
        page.evaluate("() => { DAWG.ui.mode = 'song'; DAWG.play(); }")
        page.wait_for_timeout(5000)
        s1 = page.evaluate("() => DAWG.core.stats()")
        check(s1 and s1["nodes"] == 4 and s1["got"] > 20, f"notes reach the engine ({s1 and s1['got']} messages to {s1 and s1['nodes']} channels)")
        check(s1 and s1["late"] == 0 and s1["queueFull"] == 0 and s1["resets"] == 0 and s1["bad"] == 0,
              "no late notes, no overflow, no bad values in 5 s of playback" + (f": {s1}" if s1 and (s1['late'] or s1['queueFull'] or s1['resets'] or s1['bad']) else ""))
        # held keys on the engine, from MIDI, while the song plays. Like Web Audio, a key is
        # scheduled 4 ms ahead, so it can reach the audio thread a quantum late: it then starts at once.
        for k in range(8):
            page.evaluate("(k) => { DAWG.ui.sel = DAWG.project.channels.find(c => c.name === 'Lead').id; DAWG.midiMessage([0x90, 60 + k, 100]); }", k)
            page.wait_for_timeout(120)
            page.evaluate("(k) => DAWG.midiMessage([0x80, 60 + k, 0])", k)
            page.wait_for_timeout(60)
        page.wait_for_timeout(500)
        s1b = page.evaluate("() => DAWG.core.stats()")
        check(s1b and s1b["got"] >= s1["got"] + 16 and s1b["bad"] == 0, f"held MIDI keys play and release on the engine ({s1b['late'] - s1['late']} of 8 keys reached the audio thread after their 4 ms)")
        # switching a channel back and forth while playing
        page.evaluate("() => { const c = DAWG.project.channels.find(c => c.name === 'Bass'); c.engine = 'webaudio'; DAWG.core.sync(); }")
        page.wait_for_timeout(500)
        page.evaluate("() => { const c = DAWG.project.channels.find(c => c.name === 'Bass'); c.engine = 'wasm'; DAWG.core.sync(); }")
        page.wait_for_timeout(500)
        check(page.evaluate("() => DAWG.core.status(DAWG.project.channels.find(c => c.name === 'Bass'))") == "wasm", "a channel switches engines while the song plays")
        page.evaluate("() => DAWG.stop()")
        page.wait_for_timeout(400)
        s2 = page.evaluate("() => DAWG.core.stats()")
        check(s2 and s2["pending"] == 0, f"stop leaves nothing queued ({s2 and s2['pending']} pending, {s2 and s2['cancelled']} cancelled)")
        check(not logs, "no console errors" + (": " + "; ".join(logs) if logs else ""))

        print("export A/B: WASM engine against the Web Audio synth (Neon Drive, 44.1 kHz)")
        names = page.evaluate("() => DAWG.project.channels.filter(c => c.type === 'synth').map(c => c.name)")
        worst = -999
        for name in names + ["(whole song)"]:
            r = page.evaluate("""async (name) => {
                const solo = P => { for (const c of P.channels) c.solo = name !== '(whole song)' && c.name === name; };
                const a = await __render(P => { solo(P); for (const c of P.channels) if (c.type === 'synth') c.engine = 'webaudio'; });
                const t0 = performance.now();
                const b = await __render(P => { solo(P); for (const c of P.channels) if (c.type === 'synth') c.engine = 'wasm'; });
                return Object.assign(__cmp(a, b), { secs: a[0].length / 44100, ms: performance.now() - t0 }); }""", name)
            worst = max(worst, r["err"])
            check(r["lag"] == 0 and abs(r["level"]) < 0.1 and r["err"] < -40,
                  f"{name:13s} {r['secs']:.0f} s at {r['rms']:.1f} dBFS: level {r['level']:+.3f} dB, timing offset {r['lag']} samples, difference {r['err']:.1f} dB (peak {r['peakDiff']:.1e})")

        print("what this build changes for the Web Audio synth: oscillators now start on their exact sample")
        r = page.evaluate("""async () => {
            const proto = DAWG.lib.Engine.prototype, fixed = proto.mkOsc;
            const v020 = function (type, f, t, det) { const o = this.ctx.createOscillator();
              if (this.waves[type]) o.setPeriodicWave(this.waves[type]); else o.type = type === 'saw' ? 'sawtooth' : type;
              o.frequency.setValueAtTime(f, t); if (det) o.detune.setValueAtTime(det, t); return o; };
            const synths = P => { for (const c of P.channels) { c.solo = c.type === 'synth'; c.engine = 'webaudio'; } };
            proto.mkOsc = v020; let a; try { a = await __render(synths); } finally { proto.mkOsc = fixed; }
            return __cmp(a, await __render(synths)); }""")
        print(f"  info all synth channels, whole song, 0.2.0 vs now: level {r['level']:+.2f} dB, difference {r['err']:.1f} dB (each note's start phase)")

        print("WebAssembly in the browser against the native build")
        if not RENDER.exists():
            print("  skip native build not found (cargo build --release in engine/core)")
        else:
            for name, secs in (("Lead", 20), ("Pad", 20), ("Arp", 20), ("Bass", 20)):
                d = page.evaluate("""async ([name, secs]) => {
                    const P = DAWG.project, ch = P.channels.find(c => c.name === name), sr = 44100, sd = 60 / P.bpm / 4, lead = 0.02;
                    const notes = [], steps = Math.min(DAWG.lib.songEndStep(P), Math.ceil(secs / sd));
                    for (let g = 0; g < steps; g++) DAWG.lib.forEachNote(P, 'song', null, g, lead + g * sd, sd, null, (c, p, v, t, dur) => { if (c === ch) notes.push(t, p, v, dur); });
                    const oc = new OfflineAudioContext(1, sr * secs, sr);
                    await DAWG.lib.coreLoad(oc);
                    const pv = DAWG.lib.coreParams(ch.params), node = DAWG.lib.coreNode(oc, { notes: Float64Array.from(notes), pv });
                    node.connect(oc.destination);
                    const out = (await oc.startRendering()).getChannelData(0);
                    return { notes, pv: Array.from(pv), out: __b64(out), frames: out.length }; }""", [name, secs])
                notes = d["notes"]
                sc = b"DWGC" + struct.pack("<IfIIII", 1, 44100.0, d["frames"], 128, 1, len(notes) // 4)
                sc += struct.pack("<I19d", 0, *d["pv"])
                for i in range(0, len(notes), 4):
                    sc += struct.pack("<Idiffdi", 0, notes[i], 0, notes[i + 1], notes[i + 2], notes[i + 3], 0)
                with tempfile.TemporaryDirectory() as tmp:
                    s, o = pathlib.Path(tmp, "s.bin"), pathlib.Path(tmp, "o.f32")
                    s.write_bytes(sc)
                    subprocess.run([str(RENDER), str(s), str(o)], check=True, capture_output=True)
                    native = np.fromfile(o, dtype="<f4")
                web = np.frombuffer(base64.b64decode(d["out"]), dtype="<f4")
                same = web.tobytes() == native.tobytes()
                check(same and np.abs(web).max() > 0.01, f"{name:5s}: {len(notes) // 4} notes, {d['frames']} samples, bit-identical: {same}" + ("" if same else f" (first difference at sample {int(np.argmax(web != native))})"))

        print("CPU: the same voices on Web Audio and on the WASM engine (OfflineAudioContext, 48 kHz, 10 s)")
        for voices in (8, 32, 128):
            r = page.evaluate("""async (voices) => {
                const run = async (engine) => {
                  const sr = 48000, secs = 10, oc = new OfflineAudioContext(2, sr * secs, sr), Pf = DAWG.lib.normalize(DAWG.lib.blankProject());
                  Pf.channels = Pf.channels.filter(c => c.type === 'synth'); const ch = Pf.channels[0]; ch.engine = engine;
                  const E2 = new DAWG.lib.Engine(oc, false); E2.sync(Pf);
                  const period = 0.5 + ch.params.release * 1.5 + 0.06, notes = [];
                  for (let v = 0; v < voices; v++) for (let t = 0.001 + period * v / voices; t < secs; t += period) notes.push([t, 40 + (v * 7) % 36]);
                  if (engine === 'wasm') await E2.core.preload(Pf, fn => notes.forEach(([t, p]) => fn(ch, p, 0.8, t, 0.5)));
                  else notes.forEach(([t, p]) => DAWG.lib.triggerNote(E2, ch, p, 0.8, t, 0.5));
                  const t0 = performance.now(); await oc.startRendering(); return performance.now() - t0;
                };
                const w = await run('webaudio'), m = await run('wasm');
                return { webaudio: w, wasm: m }; }""", voices)
            print(f"  info {voices:3d} Neon Lead voices: Web Audio {r['webaudio']:7.0f} ms ({10000 / r['webaudio']:5.1f}x real time), WASM engine {r['wasm']:6.0f} ms ({10000 / r['wasm']:5.1f}x), {r['webaudio'] / r['wasm']:.1f}x less CPU")
        check(not logs, "no console errors" + (": " + "; ".join(logs) if logs else ""))
        b.close()
    print("\n" + ("PASSED" if not FAIL else f"FAILED {len(FAIL)} check(s)"))
    sys.exit(1 if FAIL else 0)

main()
