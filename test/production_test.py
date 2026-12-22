"""Production workflow in touch and desktop Chromium. Set CHROME if needed."""
import io, os, pathlib, wave, zipfile
from playwright.sync_api import sync_playwright

url = (pathlib.Path(__file__).resolve().parents[1] / 'index.html').as_uri()

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('CHROME'))
    for width in (360, 1280):
        page = browser.new_page(viewport={'width': width, 'height': 740}, has_touch=width == 360)
        page.set_default_timeout(10000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: errors.append(m.text) if 'voice failed' in m.text else None)
        page.goto(url)

        def press(el):
            el.tap() if width == 360 else el.click()

        def choose(text):
            press(page.locator('#sheetBody button').filter(has_text=text).first)

        def menu(text):
            press(page.locator('#btnMenu'))
            choose(text)

        def fits():
            assert page.locator('#sheetBody').evaluate('e => e.scrollWidth <= e.clientWidth')

        menu('New empty song')
        press(page.get_by_role('button', name='Add channel'))
        choose('Sampler')
        press(page.locator('.ch-name').last)
        choose('Waveform & slices')
        fits()
        page.get_by_label('Out', exact=True).press('Home')
        choose('Full range')
        page.get_by_label('Out', exact=True).press('ArrowLeft')
        choose('Listen')
        choose('Add slices to rack')
        parts = page.evaluate('DAWG.project.channels.slice(-4)')
        assert parts[0]['name'].endswith('01') and parts[-1]['params']['end'] == .999
        assert parts[1]['params']['start'] == parts[0]['params']['end']
        menu('Spectrum & automation')
        page.get_by_label('Analysis source').select_option('1')
        fits()
        page.get_by_label('Mid Hz').press('ArrowRight')
        choose('Pulse')
        scope = page.get_by_label('Draw one bar of volume automation')
        press(scope)
        assert page.evaluate('DAWG.project.mixer[1].lane[8]') != .15
        choose('Play')
        page.wait_for_function("document.querySelector('.tools button').textContent === 'Stop'")
        choose('Stop')
        press(page.locator('#sheetClose'))
        page.evaluate("window.dispatchEvent(new Event('pagehide'))")
        page.reload()
        assert page.evaluate('DAWG.project.mixer[1].freq === 1101 && DAWG.project.mixer[1].lane.length === 16')
        print(width, 'trim, slices, playback, EQ, lane and reload passed')
        if width == 360:
            page.evaluate("""() => {
              const p = DAWG.project;
              p.bpm = 220;
              for (const ch of [p.channels[0],p.channels.at(-1)]) {
                p.patterns[0].notes[ch.id] = [{s:0,l:1,p:60,v:0.8}];
              }
            }""")
            menu('Export stems')
            fits()
            choose('None')
            checks = page.locator('.stemlist input')
            press(checks.first)
            press(checks.last)
            with page.expect_download(timeout=60000) as dl:
                choose('Render ZIP')
            with zipfile.ZipFile(dl.value.path()) as z:
                assert z.testzip() is None and len(z.namelist()) == 2
                frames = []
                for name in z.namelist():
                    with wave.open(io.BytesIO(z.read(name))) as wav:
                        assert wav.getframerate() == 44100 and wav.getnchannels() == 2
                        frames.append(wav.getnframes())
                        assert any(wav.readframes(frames[-1]))
                assert frames[0] == frames[1]
            print('Stereo stem ZIP, CRC, audio and alignment passed')
        assert not errors, errors
        page.context.close()
    browser.close()
