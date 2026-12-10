#!/usr/bin/env python3
"""Run the engine bench in headless Chromium and check the engines.

1. runs the full benchmark: Web Audio nodes vs the WebAssembly engine at 8, 32 and 128 voices
   (speeds are printed, not checked: shared machines vary)
2. renders the 32-voice pattern with the WebAssembly engine inside an AudioWorklet and checks
   the samples are bit-identical to native C and native Rust renders of the same events
3. loads an engine file through the page's "Load engine.wasm" button and checks it renders
   the same samples as the built-in engine (pass the Rust build with --rust-wasm)

usage: python3 engine/test/run_bench.py [--rust-wasm FILE] [--shots]
needs: engine/c/native_c and engine/rust/target/release/render built first (see engine/README.md)
env:   CHROME=/path/to/chrome to use a specific browser instead of Playwright's Chromium
Exits 1 if any check fails.
"""
import base64, functools, http.server, json, math, os, pathlib, struct, subprocess, sys, threading
from playwright.sync_api import sync_playwright

eng = pathlib.Path(__file__).resolve().parent.parent
bench = eng / "bench"
out = eng / "test" / "out"
out.mkdir(exist_ok=True)
args = sys.argv[1:]
custom = pathlib.Path(args[args.index("--rust-wasm") + 1]).resolve() if "--rust-wasm" in args else bench / "dsp.wasm"
native_c = eng / "c" / "native_c"
native_rs = eng / "rust" / "target" / "release" / "render"
for p in (native_c, native_rs, custom):
    if not p.exists():
        sys.exit(f"missing {p}: build it first (see engine/README.md)")

handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(bench))
handler.log_message = lambda *a: None
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()
url = f"http://127.0.0.1:{srv.server_address[1]}/index.html"

failures, errors = [], []
IGNORED_HOSTS = ("fonts.googleapis.com", "fonts.gstatic.com")  # network-dependent, not the page's fault


def on_console(m):
    if m.type != "error":
        return
    where = m.location.get("url") or ""
    if where.endswith("/favicon.ico") or any(h in where for h in IGNORED_HOSTS):
        return
    errors.append(f"{m.text} [{where}]")


launch = {"headless": True}
if os.environ.get("CHROME"):
    launch["executable_path"] = os.environ["CHROME"]

with sync_playwright() as p:
    b = p.chromium.launch(**launch)
    pg = b.new_page(viewport={"width": 1280, "height": 900})
    pg.on("console", on_console)
    pg.on("pageerror", lambda e: errors.append(f"uncaught: {e}"))
    pg.goto(url)
    pg.wait_for_function("window.BENCH")

    # 1. the benchmark, exactly as the Run button does it
    res = pg.evaluate("async () => JSON.parse(JSON.stringify(await BENCH.runAll()))")
    print("worklet loaded from:", pg.evaluate("BENCH.workletPath"))
    print(f"{'voices':>6} {'Web Audio':>10} {'WASM':>8} {'ratio':>6}  {'RMS nodes':>9} {'RMS wasm':>8}")
    for v in (8, 32, 128):
        r = res.get(str(v), {})
        a, w = r.get("nodes"), r.get("wasm")
        if not a or not w or a.get("failed") or w.get("failed"):
            failures.append(f"{v} voices: a render failed ({a and a.get('failed')}, {w and w.get('failed')})")
            continue
        print(f"{v:>6} {a['x']:>9.1f}x {w['x']:>7.1f}x {w['x'] / a['x']:>5.1f}x  {a['rms']:>8.1f}dB {w['rms']:>7.1f}dB")
        if not (math.isfinite(a["rms"]) and math.isfinite(w["rms"])) or abs(a["rms"] - w["rms"]) > 3:
            failures.append(f"{v} voices: the engines' loudness differs too much ({a['rms']:.1f} vs {w['rms']:.1f} dB)")
    (out / "bench.json").write_text(json.dumps(res, indent=1))

    # 2. bit-exactness: WebAssembly in an AudioWorklet vs native C and native Rust
    dump = pg.evaluate("""async () => {
      const E = BENCH.genEvents(32, BENCH.SECS);
      const r = await BENCH.renderWasm(E, BENCH.SECS, BENCH.builtin());
      const enc = buf => { const u = new Uint8Array(buf); let s = '';
        for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
        return btoa(s); };
      const L = r.buf.getChannelData(0), R = r.buf.getChannelData(1);
      return { count: E.count, frames: L.length, events: enc(E.buf), left: enc(L.slice().buffer), right: enc(R.slice().buffer) };
    }""")
    ev = out / "ev32.bin"
    ev.write_bytes(struct.pack("<IIf", dump["count"], dump["frames"], 48000.0) + base64.b64decode(dump["events"]))
    left, right = base64.b64decode(dump["left"]), base64.b64decode(dump["right"])
    subprocess.run([str(native_c), str(ev), str(out / "c32.f32")], check=True, capture_output=True)
    subprocess.run([str(native_rs), str(ev), str(out / "r32.f32")], check=True, capture_output=True)
    c32, r32 = (out / "c32.f32").read_bytes(), (out / "r32.f32").read_bytes()
    checks = {"left == right": left == right, "wasm == native C": left == c32, "wasm == native Rust": left == r32}
    print(f"bit-exact over {len(left) // 4} samples:", ", ".join(f"{k} {'yes' if ok else 'NO'}" for k, ok in checks.items()))
    failures += [f"bit-exactness: {k} is false" for k, ok in checks.items() if not ok]

    # 3. an engine loaded from a file (the Rust build in CI) renders the same samples
    pg.set_input_files("#wasmFile", str(custom))
    pg.wait_for_function(f"document.getElementById('engineName').textContent.includes({json.dumps(custom.name)})")
    cmp = pg.evaluate("async () => (await BENCH.runAll()).compare || null")
    print(f"engine from file ({custom.name}):", cmp)
    if not cmp or "identical samples" not in cmp:
        failures.append(f"engine from file {custom.name}: {cmp}")

    if "--shots" in args:
        pg.screenshot(path=str(out / "desktop.png"), full_page=True)
        ph = b.new_page(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        ph.on("pageerror", lambda e: errors.append(f"uncaught (phone): {e}"))
        ph.goto(url)
        ph.wait_for_function("window.BENCH")
        ph.evaluate("async () => { await BENCH.runAll(); }")
        if ph.evaluate("document.documentElement.scrollWidth") > 390:
            failures.append("phone layout scrolls sideways")
        ph.screenshot(path=str(out / "phone.png"), full_page=True)
    b.close()

srv.shutdown()
failures += [f"console: {e}" for e in errors]
if failures:
    print("\nFAILED:\n  " + "\n  ".join(failures))
    sys.exit(1)
print("\nall engine checks passed")
