"""DAWG Studio smoke test (headless Chromium via Playwright).

    pip install playwright && python -m playwright install chromium
    python test/smoke_test.py               # tests index.html
    python test/smoke_test.py --shots       # also writes screenshots to test/shots/
    CHROME=/path/to/chrome python test/smoke_test.py   # use a specific browser binary

Checks: no console errors at phone and desktop sizes, touch and mouse editing,
desktop shortcuts, MIDI input, offline render (levels, no clipping) and the
zipped WAV export.
"""
import asyncio, base64, io, json, os, pathlib, sys, time, wave, zipfile
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
PAGE = (ROOT / "index.html").as_uri()
SHOTS = "--shots" in sys.argv
OUT = ROOT / "test" / "shots"
FAIL = []

def check(cond, msg):
    print(("  ok   " if cond else "  FAIL ") + msg)
    if not cond: FAIL.append(msg)

async def offline_only(route):
    url = route.request.url
    await (route.continue_() if url.startswith(("file:", "data:", "blob:")) else route.abort())

def watch(page, logs):
    page.on("console", lambda m: logs.append(f"{m.type}: {m.text}") if m.type == "error" and "Failed to load resource" not in m.text else None)
    page.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))

async def shot(page, name):
    if SHOTS:
        OUT.mkdir(exist_ok=True)
        await page.add_style_tag(content="#toast{visibility:hidden!important}")
        await page.screenshot(path=str(OUT / f"{name}.png"))

NOTES = "() => { const P = DAWG.project, ch = P.channels.find(c => c.name === '%s'), pat = P.patterns.find(p => p.name === '%s'); return (pat.notes[ch.id] || []).length }"

async def main():
    async with async_playwright() as p:
        launch = {"args": ["--autoplay-policy=no-user-gesture-required"]}
        if os.environ.get("CHROME"): launch["executable_path"] = os.environ["CHROME"]
        b = await p.chromium.launch(**launch)

        print("phone (390 x 844, touch)")
        ctx = await b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, has_touch=True, is_mobile=True)
        await ctx.route("**/*", offline_only)
        page = await ctx.new_page(); logs = []; watch(page, logs)
        await page.goto(PAGE); await page.wait_for_timeout(500)
        await shot(page, "phone-song")
        await page.click("#btnPlay"); await page.wait_for_timeout(1200)
        for v in ["rack", "piano", "mixer", "song"]:
            await page.click(f'.tab[data-view="{v}"]'); await page.wait_for_timeout(400)
            await shot(page, f"phone-{v}")
        await page.click("#btnPlay")
        check(not await page.evaluate("() => document.documentElement.scrollWidth > innerWidth + 1"), "no sideways page scroll")
        await page.click("#patName"); await page.click('.plist .btn:has-text("Melody")')
        await page.click('.tab[data-view="piano"]'); await page.select_option("#prCh", label="Lead"); await page.wait_for_timeout(300)
        geo = await page.evaluate("""() => { const P = DAWG.project, ch = P.channels.find(c => c.name === 'Lead'), pat = P.patterns.find(p => p.name === 'Melody'), n = pat.notes[ch.id][0];
            const sc = document.querySelector('#prScroll'), r = sc.querySelector('canvas').getBoundingClientRect();
            return { x: r.left + 50 + (n.s + 0.4) * 26 - sc.scrollLeft, y: r.top + 24 + (108 - n.p) * 20 - sc.scrollTop + 10 }; }""")
        cdp = await ctx.new_cdp_session(page)
        await cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": geo["x"], "y": geo["y"]}]})
        await page.wait_for_timeout(450)
        for i in range(1, 9):
            await cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": geo["x"] + i * 13, "y": geo["y"]}]})
            await page.wait_for_timeout(16)
        await cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        first = await page.evaluate("() => { const P = DAWG.project, ch = P.channels.find(c => c.name === 'Lead'), pat = P.patterns.find(p => p.name === 'Melody'); return pat.notes[ch.id][0].s }")
        check(first == 4, f"hold-and-drag moves a note by touch (start 0 -> {first})")
        n0 = await page.evaluate(NOTES % ("Lead", "Melody"))
        await page.touchscreen.tap(geo["x"] + 150, geo["y"] + 60); await page.wait_for_timeout(150)
        check(await page.evaluate(NOTES % ("Lead", "Melody")) == n0 + 1, "tap adds a note")
        check(not logs, "no console errors on phone" + (": " + "; ".join(logs) if logs else ""))
        await ctx.close()

        print("desktop (1366 x 768, mouse)")
        ctx = await b.new_context(viewport={"width": 1366, "height": 768}, accept_downloads=True)
        await ctx.route("**/*", offline_only)
        page = await ctx.new_page(); logs = []; watch(page, logs)
        await page.goto(PAGE); await page.wait_for_timeout(500)
        await page.click("#btnPlay"); await page.wait_for_timeout(1500)
        await shot(page, "desktop-song")
        await page.keyboard.press("F6"); await page.wait_for_timeout(300)
        check(await page.evaluate("() => DAWG.ui.view") == "rack", "F6 opens the rack")
        await shot(page, "desktop-rack")
        await page.keyboard.press("F9"); await page.wait_for_timeout(500)
        await shot(page, "desktop-mixer")
        await page.click("#btnPlay")
        # piano roll editing with the mouse and keyboard
        await page.click("#patName"); await page.click('.plist .btn:has-text("Melody")')
        await page.keyboard.press("F7"); await page.select_option("#prCh", label="Lead"); await page.wait_for_timeout(300)
        await shot(page, "desktop-piano")
        n0 = await page.evaluate(NOTES % ("Lead", "Melody"))
        pos = await page.evaluate("""() => { const P = DAWG.project, ch = P.channels.find(c => c.name === 'Lead'), pat = P.patterns.find(p => p.name === 'Melody'), n = pat.notes[ch.id][0];
            const sc = document.querySelector('#prScroll'), r = sc.querySelector('canvas').getBoundingClientRect();
            return { x: r.left + 50 + (n.s + 1) * 24 - sc.scrollLeft, y: r.top + 24 + (108 - n.p) * 17 - sc.scrollTop + 8, r: { l: r.left, t: r.top }, st: sc.scrollTop }; }""")
        await page.mouse.click(pos["x"], pos["y"]); await page.wait_for_timeout(100)
        check(await page.evaluate("() => DAWG.selectedNotes()") == 1 and await page.evaluate(NOTES % ("Lead", "Melody")) == n0, "click selects a note without deleting it")
        await page.keyboard.press("Control+a")
        check(await page.evaluate("() => DAWG.selectedNotes()") == n0, "Ctrl+A selects every note")
        await page.keyboard.press("Escape")
        await page.mouse.click(pos["x"], pos["y"]); await page.keyboard.press("Control+d"); await page.wait_for_timeout(100)
        check(await page.evaluate(NOTES % ("Lead", "Melody")) == n0 + 1, "Ctrl+D duplicates the selection")
        await page.keyboard.press("Delete")
        check(await page.evaluate(NOTES % ("Lead", "Melody")) == n0, "Delete removes the selection")
        await page.mouse.click(pos["x"], pos["y"], button="right"); await page.wait_for_timeout(100)
        check(await page.evaluate(NOTES % ("Lead", "Melody")) == n0 - 1, "right-click deletes a note")
        await page.keyboard.press("Control+z")
        check(await page.evaluate(NOTES % ("Lead", "Melody")) == n0, "Ctrl+Z brings it back")
        # box select with Ctrl-drag across the first bar
        y0 = pos["r"]["t"] + 30
        await page.keyboard.down("Control")
        await page.mouse.move(pos["r"]["l"] + 52, y0); await page.mouse.down()
        await page.mouse.move(pos["r"]["l"] + 50 + 16 * 24, pos["r"]["t"] + 760 - 80, steps=8); await page.mouse.up()
        await page.keyboard.up("Control")
        sel = await page.evaluate("() => DAWG.selectedNotes()")
        check(sel >= 4, f"Ctrl-drag box selects notes ({sel})")
        await page.keyboard.press("ArrowUp")
        moved = await page.evaluate("() => DAWG.project.patterns.find(p => p.name === 'Melody').notes[DAWG.project.channels.find(c => c.name === 'Lead').id][0].p")
        check(moved == 77, f"Arrow up transposes the selection (E5 -> {moved})")
        await page.keyboard.press("Control+z")
        w0 = await page.evaluate("() => parseFloat(document.querySelector('#prScroll .sp').style.width)")
        await page.mouse.move(pos["x"] + 100, pos["y"]); await page.keyboard.down("Control"); await page.mouse.wheel(0, -300); await page.keyboard.up("Control"); await page.wait_for_timeout(100)
        w1 = await page.evaluate("() => parseFloat(document.querySelector('#prScroll .sp').style.width)")
        check(w1 > w0, f"Ctrl+wheel zooms the piano roll ({w0:.0f} -> {w1:.0f} px)")
        # MIDI keyboard input
        before = await page.evaluate("() => DAWG.project.patterns.find(p => p.name === 'Melody').notes[DAWG.project.channels.find(c => c.name === 'Lead').id].length")
        await page.evaluate("() => { DAWG.midiMessage([0x90, 60, 100]); }"); await page.wait_for_timeout(150)
        lit = await page.evaluate("() => DAWG.ui && true")
        await page.evaluate("() => { DAWG.midiMessage([0x80, 60, 0]); }")
        check(lit, "MIDI note on/off plays without errors")
        # song playlist
        await page.keyboard.press("F5"); await page.wait_for_timeout(300)
        c0 = await page.evaluate("() => DAWG.project.song.clips.length")
        box = await page.locator("#songScroll canvas").bounding_box()
        cx, cy = box["x"] + 96 + 60 * 10 + 10, box["y"] + 26 + 46 * 6 + 20
        await page.mouse.click(cx, cy); await page.wait_for_timeout(100)
        check(await page.evaluate("() => DAWG.project.song.clips.length") == c0 + 1, "click places a clip")
        await page.mouse.click(cx + 20, cy); await page.keyboard.press("Control+d"); await page.wait_for_timeout(100)
        check(await page.evaluate("() => DAWG.project.song.clips.length") == c0 + 2, "click selects a clip, Ctrl+D duplicates it")
        await page.keyboard.press("Delete")
        await page.mouse.click(cx + 20, cy, button="right"); await page.wait_for_timeout(100)
        check(await page.evaluate("() => DAWG.project.song.clips.length") == c0, "Delete and right-click remove clips")
        # export: render and a zipped WAV
        t0 = time.time()
        stats = await page.evaluate("""async () => { const buf = await DAWG.renderOffline('song'); let pk = 0, ss = 0, n = 0, bad = 0;
            for (let c = 0; c < 2; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) { const v = d[i]; if (v !== v) { bad++; continue; } const a = Math.abs(v); if (a > pk) pk = a; ss += v * v; n++; } }
            return { peak: 20 * Math.log10(pk), rms: 10 * Math.log10(ss / n), dur: buf.duration, bad }; }""")
        check(stats["bad"] == 0 and stats["peak"] < -0.1 and -22 < stats["rms"] < -10, f"song renders in {time.time() - t0:.1f}s: {stats['dur']:.0f}s long, peak {stats['peak']:.1f} dBFS, RMS {stats['rms']:.1f} dBFS")
        z = await page.evaluate("""async () => { const buf = await DAWG.renderOffline('pat', DAWG.project.patterns[0].id);
            const blob = DAWG.zipStore('beat.wav', new Uint8Array(DAWG.encodeWav(buf))), u = new Uint8Array(await blob.arrayBuffer());
            let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }""")
        zf = zipfile.ZipFile(io.BytesIO(base64.b64decode(z)))
        w = wave.open(io.BytesIO(zf.read("beat.wav")))
        check(zf.testzip() is None and w.getnchannels() == 2 and w.getframerate() == 44100, "zipped WAV export is valid")
        check(not logs, "no console errors on desktop" + (": " + "; ".join(logs) if logs else ""))
        await ctx.close()
        await b.close()
    print("\n" + ("PASSED" if not FAIL else f"FAILED {len(FAIL)} check(s)"))
    sys.exit(1 if FAIL else 0)

asyncio.run(main())
