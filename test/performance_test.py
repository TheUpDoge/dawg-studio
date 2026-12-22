"""Exercise live input, MIDI learning and song automation with Playwright."""
import os, pathlib
from playwright.sync_api import sync_playwright

url = (pathlib.Path(__file__).resolve().parents[1] / 'index.html').as_uri()
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('CHROME'))
    for width in (360, 1280):
        page = browser.new_page(viewport={'width':width,'height':740}, has_touch=width == 360)
        page.set_default_timeout(6000)
        errors = []
        page.on('pageerror', lambda err: errors.append(str(err)))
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
        menu('Performance pads')
        fits()
        choose('MIDI learn')
        press(page.locator('.drumpad').nth(2))
        page.evaluate('DAWG.midiMessage([144,42,115])')
        assert page.evaluate('DAWG.project.padMap[42] === DAWG.project.channels[2].id')
        choose('Record')
        page.wait_for_timeout(400)
        press(page.locator('.drumpad').first)
        page.keyboard.press('2')
        page.evaluate('() => {DAWG.midiMessage([144,42,115]); DAWG.midiMessage([128,42,0])}')
        choose('Panic')
        hits = page.evaluate('DAWG.project.channels.slice(0,3).map(c => DAWG.project.patterns[0].notes[c.id])')
        assert [len(x) for x in hits] == [1,1,1], hits
        assert abs(hits[2][0]['v'] - 115/127) < 0.001
        assert hits[2][0]['p'] == 60
        page.get_by_label('Pad layout').select_option('Minor')
        page.get_by_label('Pad instrument').select_option(index=4)
        fits()
        choose('Record')
        page.wait_for_timeout(350)
        page.keyboard.press('3')
        press(page.locator('.drumpad').nth(7))
        choose('Panic')
        assert page.evaluate('''() => {
          const p = DAWG.project, ch = p.channels[4];
          return p.patterns[0].notes[ch.id].map(x=>x.p - ch.root).join(',') === '3,12';
        }''')
        press(page.locator('#sheetClose'))
        page.evaluate("""() => {
          const p = DAWG.project;
          p.song.clips.push({id:'clip', pat:p.patterns[0].id, track:0, start:0, len:3});
          p.bpm = 180;
          p.channels[0].solo = true;
          p.patterns[0].notes[p.channels[0].id] = [{s:4,l:1,p:60,v:1}];
        }""")
        menu('Spectrum & automation')
        page.get_by_label('Analysis source').select_option('1')
        lane = page.get_by_label('Volume lane', exact=True)
        press(page.get_by_label('Song volume overview', exact=False))
        assert lane.input_value() == '1'
        lane.select_option('0')
        fits()
        choose('Fade out')
        assert page.evaluate('DAWG.project.mixer[1].bars[0][0] === 1 && DAWG.project.mixer[1].bars[2][15] === 0')
        choose('Copy')
        lane.select_option('2')
        choose('Paste')
        assert page.evaluate('DAWG.project.mixer[1].bars[2][0] === 1')
        choose('Clear lane')
        assert page.evaluate('!DAWG.project.mixer[1].bars[2]')
        page.evaluate("window.dispatchEvent(new Event('pagehide'))")
        page.reload()
        assert page.evaluate('DAWG.project.padMap[42] === DAWG.project.channels[2].id && DAWG.project.mixer[1].bars[1].length === 16')
        if width == 360:
            peaks = page.evaluate("""async () => {
              const p = DAWG.project;
              p.mixer[1].bars = {1:Array(16).fill(0)};
              const b = await DAWG.renderOffline('song'), a = b.getChannelData(0);
              return [0,1,2].map(j => {
                const t = Math.round((.02+(j*16+4)*15/p.bpm)*b.sampleRate);
                return a.slice(t,t+9000).reduce((v,x)=>Math.max(v,Math.abs(x)),0);
              });
            }""")
            print('Stem peak by bar', peaks)
            assert peaks[0] > .1 and peaks[1] < .001 and peaks[2] > .1
        assert not errors, errors
        print(width, 'pad inputs, MIDI routing, recording, fades, copy/paste and reload passed')
        page.context.close()
    browser.close()
