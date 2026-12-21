#!/usr/bin/env python3
"""Build the engine bench page.

usage: python3 engine/tools/build_bench.py [--no-compile] [--check]

Compiles engine/c/dsp.c to engine/bench/dsp.wasm with clang (wasm32 target and wasm-ld
needed), then writes engine/bench/index.html (self-contained, the wasm embedded) and
engine/bench/engine-worklet.js (the same worklet code as a file, for hosts that block
blob: worklets).

  --no-compile  embed the dsp.wasm that is already there
  --check       write nothing and compile nothing; exit 1 if index.html or
                engine-worklet.js differ from what dsp.wasm and template.html give
"""
import base64, pathlib, re, subprocess, sys

eng = pathlib.Path(__file__).resolve().parent.parent
bench = eng / "bench"
check = "--check" in sys.argv

if not check and "--no-compile" not in sys.argv:
    subprocess.run(["clang", "--target=wasm32", "-O3", "-nostdlib", "-ffp-contract=off", "-mbulk-memory", "-Wall",
                    "-Wl,--no-entry", "-Wl,--strip-debug", "-o", str(bench / "dsp.wasm"), str(eng / "c" / "dsp.c")],
                   check=True)

wasm = (bench / "dsp.wasm").read_bytes()
html = (bench / "template.html").read_text()
m = re.search(r'<script type="text/worklet" id="wk">\n(.*?)</script>', html, re.S)
if not m:
    sys.exit("worklet script not found in template.html")
outputs = {
    "engine-worklet.js": m.group(1),
    "index.html": html.replace("__WASM_B64__", base64.b64encode(wasm).decode()),
}

if check:
    stale = [name for name, text in outputs.items()
             if not (bench / name).exists() or (bench / name).read_text() != text]
    if stale:
        sys.exit(f"stale: {', '.join(stale)}. Run: python3 engine/tools/build_bench.py --no-compile")
    print("ok: the bench page is up to date")
else:
    for name, text in outputs.items():
        (bench / name).write_text(text)
    print(f"dsp.wasm {len(wasm)} bytes, index.html {len(outputs['index.html'])} bytes")
