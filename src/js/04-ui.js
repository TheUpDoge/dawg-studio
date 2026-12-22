/* =====================================================================
   UI: controls, sheets, rack, channel editor, patterns, mixer
   ===================================================================== */
const UI = { view: 'song', pat: null, sel: null, mode: 'song', metro: false, rec: false, oct: 0, rackCells: [], rackCol: -1, meters: [], narrow: false, rackCols: 16, rackSW: 26, lastPT: 'mouse', sampleTarget: null, swingKnob: null, timeTxt: '', lastSound: 0, scopeIdle: false, hinted: {}, booted: false };

/* ---------- value tooltip ---------- */
function showTip(el, text) {
  const t = $('#tip'), r = el.getBoundingClientRect();
  t.textContent = text; t.style.display = 'block';
  t.style.left = clamp(r.left + r.width / 2, 40, innerWidth - 40) + 'px';
  t.style.top = Math.max(30, r.top - 6) + 'px';
}
function hideTip() { $('#tip').style.display = 'none'; }

/* ---------- knob: drag up/down, double-tap to reset, wheel on desktop ---------- */
function knob(o) {
  const el = h('div', { class: 'knob' + (o.small ? ' sm' : ''), title: o.title || o.label || '', role: 'slider', tabindex: '0', 'aria-label': o.title || o.label || 'Knob' });
  const dial = h('div', { class: 'kd' }), ptr = h('div', { class: 'kp' });
  dial.append(ptr); el.append(dial);
  if (o.label) el.append(h('div', { class: 'kl', text: o.label }));
  if (o.color) dial.style.setProperty('--kc', o.color);
  const lo = o.min, hi = o.max, log = !!o.log && lo > 0;
  const toN = v => (log ? Math.log(v / lo) / Math.log(hi / lo) : (v - lo) / (hi - lo));
  const fromN = n => { let v = log ? lo * Math.pow(hi / lo, n) : lo + n * (hi - lo); if (o.step) v = Math.round(v / o.step) * o.step; return clamp(v, lo, hi); };
  const fmt = v => fmtVal(o, v);
  let val = o.value;
  function paint() {
    const n = clamp(toN(val), 0, 1), a = n * 270, b0 = o.bi ? 135 : 0, s = Math.min(a, b0), e = Math.max(a, b0);
    dial.style.background = `conic-gradient(from 225deg, #2b2338 0deg ${s}deg, var(--kc) ${s}deg ${e}deg, #2b2338 ${e}deg 270deg, transparent 270deg)`;
    ptr.style.transform = `rotate(${a - 135}deg)`;
    el.setAttribute('aria-valuetext', fmt(val));
  }
  function setV(v, start) { if (start && o.onStart) o.onStart(); if (v !== val) { val = v; paint(); o.onChange(val); } }
  paint();
  let drag = null, lastTap = 0;
  el.addEventListener('pointerdown', e => {
    if (e.button > 0) return;
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch (er) {}
    const now = performance.now();
    if (now - lastTap < 330 && o.def != null) { lastTap = 0; setV(o.def, true); showTip(el, fmt(val)); setTimeout(hideTip, 650); return; }
    lastTap = now;
    drag = { id: e.pointerId, y: e.clientY, n: clamp(toN(val), 0, 1), started: false };
    showTip(el, fmt(val));
  });
  el.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = drag.y - e.clientY;
    if (!drag.started) { if (Math.abs(dy) < 3) return; drag.started = true; lastTap = 0; if (o.onStart) o.onStart(); }
    setV(fromN(clamp(drag.n + dy / (e.shiftKey ? 700 : 170), 0, 1)));
    showTip(el, fmt(val));
  });
  const up = e => { if (drag && e.pointerId === drag.id) { drag = null; hideTip(); } };
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('wheel', e => {
    e.preventDefault();
    setV(fromN(clamp(toN(val) - Math.sign(e.deltaY) * 0.03, 0, 1)), true);
    showTip(el, fmt(val)); clearTimeout(el._wt); el._wt = setTimeout(hideTip, 500);
  }, { passive: false });
  el.addEventListener('keydown', e => {
    const d = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault(); e.stopPropagation();
    setV(fromN(clamp(toN(val) + d * (o.step ? (o.step / (hi - lo)) : 0.02), 0, 1)), true);
  });
  el.set = v => { val = v; paint(); };
  return el;
}

/* ---------- vertical fader (gain 0..1.25, square-law) ---------- */
function fader(o) {
  const el = h('div', { class: 'fader', title: o.label || 'Level', role: 'slider', tabindex: '0', 'aria-label': o.label || 'Level' });
  const fill = h('div', { class: 'ffill' }), thumb = h('div', { class: 'fthumb' });
  el.append(h('div', { class: 'ftrack' }), fill, thumb);
  const MAX = 1.25, toPos = g => Math.sqrt(clamp(g, 0, MAX) / MAX), toGain = p => p * p * MAX;
  let val = o.value, drag = null, lastTap = 0;
  function paint() { const H = (el.clientHeight || 150) - 14, pos = toPos(val); thumb.style.bottom = pos * H + 'px'; fill.style.height = pos * H + 'px'; el.setAttribute('aria-valuetext', dbStr(val) + ' dB'); }
  function setV(v, start) { if (start && o.onStart) o.onStart(); if (v !== val) { val = v; paint(); o.onChange(val); } }
  el.addEventListener('pointerdown', e => {
    if (e.button > 0) return;
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch (er) {}
    const now = performance.now();
    if (now - lastTap < 330) { lastTap = 0; setV(o.def != null ? o.def : 0.8, true); return; }
    lastTap = now;
    drag = { id: e.pointerId, y: e.clientY, pos: toPos(val), started: false };
  });
  el.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = drag.y - e.clientY;
    if (!drag.started) { if (Math.abs(dy) < 3) return; drag.started = true; lastTap = 0; if (o.onStart) o.onStart(); }
    setV(toGain(clamp(drag.pos + dy / ((el.clientHeight || 150) - 14), 0, 1)));
    showTip(el, dbStr(val) + ' dB');
  });
  const up = e => { if (drag && e.pointerId === drag.id) { drag = null; hideTip(); } };
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('wheel', e => { e.preventDefault(); setV(toGain(clamp(toPos(val) - Math.sign(e.deltaY) * 0.02, 0, 1)), true); }, { passive: false });
  el.addEventListener('keydown', e => {
    const d = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
    if (!d) return;
    e.preventDefault(); e.stopPropagation();
    setV(toGain(clamp(toPos(val) + d * 0.02, 0, 1)), true);
  });
  el.set = v => { val = v; paint(); };
  requestAnimationFrame(paint);
  return el;
}

const field = (label, el) => h('label', { class: 'field' }, h('span', { text: label }), el);
function toggle(label, on, fn) {
  const b = h('button', { class: 'btn' + (on ? ' on' : ''), text: label, 'aria-pressed': String(on) });
  b.onclick = () => { on = !on; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); fn(on); };
  return b;
}
function swatches(cur, fn) {
  const w = h('div', { class: 'sws', role: 'group', 'aria-label': 'Colour' });
  for (const col of COLORS) {
    const b = h('button', { class: 'sw' + (col === cur ? ' on' : ''), style: '--c:' + col, 'aria-label': 'Colour ' + col });
    b.onclick = () => { $$('.sw', w).forEach(x => x.classList.toggle('on', x === b)); fn(col); };
    w.append(b);
  }
  return w;
}

/* ---------- sheets and toasts ---------- */
let sheetOnClose = null;
function openSheet(title, body, onClose) {
  hideToast();
  const prev = sheetOnClose; sheetOnClose = null;
  if (prev) prev();
  $('#sheetTitle').textContent = title;
  const b = $('#sheetBody'); b.replaceChildren(body); b.scrollTop = 0;
  const w = $('#sheetWrap'); w.classList.add('open'); w.setAttribute('aria-hidden', 'false');
  sheetOnClose = onClose || null;
}
function closeSheet() {
  const w = $('#sheetWrap');
  if (!w.classList.contains('open')) return;
  w.classList.remove('open'); w.setAttribute('aria-hidden', 'true');
  $('#sheetBody').replaceChildren(); hideTip();
  const f = sheetOnClose; sheetOnClose = null;
  if (f) f();
}
const sheetOpen = () => $('#sheetWrap').classList.contains('open');
let toastT = 0;
function toast(msg, action, ms) {
  const t = $('#toast');
  t.replaceChildren(h('span', { text: msg }));
  if (action) t.append(h('button', { text: action.label, onclick: () => { hideToast(); action.fn(); } }));
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(hideToast, ms || (action ? 5000 : 2200));
}
function hideToast() { $('#toast').classList.remove('show'); }

/* ---------- channel rack ---------- */
function renderLenSeg() {
  const pat = curPat(), w = $('#lenSeg');
  w.replaceChildren(...[16, 32, 48, 64].map(n => {
    const b = h('button', { class: pat.len === n ? 'on' : '', text: String(n / 16), 'aria-label': n / 16 + ' bar' + (n > 16 ? 's' : ''), 'aria-pressed': String(pat.len === n) });
    b.onclick = () => setPatLen(pat, n);
    return b;
  }));
}
function setPatLen(pat, n) {
  if (pat.len === n) return;
  pushUndo(); pat.len = n;
  renderRack(); prLayout(); songView.req(); markDirty();
}
function renderRack() {
  const pat = curPat(), rack = $('#rack');
  rack.replaceChildren(); UI.rackCells = []; UI.rackCol = -1;
  renderLenSeg();
  if (UI.swingKnob) UI.swingKnob.set(P.swing);
  for (const ch of P.channels) {
    const row = h('div', { class: 'ch-row' + (ch.id === UI.sel ? ' sel' : ''), style: '--c:' + ch.color });
    row.dataset.id = ch.id;
    const led = h('button', { class: 'led' + (ch.mute ? '' : ' on'), title: 'Mute', 'aria-label': 'Mute ' + ch.name, 'aria-pressed': String(ch.mute) });
    led.onclick = () => { pushUndo(); ch.mute = !ch.mute; led.classList.toggle('on', !ch.mute); led.setAttribute('aria-pressed', String(ch.mute)); if (E) E.updCh(ch); markDirty(); };
    const left = h('div', { class: 'ch-left' }, led);
    if (!UI.narrow) {
      left.append(
        knob({ small: true, title: 'Pan', min: -1, max: 1, value: ch.pan, def: 0, bi: true, fmt: panFmt, onStart: () => pushUndo('cp' + ch.id), onChange: v => { ch.pan = v; if (E) E.updCh(ch); markDirty(); } }),
        knob({ small: true, title: 'Volume', min: 0, max: 1.25, value: ch.vol, def: 0.8, fmt: pctFmt, onStart: () => pushUndo('cv' + ch.id), onChange: v => { ch.vol = v; if (E) E.updCh(ch); markDirty(); } }),
        h('button', { class: 'mixno', title: 'Mixer insert', 'aria-label': 'Mixer insert for ' + ch.name, text: ch.mixer ? String(ch.mixer) : 'M', onclick: () => openChannel(ch) }));
    }
    const name = h('button', { class: 'ch-name', text: ch.name, title: ch.name + ': instrument settings' });
    name.onclick = () => openChannel(ch);
    const prb = h('button', { class: 'ch-pr', html: ICON.piano, title: 'Piano roll', 'aria-label': 'Piano roll for ' + ch.name });
    prb.onclick = () => { selectChannel(ch.id); showView('piano'); };
    left.append(name, prb);
    row.append(left);
    if (isStepMode(pat, ch)) {
      const steps = h('div', { class: 'steps' }), cells = [];
      for (let i = 0; i < pat.len; i++) {
        const b = h('button', { class: 'step' + ((i >> 2) & 1 ? ' b' : ''), 'aria-label': ch.name + ' step ' + (i + 1) });
        b.dataset.i = i; cells.push(b); steps.append(b);
      }
      paintSteps(pat, ch, cells); bindSteps(steps, pat, ch, cells);
      row.append(steps); UI.rackCells.push(cells);
    } else {
      const cv = h('canvas', { class: 'rk-prev', role: 'button', tabindex: '0', title: 'Open in the piano roll', 'aria-label': 'Open ' + ch.name + ' in the piano roll' });
      cv.onclick = () => { selectChannel(ch.id); showView('piano'); };
      row.append(cv); UI.rackCells.push(null);
    }
    rack.append(row);
  }
  rack.append(h('div', { class: 'rack-foot' }, h('button', { class: 'btn', html: ICON.plus + '<span>Add channel</span>', onclick: openAddChannel }), toolButton('Pads · F8', openPads)));
  layoutRack();
}
// Fit the step grid to the screen: one row when it fits, otherwise wrap into rows of 32, 16 or 8.
function layoutRack() {
  const rack = $('#rack'), sc = $('#rackScroll'), pat = curPat();
  if (!sc.clientWidth) return;
  const left = rack.querySelector('.ch-left'), lw = left ? left.offsetWidth : 160, avail = sc.clientWidth - lw - 20;
  let pick = null;
  for (const c of [64, 48, 32, 16, 8]) {
    if (c > pat.len || pat.len % c) continue;
    const w = Math.floor((avail - (c - 1) * 4) / c);
    if (w >= 24) { pick = [c, Math.min(42, w)]; break; }
  }
  // narrow screens: 1 bar wraps into two rows of 8; longer patterns use rows of 16 and scroll sideways
  if (!pick) { const c = pat.len <= 16 ? 8 : 16; pick = [c, Math.max(c === 8 ? 18 : 22, Math.floor((avail - (c - 1) * 4) / c))]; }
  UI.rackCols = pick[0]; UI.rackSW = pick[1];
  rack.style.setProperty('--cols', pick[0]); rack.style.setProperty('--sw', pick[1] + 'px');
  for (const cv of $$('canvas.rk-prev', rack)) { const ch = chById(cv.closest('.ch-row').dataset.id); if (ch) drawRackPreview(cv, pat, ch); }
}
function drawRackPreview(cv, pat, ch) {
  const W = Math.max(60, UI.rackCols * UI.rackSW + (UI.rackCols - 1) * 4), H = UI.narrow ? 36 : 42, dpr = Math.min(2, devicePixelRatio || 1);
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.width = W + 'px'; cv.style.height = H + 'px';
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#221c2c'; rr(g, 0, 0, W, H, 7); g.fill();
  g.fillStyle = '#ffffff1a';
  for (let b = 16; b < pat.len; b += 16) g.fillRect(Math.round((b / pat.len) * W), 4, 1, H - 8);
  const notes = pat.notes[ch.id] || [];
  if (!notes.length) return;
  let lo = 127, hi = 0;
  for (const n of notes) { lo = Math.min(lo, n.p); hi = Math.max(hi, n.p); }
  const span = Math.max(1, hi - lo);
  g.fillStyle = ch.color;
  for (const n of notes) {
    const x = (n.s / pat.len) * W, w = Math.max(2, (n.l / pat.len) * W - 1), y = 5 + (1 - (n.p - lo) / span) * (H - 13);
    g.globalAlpha = 0.5 + n.v * 0.5; g.fillRect(x, y, w, 3);
  }
  g.globalAlpha = 1;
}
function paintSteps(pat, ch, cells) {
  const on = new Map();
  for (const n of pat.notes[ch.id] || []) on.set(Math.round(n.s), n.v);
  cells.forEach((b, i) => {
    const v = on.get(i);
    b.classList.toggle('on', v != null);
    b.setAttribute('aria-pressed', String(v != null));
    if (v != null) b.style.setProperty('--v', v);
  });
}
function setStep(pat, ch, i, on, cells, quiet) {
  const arr = pat.notes[ch.id] || (pat.notes[ch.id] = []);
  const k = arr.findIndex(n => Math.round(n.s) === i);
  if (on && k < 0) { arr.push({ s: i, l: 1, p: ch.root, v: 0.8 }); if (!Seq.playing && !quiet) blip(ch, ch.root, 0.2); }
  else if (!on && k >= 0) arr.splice(k, 1);
  if (!arr.length) delete pat.notes[ch.id];
  paintSteps(pat, ch, cells);
  markDirty();
}
function bindSteps(wrap, pat, ch, cells) {
  // Mouse: press and drag across steps to paint. Touch: tap toggles, so swiping still scrolls.
  wrap.addEventListener('pointerdown', e => {
    const b = e.target.closest('.step');
    UI.lastPT = e.pointerType;
    if (!b || e.pointerType !== 'mouse' || e.button !== 0) return;
    e.preventDefault();
    pushUndo();
    const state = !b.classList.contains('on');
    setStep(pat, ch, +b.dataset.i, state, cells);
    const move = ev => { const t = document.elementFromPoint(ev.clientX, ev.clientY), bb = t && t.closest ? t.closest('.step') : null; if (bb && wrap.contains(bb)) setStep(pat, ch, +bb.dataset.i, state, cells, true); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  wrap.addEventListener('click', e => {
    const b = e.target.closest('.step');
    if (!b || (UI.lastPT === 'mouse' && e.detail !== 0)) return;
    pushUndo(); setStep(pat, ch, +b.dataset.i, !b.classList.contains('on'), cells);
  });
  wrap.addEventListener('contextmenu', e => {
    const b = e.target.closest('.step'); if (!b) return;
    e.preventDefault();
    const n = (pat.notes[ch.id] || []).find(x => Math.round(x.s) === +b.dataset.i);
    if (!n) return;
    pushUndo(); n.v = n.v > 0.9 ? 0.45 : n.v > 0.6 ? 1 : 0.8;
    paintSteps(pat, ch, cells); markDirty();
    toast('Step velocity ' + pctFmt(n.v));
  });
}
function rackPlayhead(col) {
  if (col === UI.rackCol) return;
  for (const cells of UI.rackCells) {
    if (!cells) continue;
    if (UI.rackCol >= 0 && cells[UI.rackCol]) cells[UI.rackCol].classList.remove('now');
    if (col >= 0 && cells[col]) cells[col].classList.add('now');
  }
  UI.rackCol = col;
}

/* ---------- channel editor ---------- */
// The WASM engine line in a synth channel's editor.
function coreLine(ch) {
  if (!coreWanted(ch)) return 'Off: plays on Web Audio.';
  if (!E) return 'On: the WASM engine starts with the audio.';
  const st = E.core.status(ch);
  if (st === 'wasm') return 'On: plays on the WASM engine.';
  if (st === 'full') return 'The WASM engine is full (16 synth channels): plays on Web Audio.';
  if (st === 'failed') return 'Not available in this browser' + (E.core.why ? ' (' + E.core.why + ')' : '') + ': plays on Web Audio.';
  return 'Starting the WASM engine…';
}
function onCoreState() { const el = $('#coreLine'), ch = el && chById(el.dataset.ch); if (ch) el.textContent = coreLine(ch); }
const OPT_LABEL = { saw: 'Saw', square: 'Square', triangle: 'Triangle', sine: 'Sine', pulse25: 'Pulse 25%', pulse12: 'Pulse 12%', off: 'Off', lowpass: 'Low-pass', highpass: 'High-pass', bandpass: 'Band-pass', oneshot: 'One-shot', gate: 'Gate', on: 'On' };
function openChannel(ch) {
  selectChannel(ch.id);
  const d = INST[ch.type], body = h('div', { class: 'col' });
  const nameIn = h('input', { type: 'text', id: 'chName', value: ch.name, maxlength: '40', 'aria-label': 'Channel name' });
  nameIn.onchange = () => { pushUndo(); ch.name = nameIn.value.trim().slice(0, 40) || d.label; $('#sheetTitle').textContent = ch.name; refreshChannelViews(); markDirty(); };
  const test = h('button', { class: 'btn primary', html: ICON.play + '<span>Test</span>' });
  test.onclick = () => blip(ch, ch.root, 0.6);
  body.append(h('div', { class: 'row' }, h('div', { class: 'grow' }, nameIn), test));
  body.append(swatches(ch.color, col => { pushUndo(); ch.color = col; refreshChannelViews(); markDirty(); }));
  body.append(h('div', { class: 'row' },
    h('button', { class: 'btn', html: ICON.piano + '<span>Piano roll</span>', onclick: () => { closeSheet(); showView('piano'); } }),
    h('button', { class: 'btn', text: 'Move up', onclick: () => moveChannel(ch, -1) }),
    h('button', { class: 'btn', text: 'Move down', onclick: () => moveChannel(ch, 1) }),
    h('button', { class: 'btn', text: 'Clone', onclick: () => cloneChannel(ch) }),
    h('button', { class: 'btn danger', text: 'Delete', onclick: () => deleteChannel(ch) })));
  const mixSel = h('select', { id: 'chMix', 'aria-label': 'Mixer insert', value: String(ch.mixer) }, P.mixer.map((m, i) => h('option', { value: String(i), text: i === 0 ? 'Master' : i + ': ' + m.name })));
  mixSel.onchange = () => { pushUndo(); ch.mixer = +mixSel.value; if (E) E.chIn(ch); refreshChannelViews(); markDirty(); };
  const rootSel = h('select', { id: 'chRoot', 'aria-label': 'Root note', value: String(ch.root) }, Array.from({ length: 73 }, (_, i) => 24 + i).map(m => h('option', { value: String(m), text: noteName(m) })));
  rootSel.onchange = () => { pushUndo(); const old = ch.root; ch.root = +rootSel.value; retuneSteps(ch, old); refreshChannelViews(); markDirty(); };
  body.append(h('div', { class: 'row' }, field('Mixer insert', mixSel), field('Step note', rootSel),
    toggle('Solo', ch.solo, v => { pushUndo(); ch.solo = v; if (E) P.channels.forEach(c => E.updCh(c)); refreshChannelViews(); markDirty(); }),
    toggle('Triggers pump', ch.sc, v => { pushUndo(); ch.sc = v; markDirty(); })));
  const pat = curPat();
  body.append(h('div', { class: 'row' }, h('span', { class: 'lab', text: 'In ' + pat.name + ':' }),
    [2, 4, 8].map(n => h('button', { class: 'btn', text: 'Every ' + n, title: 'Put a hit on every ' + n + ' steps', onclick: () => fillSteps(ch, n) })),
    h('button', { class: 'btn', text: 'Nudge left', title: 'Rotate this channel one step earlier', onclick: () => shiftSteps(ch, -1) }),
    h('button', { class: 'btn', text: 'Nudge right', title: 'Rotate this channel one step later', onclick: () => shiftSteps(ch, 1) }),
    h('button', { class: 'btn', text: 'Clear', onclick: () => clearChannelNotes(ch) })));
  if (ch.type === 'synth') {
    const pre = h('select', { id: 'chPreset', 'aria-label': 'Preset', value: ch.preset && SYNTH_PRESETS[ch.preset] ? ch.preset : '' }, h('option', { value: '', text: 'Custom' }), Object.keys(SYNTH_PRESETS).map(n => h('option', { value: n, text: n })));
    pre.onchange = () => { if (!pre.value) return; pushUndo(); Object.assign(ch.params, defParams('synth'), SYNTH_PRESETS[pre.value]); ch.preset = pre.value; markDirty(); openChannel(ch); blip(ch, ch.root, 0.5); };
    body.append(field('Preset', pre));
    const line = h('span', { class: 'note grow', id: 'coreLine', text: coreLine(ch) });
    line.dataset.ch = ch.id;
    body.append(h('div', { class: 'row' },
      toggle('WASM engine (beta)', ch.engine === 'wasm', v => { pushUndo(); ch.engine = v ? 'wasm' : 'webaudio'; if (E) E.core.sync(P.channels); line.textContent = coreLine(ch); markDirty(); }),
      line));
  }
  if (ch.type === 'sampler') {
    body.append(toolButton('Waveform & slices', () => waveEditor(ch)));
    const s = SAMPLES.get(ch.sample);
    const nm = ch.sample === 'builtin:stab' ? 'Built-in retro stab' : s ? s.name : 'Missing: load the file again';
    body.append(h('div', { class: 'row' }, h('span', { class: 'note grow', text: 'Sample: ' + nm }),
      h('button', { class: 'btn', text: 'Load audio file', onclick: () => { UI.sampleTarget = ch.id; $('#fileSample').click(); } }),
      h('button', { class: 'btn', text: 'Use built-in', onclick: () => { pushUndo(); ch.sample = 'builtin:stab'; ch.params.start = 0; ch.params.end = 1; markDirty(); openChannel(ch); } })));
    body.append(h('p', { class: 'note', text: 'Loaded samples are kept in this browser. Save the project file to carry them with your song.' }));
  }
  const grid = h('div', { class: 'pgrid' });
  for (const p of d.params) {
    // Edit both boundaries together in the waveform panel.
    if (ch.type === 'sampler' && (p.k === 'start' || p.k === 'end')) continue;
    if (p.type === 'select') {
      const s = h('select', { 'aria-label': p.label, value: String(ch.params[p.k]) }, p.options.map(o => h('option', { value: o, text: OPT_LABEL[o] || o })));
      s.onchange = () => { pushUndo(); ch.params[p.k] = s.value; markDirty(); };
      grid.append(field(p.label, s));
    } else {
      grid.append(knob(Object.assign({}, p, { value: ch.params[p.k], color: ch.color, onStart: () => pushUndo('p' + ch.id + p.k), onChange: v => { ch.params[p.k] = v; markDirty(); } })));
    }
  }
  body.append(h('div', { class: 'sub', text: d.label + ' sound' }), grid);
  openSheet(ch.name, body);
}
function fillSteps(ch, every) {
  const pat = curPat(); pushUndo();
  const arr = [];
  for (let i = 0; i < pat.len; i += every) arr.push({ s: i, l: 1, p: ch.root, v: 0.8 });
  pat.notes[ch.id] = arr;
  refreshChannelViews(); markDirty();
  toast(ch.name + ': a hit every ' + every + ' steps', { label: 'Undo', fn: undo });
}
function shiftSteps(ch, d) {
  const pat = curPat(), arr = pat.notes[ch.id];
  if (!arr) return;
  pushUndo('shift' + ch.id);
  for (const n of arr) n.s = (((n.s + d) % pat.len) + pat.len) % pat.len;
  refreshChannelViews(); markDirty();
}
function clearChannelNotes(ch) {
  const pat = curPat();
  if (!pat.notes[ch.id]) return;
  pushUndo(); delete pat.notes[ch.id];
  refreshChannelViews(); markDirty();
  toast('Cleared ' + ch.name + ' in ' + pat.name, { label: 'Undo', fn: undo });
}
function retuneSteps(ch, old) {
  for (const pat of P.patterns) {
    const a = pat.notes[ch.id];
    if (a && a.every(n => n.p === old && Math.abs(n.l - 1) < 1e-6 && Math.abs(n.s - Math.round(n.s)) < 1e-6)) a.forEach(n => { n.p = ch.root; });
  }
}
function refreshChannelViews() {
  renderRack(); fillPRChannels(); prView.req(); songView.req();
  if (UI.view === 'mixer') renderMixer();
}
function moveChannel(ch, dir) {
  const i = P.channels.indexOf(ch), j = i + dir;
  if (j < 0 || j >= P.channels.length) return;
  pushUndo(); P.channels.splice(i, 1); P.channels.splice(j, 0, ch);
  refreshChannelViews(); markDirty();
}
function cloneChannel(ch) {
  pushUndo();
  const c = deep(ch); c.id = uid(); c.name = (ch.name + ' 2').slice(0, 40); c.solo = false;
  P.channels.splice(P.channels.indexOf(ch) + 1, 0, c);
  for (const p of P.patterns) if (p.notes[ch.id]) p.notes[c.id] = deep(p.notes[ch.id]);
  if (E) E.sync(P);
  selectChannel(c.id); closeSheet(); refreshChannelViews(); markDirty();
  toast('Cloned ' + ch.name);
}
function deleteChannel(ch) {
  pushUndo();
  P.channels = P.channels.filter(c => c !== ch);
  for (const p of P.patterns) delete p.notes[ch.id];
  if (E) E.sync(P);
  if (UI.sel === ch.id) UI.sel = P.channels[0] ? P.channels[0].id : null;
  closeSheet(); refreshChannelViews(); markDirty();
  toast('Deleted ' + ch.name, { label: 'Undo', fn: undo });
}
function openAddChannel() {
  const drums = h('div', { class: 'grid2' }), synths = h('div', { class: 'grid2' });
  for (const t of ['kick', 'snare', 'clap', 'hat', 'ohat', 'tom', 'cowbell', 'sampler']) drums.append(h('button', { class: 'btn', text: INST[t].label, onclick: () => addChannel(t) }));
  for (const n of Object.keys(SYNTH_PRESETS)) synths.append(h('button', { class: 'btn', text: n === 'Init' ? 'Blank synth' : n, onclick: () => addChannel('synth', n) }));
  openSheet('Add channel', h('div', { class: 'col' }, h('div', { class: 'sub', text: 'Drums and sampler' }), drums, h('div', { class: 'sub', text: 'Synth presets' }), synths));
}
function addChannel(type, preset) {
  pushUndo();
  const ch = newChannel(type, { preset, name: preset && preset !== 'Init' ? preset : undefined });
  const used = new Set(P.channels.map(c => c.mixer));
  for (let i = 1; i <= NUM_INS; i++) if (!used.has(i)) { ch.mixer = i; if (/^Insert \d+$/.test(P.mixer[i].name)) P.mixer[i].name = ch.name.slice(0, 20); break; }
  P.channels.push(ch);
  if (E) E.sync(P);
  selectChannel(ch.id); closeSheet(); refreshChannelViews(); markDirty();
  toast(ch.name + ' added');
}

/* ---------- patterns ---------- */
function openPatterns() {
  const pat = curPat(), list = h('div', { class: 'plist' });
  for (const p of P.patterns) {
    const b = h('button', { class: 'btn' + (p.id === pat.id ? ' on' : ''), style: '--c:' + p.color }, h('i', { class: 'dot' }), h('span', { text: p.name }), h('small', { text: p.len / 16 + (p.len === 16 ? ' bar' : ' bars') }));
    b.onclick = () => { selectPattern(p.id); closeSheet(); };
    list.append(b);
  }
  const nameIn = h('input', { type: 'text', id: 'patNameIn', value: pat.name, maxlength: '40', 'aria-label': 'Pattern name' });
  nameIn.onchange = () => { pushUndo(); pat.name = nameIn.value.trim().slice(0, 40) || pat.name; renderPatSel(); songView.req(); markDirty(); openPatterns(); };
  const len = h('div', { class: 'seg', role: 'group', 'aria-label': 'Length in bars' }, [16, 32, 48, 64].map(n => h('button', { class: pat.len === n ? 'on' : '', text: String(n / 16), onclick: () => { setPatLen(pat, n); openPatterns(); } })));
  openSheet('Patterns', h('div', { class: 'col' }, list,
    h('div', { class: 'sub', text: 'Selected pattern' }), nameIn,
    swatches(pat.color, col => { pushUndo(); pat.color = col; renderPatSel(); songView.req(); markDirty(); }),
    h('div', { class: 'row' }, h('span', { class: 'lab', text: 'Bars' }), len),
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', html: ICON.plus + '<span>New pattern</span>', onclick: () => { addPattern(); closeSheet(); } }),
      h('button', { class: 'btn', text: 'Clone', onclick: () => { clonePattern(); closeSheet(); } }),
      h('button', { class: 'btn danger', text: 'Delete', onclick: deletePattern }))));
}
function addPattern() { pushUndo(); const p = newPattern(P, 16); P.patterns.push(p); selectPattern(p.id); markDirty(); toast(p.name + ' created'); }
function clonePattern() {
  const src = curPat(); pushUndo();
  const p = deep(src); p.id = uid(); p.name = 'Pattern ' + nextPatNum(P);
  P.patterns.splice(P.patterns.indexOf(src) + 1, 0, p);
  selectPattern(p.id); markDirty(); toast('Cloned ' + src.name + ' as ' + p.name);
}
function deletePattern() {
  const pat = curPat(); pushUndo();
  const used = P.song.clips.filter(c => c.pat === pat.id).length;
  P.patterns = P.patterns.filter(p => p !== pat);
  P.song.clips = P.song.clips.filter(c => c.pat !== pat.id);
  if (!P.patterns.length) P.patterns.push(newPattern(P, 16));
  selectPattern(P.patterns[0].id); songLayout(); closeSheet(); markDirty();
  toast('Deleted ' + pat.name + (used ? ' and ' + used + ' clip' + (used > 1 ? 's' : '') : ''), { label: 'Undo', fn: undo });
}

/* ---------- mixer ---------- */
function strip(o) {
  const s = h('div', { class: 'strip ' + (o.cls || '') });
  const nm = h('button', { class: 'sname', text: o.name, title: o.rename ? 'Rename' : o.name });
  if (o.rename) nm.onclick = o.rename;
  s.append(nm, h('div', { class: 'ssub', text: o.sub || '' }));
  const cv = h('canvas', { class: 'meter', 'aria-hidden': 'true' }), db = h('div', { class: 'db', text: dbStr(o.vol) });
  const f = fader({ label: o.name + ' level', value: o.vol, def: o.def != null ? o.def : 0.8, onStart: () => pushUndo('f' + o.key), onChange: v => { o.onVol(v); db.textContent = dbStr(v); markDirty(); } });
  s.append(h('div', { class: 'fm' }, cv, f), db);
  UI.meters.push({ cv, an: o.an, lv: 0, hold: 0, holdT: 0 });
  if (o.m) {
    const m = o.m, i = o.idx;
    s.append(knob({ label: 'Pan', small: true, min: -1, max: 1, value: m.pan, def: 0, bi: true, fmt: panFmt, onStart: () => pushUndo('mp' + i), onChange: v => { m.pan = v; if (E) E.updIns(i); markDirty(); } }));
    const mb = h('button', { class: 'btn mini m' + (m.mute ? ' on' : ''), text: 'M', title: 'Mute', 'aria-pressed': String(m.mute) });
    const sb = h('button', { class: 'btn mini s' + (m.solo ? ' on' : ''), text: 'S', title: 'Solo', 'aria-pressed': String(m.solo) });
    mb.onclick = () => { pushUndo(); m.mute = !m.mute; mb.classList.toggle('on', m.mute); mb.setAttribute('aria-pressed', String(m.mute)); if (E) E.updIns(i); markDirty(); };
    sb.onclick = () => { pushUndo(); m.solo = !m.solo; sb.classList.toggle('on', m.solo); sb.setAttribute('aria-pressed', String(m.solo)); if (E) for (let j = 1; j < P.mixer.length; j++) E.updIns(j); markDirty(); };
    s.append(h('div', { class: 'ms' }, mb, sb));
  }
  if (o.extra) s.append(o.extra);
  if (o.knobs) {
    const kg = h('div', { class: 'kg' });
    for (const k of o.knobs) kg.append(knob(Object.assign({ small: true }, k, { onStart: () => pushUndo('k' + o.key + k.label), onChange: v => { k.on(v); markDirty(); } })));
    s.append(kg);
  }
  return s;
}
function renderMixer() {
  const wrap = $('#mix');
  wrap.replaceChildren(); UI.meters = [];
  const m0 = P.mixer[0], F = P.fx;
  wrap.append(strip({ cls: 'master', extra: toolButton('Spectrum', () => insertLab(0)), name: 'Master', sub: 'Glue compressor and limiter', vol: m0.vol, def: 1, key: 'm0', an: () => E && E.an, onVol: v => { m0.vol = v; if (E) E.updMaster(); },
    knobs: [{ label: 'Glue', min: 0, max: 1, value: m0.glue, def: 0.35, unit: '%', on: v => { m0.glue = v; if (E) E.updMaster(); } }] }));
  for (let i = 1; i < P.mixer.length; i++) {
    const m = P.mixer[i], routed = P.channels.filter(c => c.mixer === i).map(c => c.name).join(', ');
    const up = () => { if (E) E.updIns(i); };
    const kn = (label, k, min, max, def, unit, bi) => ({ label, min, max, value: m[k], def, unit, bi, on: v => { m[k] = v; up(); } });
    wrap.append(strip({ name: /\d/.test(m.name) ? m.name : i + ' ' + m.name, sub: routed || 'Nothing routed', vol: m.vol, key: 'i' + i, idx: i, m, extra: toolButton('EQ + Lane', () => insertLab(i)), an: () => E && E.ins[i] && E.ins[i].an, onVol: v => { m.vol = v; up(); }, rename: () => renameInsert(i),
      knobs: [kn('Low', 'lo', -12, 12, 0, 'dB', true), kn('Mid', 'mid', -12, 12, 0, 'dB', true), kn('High', 'hi', -12, 12, 0, 'dB', true), kn('Drive', 'drive', 0, 1, 0, '%'),
        kn('Reverb', 'rev', 0, 1, 0, '%'), kn('Delay', 'dly', 0, 1, 0, '%'), kn('Pump', 'pump', 0, 1, 0, '%')] }));
  }
  wrap.append(strip({ cls: 'fx', name: 'Reverb', sub: 'Shared send', vol: F.rvRet, key: 'rv', an: () => E && E.rvAn, onVol: v => { F.rvRet = v; if (E) E.updFx(); },
    knobs: [{ label: 'Size', min: 0, max: 1, value: F.rvSize, def: 0.45, unit: '%', on: v => { F.rvSize = v; if (E) E.updFx(); } },
      { label: 'Tone', min: 800, max: 16000, value: F.rvTone, def: 6500, unit: 'Hz', log: true, on: v => { F.rvTone = v; if (E) E.updFx(); } }] }));
  const dlSel = h('select', { 'aria-label': 'Delay time', value: String(F.dlTime) }, [[0.25, '1/16'], [0.5, '1/8'], [0.75, '1/8 dot'], [1, '1/4'], [1.5, '1/4 dot']].map(([v, t]) => h('option', { value: String(v), text: t })));
  dlSel.onchange = () => { pushUndo(); F.dlTime = +dlSel.value; if (E) E.updFx(); markDirty(); };
  wrap.append(strip({ cls: 'fx', name: 'Delay', sub: 'Ping-pong, tempo synced', vol: F.dlRet, key: 'dl', an: () => E && E.dlAn, onVol: v => { F.dlRet = v; if (E) E.updFx(); }, extra: dlSel,
    knobs: [{ label: 'Repeats', title: 'Feedback', min: 0, max: 0.9, value: F.dlFb, def: 0.35, unit: '%', on: v => { F.dlFb = v; if (E) E.updFx(); } },
      { label: 'Tone', min: 800, max: 16000, value: F.dlTone, def: 4200, unit: 'Hz', log: true, on: v => { F.dlTone = v; if (E) E.updFx(); } }] }));
}
function renameInsert(i) {
  const m = P.mixer[i], inp = h('input', { type: 'text', id: 'insName', value: m.name, maxlength: '20', 'aria-label': 'Insert name' });
  const done = () => { const v = inp.value.trim().slice(0, 20); if (v && v !== m.name) { pushUndo(); m.name = v; markDirty(); } closeSheet(); renderMixer(); };
  inp.onkeydown = e => { if (e.key === 'Enter') done(); };
  openSheet('Rename insert ' + i, h('div', { class: 'col' }, inp, h('div', { class: 'row' }, h('button', { class: 'btn primary', text: 'Save', onclick: done }))));
  setTimeout(() => inp.focus(), 50);
}
function drawMeters() {
  const dpr = Math.min(2, devicePixelRatio || 1), now = performance.now();
  for (const m of UI.meters) {
    const cv = m.cv, W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) continue;
    if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); m.grad = null; }
    const an = m.an();
    let pk = 0;
    if (an && AC && AC.state === 'running') {
      if (!m.buf || m.buf.length !== an.fftSize) m.buf = new Float32Array(an.fftSize);
      an.getFloatTimeDomainData(m.buf);
      for (let i = 0; i < m.buf.length; i++) { const a = m.buf[i] < 0 ? -m.buf[i] : m.buf[i]; if (a > pk) pk = a; }
    }
    m.lv = Math.max(pk, m.lv * 0.88);
    if (m.lv >= m.hold) { m.hold = m.lv; m.holdT = now; } else if (now - m.holdT > 900) m.hold = Math.max(m.lv, m.hold * 0.94);
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    if (!m.grad) { m.grad = g.createLinearGradient(0, H, 0, 0); m.grad.addColorStop(0, '#46e38a'); m.grad.addColorStop(0.72, '#ffc145'); m.grad.addColorStop(0.93, '#ff4d5e'); }
    const lvl = v => clamp((20 * Math.log10(v + 1e-9) + 48) / 51, 0, 1), y = H * (1 - lvl(m.lv));
    g.fillStyle = m.grad; g.fillRect(0, y, W, H - y);
    if (m.hold > 0.002) { g.fillStyle = m.hold > 0.99 ? '#ff4d5e' : '#f3ecfb'; g.fillRect(0, Math.min(H - 2, H * (1 - lvl(m.hold))), W, 2); }
  }
}
function drawScope() {
  const cv = $('#scope'), W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  const dpr = Math.min(2, devicePixelRatio || 1);
  let fresh = false;
  if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); fresh = true; }
  const active = !!(E && E.an && (Seq.playing || LIVE.size || performance.now() - UI.lastSound < 2500));
  if (!active && UI.scopeIdle && !fresh) return;
  UI.scopeIdle = !active;
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  g.strokeStyle = '#173530'; g.lineWidth = 1; g.beginPath();
  for (let x = W / 6; x < W - 1; x += W / 6) { g.moveTo(Math.round(x) + 0.5, 0); g.lineTo(Math.round(x) + 0.5, H); }
  g.moveTo(0, H / 2 + 0.5); g.lineTo(W, H / 2 + 0.5); g.stroke();
  g.strokeStyle = '#5ef2d6'; g.lineWidth = 1.6; g.beginPath();
  if (active) {
    const n = E.an.fftSize;
    if (!UI.scBuf || UI.scBuf.length !== n) UI.scBuf = new Uint8Array(n);
    E.an.getByteTimeDomainData(UI.scBuf);
    let st = 0;
    for (let i = 1; i < n / 2; i++) if (UI.scBuf[i - 1] < 128 && UI.scBuf[i] >= 128) { st = i; break; }
    const len = n / 2;
    for (let i = 0; i < len; i++) { const x = (i / (len - 1)) * W, y = H / 2 - ((UI.scBuf[st + i] - 128) / 128) * (H / 2 - 3); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
  } else { g.moveTo(0, H / 2); g.lineTo(W, H / 2); }
  g.stroke();
}
