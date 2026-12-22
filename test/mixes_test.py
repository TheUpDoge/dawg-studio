"""Run with Playwright, optionally setting CHROME to a local Chromium."""
import base64, io, json, os, pathlib, wave
from playwright.sync_api import sync_playwright, expect

url = (pathlib.Path(__file__).resolve().parents[1] / 'index.html').as_uri()

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('CHROME'))
    for width in (360, 1280):
        page = browser.new_page(viewport={'width': width, 'height': 740}, has_touch=width == 360)
        page.set_default_timeout(4000)
        errors = []
        page.on('pageerror', lambda err: errors.append(str(err)))
        page.goto(url)

        def press(button):
            button.tap() if width == 360 else button.click()

        def choose(label):
            press(page.locator('#sheetBody button').filter(has_text=label).first)

        def menu(label):
            press(page.locator('#btnMenu'))
            choose(label)

        # Use a real WAV to check that the saved mix is self-contained.
        buf = io.BytesIO()
        with wave.open(buf, 'wb') as wav:
            wav.setparams((1, 2, 8000, 0, 'NONE', ''))
            wav.writeframes(bytes([0, 1, 0, 255]) * 400)
        audio = base64.b64encode(buf.getvalue()).decode()
        project = page.evaluate('DAWG.project')
        original = project['name']
        project['channels'][0].update(type='sampler', sample='test')
        menu('Paste project')
        page.locator('#pasteBox').fill(json.dumps({'project': project, 'samples': {
            'test': {'name': 'tone.wav', 'b64': audio}}}))
        choose('Open it')
        page.wait_for_function("DAWG.project.channels[0].sample === 'test'")
        menu('Mix versions')
        title = 'A' * 60
        page.get_by_label('Version name').fill(title)
        choose('Save new version')
        expect(page.locator('.mix-entry')).to_have_count(1)
        assert page.locator('#sheetBody').evaluate('e => e.scrollWidth <= e.clientWidth')
        page.reload()
        menu('New empty song')
        blank = page.evaluate('DAWG.project.name')
        assert blank != original
        menu('Mix versions')
        choose(title)
        with page.expect_download() as download:
            choose('Download version')
        data = json.loads(download.value.path().read_text())
        assert data['project']['name'] == original
        assert data['samples']['test']['b64'] == audio
        choose('Restore version')
        page.wait_for_function('name => DAWG.project.name === name', arg=original)
        page.wait_for_function("JSON.parse(localStorage.getItem('dawg.studio.samples.v1'))?.test")
        press(page.locator('#btnUndo'))
        page.wait_for_function("!JSON.parse(localStorage.getItem('dawg.studio.samples.v1'))?.test")
        assert page.evaluate('DAWG.project.name') == blank
        menu('Paste project')
        page.locator('#pasteBox').fill('{}')
        choose('Open it')
        expect(page.locator('#toast')).to_contain_text('not a DAWG')
        assert page.evaluate('DAWG.project.name') == blank
        page.reload()
        page.evaluate("""() => { Storage.prototype.setItem = () => {throw new DOMException('Full','QuotaExceededError')} }""")
        page.evaluate("window.dispatchEvent(new Event('pagehide'))")
        expect(page.locator('#btnMenu')).to_have_class('btn icon save-warning')
        press(page.locator('#btnMenu'))
        expect(page.locator('#saveHint')).to_contain_text('autosave failed')
        assert not errors, errors
        print(width, 'mix versions, download, undo, invalid import and quota warning passed')
        page.context.close()
    browser.close()
