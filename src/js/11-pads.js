// Pad routing is active only while the performance panel is open.
let pads = null;
const padKeys = '1234qwerasdfzxcv';
function openPads() {
  let bank = 0, learn = false, target = null;
  const grid = h('div', { class: 'padgrid' }), hint = toolNote('');
  const banks = Math.max(1, Math.ceil(P.channels.length / 16));
  const page = h('span'), run = toolButton('Play', togglePlay);
  const rec = toolButton('Record', () => {
    UI.rec = !(UI.rec && UI.mode === 'pat' && Seq.playing);
    if (UI.rec) { setMode('pat'); if (!Seq.playing) play(); } renderTransport(); status();
  });
  const map = toolButton('MIDI learn', () => { learn = !learn; target = null; draw(); });
  const scales = { Minor: [0,2,3,5,7,8,10], Major: [0,2,4,5,7,9,11], Pentatonic: [0,3,5,7,10], Chromatic: Array.from({length:12}, (_, j) => j) };
  const mode = h('select', { 'aria-label': 'Pad layout' },
    ['Rack', ...Object.keys(scales)].map(text => h('option', { text })));
  const instrument = h('select', { 'aria-label': 'Pad instrument', value: UI.sel },
    P.channels.map(ch => h('option', { value: ch.id, text: ch.name })));
  const octave = h('select', { 'aria-label': 'Octave shift', value: '0' },
    [-2,-1,0,1,2].map(v => h('option', { value: v, text: (v > 0 ? '+' : '') + v + ' oct' })));
  const choices = h('div', { class: 'row' }, instrument, octave);
  const scale = () => scales[mode.value];
  const channel = j => scale() ? chById(instrument.value) : P.channels[bank * 16 + j];
  function pitch(j) {
    const root = channel(j)?.root || 60, s = scale();
    return s ? root + 12 * (+octave.value + Math.floor(j / s.length)) + s[j % s.length] : root;
  }
  mode.onchange = instrument.onchange = octave.onchange = () => {
    document.activeElement.blur(); allLiveOff(); learn = false; target = null; draw();
  };
  const mapped = ch => Object.keys(P.padMap || {}).find(n => P.padMap[n] === ch.id);
  function status() {
    run.textContent = Seq.playing ? 'Stop' : 'Play';
    rec.textContent = UI.rec ? 'Armed' : 'Record';
    rec.classList.toggle('primary', UI.rec);
    page.textContent = 'Bank ' + (bank + 1) + '/' + banks;
  }
  function hit(key, ch, v, j = P.channels.indexOf(ch) - bank * 16) {
    if (!ch || (scale() && (pitch(j) > 127 || pitch(j) < 0))) return;
    if (learn) { target = ch; draw(); return; }
    noteOn(key, ch, scale() ? pitch(j) : ch.root, v);
    const b = grid.children[j];
    if (b) {
      clearTimeout(b.flash); b.classList.add('lit');
      b.flash = setTimeout(() => b.classList.remove('lit'), 140);
    }
  }
  function draw() {
    choices.style.display = scale() ? 'flex' : 'none';
    nav.style.display = scale() ? 'none' : 'flex';
    clear.style.display = scale() ? 'none' : '';
    map.classList.toggle('primary', learn);
    hint.textContent = target ? 'Play a MIDI note for ' + target.name : learn ? 'Select a pad, then play a MIDI note.' :
      'Record starts Pattern mode. Hit higher on a pad for a louder note.';
    if (scale()) hint.textContent = 'Play ' + mode.value.toLowerCase() + ' from the channel root. Higher taps play louder.';
    grid.replaceChildren();
    for (let j = 0; j < 16; j++) {
      const ch = channel(j), n = !scale() && ch && mapped(ch);
      const valid = ch && pitch(j) >= 0 && pitch(j) <= 127;
      const b = h('button', { class: 'drumpad', disabled: !valid,
        style: ch && '--pad:' + ch.color }, h('small', { text: padKeys[j].toUpperCase() + (n ? ' · M' + n : '') }),
        h('span', { text: valid ? (scale() ? noteName(pitch(j)) : ch.name) : '—' }));
      if (ch && target === ch) b.classList.add('lit');
      b.onpointerdown = e => {
        if (e.button !== 0) return;
        e.preventDefault(); b.setPointerCapture(e.pointerId);
        const r = b.getBoundingClientRect();
        hit('pad' + e.pointerId, ch, clamp(1.15 - (e.clientY - r.top) / r.height, 0.2, 1), j);
      };
      b.onlostpointercapture = b.onpointerup = b.onpointercancel = e => noteOff('pad' + e.pointerId);
      b.onclick = e => { if (!e.detail) { hit('padClick', ch, 0.9, j); noteOff('padClick'); } };
      grid.append(b);
    }
    status();
  }
  function switchBank(d) { allLiveOff(); target = null; bank = (bank + d + banks) % banks; draw(); }
  const nav = h('div', { class: 'row' }, toolButton('‹', () => switchBank(-1)), page, toolButton('›', () => switchBank(1)), map);
  const clock = setInterval(status, 120);
  const clear = toolButton('Clear mapping', () => {
    if (!target) { hint.textContent = 'Choose MIDI learn and select the pad to clear.'; return; }
    pushUndo(); delete (P.padMap || {})[mapped(target)];
    markDirty(); target = null; learn = false; draw();
  });
  openSheet('Performance pads', h('div', { class: 'col tools' },
    h('div', { class: 'row' }, mode, run, rec, toolButton('Panic', () => { allLiveOff(); stop(); UI.rec = false; renderTransport(); status(); if (E) E.allOff(); })),
    choices, grid, nav,
    hint, h('div', { class: 'row' }, toolButton('Connect MIDI', () => midiConnect(true)),
      clear)), () => { pads = null; clearInterval(clock); allLiveOff(); });
  pads = {
    key: k => hit('padKey' + k, channel(padKeys.indexOf(k)), 0.9, padKeys.indexOf(k)),
    midi(key, n, v) {
      if (scale()) {
        const ch = channel(0);
        if (ch) noteOn(key, ch, n, v);
        return true;
      }
      if (target) {
        pushUndo();
        P.padMap ||= {};
        delete P.padMap[mapped(target)];
        P.padMap[n] = target.id;
        learn = false; target = null; markDirty(); draw();
        return true;
      }
      const ch = chById(P.padMap?.[n]);
      if (ch && !learn) hit(key, ch, v);
      return learn || !!ch;
    }
  };
  draw();
}
