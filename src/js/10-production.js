// Production tools share the project model, undo history and audio graph.
const toolButton = (text, onclick) => h('button', { class: 'btn tool', text, onclick });
const toolNote = text => h('p', { class: 'note', text });
const toolCanvas = label => h('canvas', { class: 'scope', width: 640, height: 156, 'aria-label': label });
function toolRange(name, min, max, step, value, format, change) {
  const label = h('span');
  const input = h('input', { type: 'range', min, max, step, value, 'aria-label': name });
  const update = v => { input.value = v; label.textContent = name + ' · ' + format(+input.value); };
  input.oninput = () => { update(input.value); change(+input.value); };
  update(value);
  return { el: h('label', { class: 'toolrange' }, label, input), update };
}
function dragScope(canvas, change) {
  const move = e => {
    const r = canvas.getBoundingClientRect();
    change(clamp((e.clientX - r.left) / r.width, 0, 1), clamp(1 - (e.clientY - r.top) / r.height, 0, 1), e.type === 'pointerdown');
  };
  canvas.classList.add('editable');
  canvas.onpointerdown = e => { canvas.setPointerCapture(e.pointerId); move(e); };
  canvas.onpointermove = e => { if (canvas.hasPointerCapture(e.pointerId)) move(e); };
}

function waveEditor(ch) {
  let buf = sampleBuffer(ch.sample);
  if (!buf) return toast('Load an audio file first');
  if (ch.params.reverse === 'on') buf = reversed(buf);
  const cv = toolCanvas('Drag either edge to trim'), ctx = cv.getContext('2d');
  const peaks = new Float32Array(320);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const samples = buf.getChannelData(c);
    for (let i = 0; i < samples.length; i++) {
      const j = Math.floor(i * 320 / samples.length);
      peaks[j] = Math.max(peaks[j], Math.abs(samples[i]));
    }
  }
  let a = ch.params.start, b = ch.params.end, left;
  const seconds = x => (x * buf.duration).toFixed(3) + ' s';
  const start = toolRange('In', 0, 0.999, 0.001, a, seconds, x => { a = Math.min(x, b - 0.001); draw(); });
  const end = toolRange('Out', 0.001, 1, 0.001, b, seconds, x => { b = Math.max(x, a + 0.001); draw(); });
  const count = h('select', { 'aria-label': 'Slice count', value: 4 },
    [2, 4, 8, 16].map(n => h('option', { value: n, text: n + ' slices' })));
  function draw() {
    start.update(a); end.update(b);
    ctx.clearRect(0, 0, 640, 156);
    ctx.fillStyle = '#302141'; ctx.fillRect(a * 640, 0, (b - a) * 640, 156);
    peaks.forEach((v, i) => {
      ctx.fillStyle = i / 320 >= a && i / 320 < b ? '#77e2f1' : '#645678';
      ctx.fillRect(i * 2, 77 - 73 * v, 1.6, 2 + v * 146);
    });
    for (let j = 0; j <= +count.value; j++) {
      ctx.fillStyle = j && j < +count.value ? '#ffbb6877' : '#ff4c91';
      ctx.fillRect(Math.min(636, (a + (b - a) * j / +count.value) * 640), 0, 4, 156);
    }
  }
  count.onchange = draw;
  dragScope(cv, (x, y, first) => {
    if (first) left = Math.abs(x - a) < Math.abs(x - b);
    if (left) a = Math.min(x, b - 0.001);
    else b = Math.max(x, a + 0.001);
    draw();
  });
  function slice() {
    const n = +count.value, width = (b - a) / n;
    if (width < 0.001) return toast('Widen the selection or use fewer slices');
    pushUndo();
    const parts = Array.from({ length: n }, (_, j) => {
      const part = deep(ch);
      part.id = uid(); part.name = ch.name.slice(0, 35) + ' ' + String(j + 1).padStart(2, '0');
      part.mute = part.solo = false;
      Object.assign(part.params, { start: a + j * width, end: a + (j + 1) * width, mode: 'oneshot' });
      return part;
    });
    P.channels.splice(P.channels.indexOf(ch) + 1, 0, ...parts);
    UI.sel = parts[0].id; afterProjectChange(); showView('rack');
    toast('Added ' + n + ' sampler channels', { label: 'Undo', fn: undo });
  }
  openSheet('Waveform & slices', h('div', { class: 'col' }, toolNote('Drag the pink edges to select audio. Gold lines mark equal slices.'),
    cv, start.el, end.el,
    h('div', { class: 'row' },
      toolButton('Listen', () => blip({ ...ch, params: { ...ch.params, start: a, end: b, mode: 'oneshot' } }, ch.root)),
      toolButton('Full range', () => { a = 0; b = 1; draw(); }),
      toolButton('Apply trim', () => { pushUndo(); ch.params.start = a; ch.params.end = b; markDirty(); openChannel(ch); })),
    h('div', { class: 'row' }, count, toolButton('Add slices to rack', slice)),
    toolNote('Slices share the original audio. The source channel and its notes stay in place.')));
  draw();
}

function resetLane(n) {
  const gain = n.lane.gain, now = n.lane.context.currentTime;
  gain.cancelScheduledValues(now);
  gain.setTargetAtTime(1, now, 0.003);
}
function insertLab(i) {
  const m = P.mixer[i], scope = toolCanvas('Live frequency spectrum');
  const source = h('select', { 'aria-label': 'Analysis source', value: i },
    P.mixer.map((x, j) => h('option', { value: j, text: j ? j + ' · ' + x.name : 'Master' })));
  source.onchange = () => insertLab(+source.value);
  const playBtn = toolButton('Play', togglePlay);
  const body = h('div', { class: 'col tools' }, h('div', { class: 'row' }, source, playBtn), scope,
    h('div', { class: 'axis' }, ['50 Hz', '200', '1k', '5k', '16k'].map(text => h('span', { text }))));
  const ctx = scope.getContext('2d'), bins = new Uint8Array(512);
  let drawLane = () => {};
  function frameLab() {
    if (document.hidden) return;
    playBtn.textContent = Seq.playing ? 'Stop' : 'Play';
    drawLane();
    const an = E && (i ? E.ins[i].an : E.an);
    if (!an) {
      ctx.fillStyle = '#c1b5d7'; ctx.font = '26px sans-serif';
      ctx.fillText('Press Play to monitor audio', 20, 88);
      return;
    }
    an.getByteFrequencyData(bins);
    ctx.clearRect(0, 0, 640, 156);
    if (!bins.some(Boolean)) {
      ctx.fillStyle = '#c1b5d7'; ctx.font = '26px sans-serif';
      ctx.fillText(Seq.playing ? 'No signal on this output' : 'Press Play to monitor audio', 20, 88);
    }
    const bin = x => Math.min(an.frequencyBinCount - 1, Math.round(50 * 320 ** (x / 64) * an.fftSize / AC.sampleRate));
    for (let j = 0; j < 64; j++) {
      let peak = 0;
      for (let k = bin(j); k <= bin(j + 1); k++) peak = Math.max(peak, bins[k]);
      ctx.fillStyle = j < 21 ? '#75dff9' : j < 43 ? '#bb8cff' : '#ff599b';
      ctx.fillRect(j * 10, 156 - peak * 0.6, 8, peak * 0.6);
    }
  }
  if (!i) body.append(toolNote('Press Play for the master spectrum. Select an insert above to shape its EQ and draw volume changes.'));
  else {
    const eq = h('div', { class: 'eqtools' });
    const controls = [];
    for (const [key, name, low, high, step, def] of [
      ['lo','Low shelf',-12,12,0.5,0], ['hi','High shelf',-12,12,0.5,0],
      ['freq','Mid Hz',40,16000,1,1100], ['q','Mid Q',0.2,12,0.1,0.8], ['mid','Mid gain',-12,12,0.5,0]]) {
      const dial = toolRange(name, low, high, step, m[key], x => x + (key === 'freq' || key === 'q' ? '' : ' dB'), x => {
        pushUndo('eq' + i + key); m[key] = x; if (E) E.updIns(i); markDirty();
      });
      eq.append(dial.el);
      controls.push(() => { m[key] = def; dial.update(def); });
    }
    eq.append(toolButton('Reset EQ', () => { pushUndo(); controls.forEach(fn => fn()); if (E) E.updIns(i); markDirty(); }));
    const lane = toolCanvas('Draw one bar of volume automation'), c = lane.getContext('2d');
    const total = songEndStep(P) / 16;
    let bar = -1, copy = null, prior;
    const pick = h('select', { 'aria-label': 'Volume lane', onchange: () => { bar = +pick.value; update(); } },
      h('option', { value: -1, text: 'Repeat every bar' }),
      Array.from({length: total}, (_, n) => h('option', { value: n })));
    const active = () => (bar >= 0 && m.bars?.[bar]) || m.lane;
    const values = () => active()?.slice() || Array(16).fill(1);
    const range = h('input', { type: 'number', min: 1, max: total, value: total, 'aria-label': 'Last bar' });
    const span = h('div', { class: 'row' }, 'Through bar', range,
      toolButton('Fade in', () => fade(true)), toolButton('Fade out', () => fade(false)));
    const paste = toolButton('Paste', () => preset(copy.slice()));
    paste.disabled = true;
    const jump = toolButton('Play here', () => { stop(); setMode('song'); setSongPos(bar * 16); play(); });
    const overview = toolCanvas('Song volume overview. Tap a bar to edit it.');
    overview.style.height = '52px';
    overview.height = 84;
    dragScope(overview, x => {
      const n = Math.min(total - 1, Math.floor(x * total));
      if (bar !== n) { bar = n; pick.value = n; update(); }
    });
    function plot() {
      const g = overview.getContext('2d'), w = 640 / total;
      g.clearRect(0, 0, 640, 84);
      for (let b = 0; b < total; b++) {
        const data = m.bars?.[b] || m.lane;
        g.fillStyle = b === bar ? '#ffd076' : m.bars?.[b] ? '#ff589a' : '#675983';
        if (b === bar) g.fillRect(b * w, 0, Math.max(2, w - 1), 5);
        const n = w >= 16 ? 16 : 1;
        for (let j = 0; j < n; j++) {
          const v = data ? (n === 1 ? data.reduce((a,x) => a+x,0)/16 : data[j]) : 1;
          g.fillRect(b*w+j*w/n, 82-70*v, Math.max(1,w/n-(j === n-1 ? 1 : 0)), 2+70*v);
        }
      }
    }
    function update() {
      plot();
      for (let j = 0; j < total; j++) pick.options[j + 1].textContent = 'Song bar ' + (j + 1) + (m.bars?.[j] ? ' · custom' : '');
      span.style.display = bar < 0 ? 'none' : 'flex';
      jump.disabled = bar < 0;
      range.min = bar + 1;
      if (+range.value < bar + 1) range.value = bar + 1;
      drawLane();
    }
    function fade(up) {
      if (!range.checkValidity() || !range.value) return toast('Choose an end bar from ' + (bar + 1) + ' to ' + total);
      pushUndo(); m.bars ||= {};
      const steps = (+range.value - bar) * 16;
      for (let b = bar; b < +range.value; b++) {
        m.bars[b] = Array.from({length: 16}, (_, j) => {
          const v = ((b - bar) * 16 + j) / (steps - 1);
          return up ? v : 1 - v;
        });
      }
      markDirty(); update();
    }
    drawLane = () => {
      const data = active();
      const here = Seq.playing && (bar < 0 || (Seq.curMode === 'song' && Math.floor(Seq.cur / 16) === bar));
      c.clearRect(0, 0, 640, 156);
      for (let j = 0; j < 16; j++) {
        const v = data ? data[j] : 1;
        c.fillStyle = here && Seq.cur % 16 === j ? '#ffd076' : !data ? '#45385a' : j % 4 ? '#a880f9' : '#ff589a';
        c.fillRect(j * 40 + 2, 155 - v * 151, 36, 1 + v * 151);
      }
    };
    function write(data) {
      if (bar < 0) m.lane = data;
      else if (data) (m.bars ||= {})[bar] = data;
      else if (m.bars) delete m.bars[bar];
      markDirty();
    }
    dragScope(lane, (x, y, first) => {
      const j = Math.min(15, Math.floor(x * 16)), data = values();
      if (first) { pushUndo(); prior = j; }
      for (let k = Math.min(prior, j); k <= Math.max(prior, j); k++) data[k] = clamp((y - 0.04) / 0.92, 0, 1);
      prior = j; write(data);
      if (first) update(); else { drawLane(); plot(); }
    });
    function preset(data) {
      pushUndo(); write(data);
      if (!data && E) resetLane(E.ins[i]);
      update();
    }
    body.append(eq, toolNote('Draw volume below. Custom bars replace the repeating lane in Song mode.'),
      overview, h('div', { class: 'row' }, pick, jump), lane,
      h('div', { class: 'row' }, toolButton('Pulse', () => preset(Array.from({length:16}, (_, j) => [0.15,0.5,0.85,1][j % 4]))),
        toolButton('Rise', () => preset(Array.from({length:16}, (_, j) => j / 15))),
        toolButton('Clear lane', () => preset(null)),
        toolButton('Copy', () => { copy = values(); paste.disabled = false; }), paste), span);
    update();
  }
  const timer = setInterval(frameLab, 66);
  openSheet('Spectrum & automation', body, () => { clearInterval(timer); if (UI.view === 'mixer') renderMixer(); });
  frameLab();
}

function stemSheet() {
  const mode = UI.mode === 'song' && P.song.clips.length ? 'song' : 'pat', pat = UI.pat;
  const pattern = curPat();
  const steps = mode === 'song' ? songEndStep(P) : pattern.len * Math.max(1, Math.round(64 / pattern.len));
  const seconds = 0.02 + steps * 15 / P.bpm + 2.5 + P.fx.rvSize * 3;
  const status = h('p', { class: 'note', role: 'status' });
  const run = toolButton('Render ZIP', render);
  run.classList.add('primary');
  const list = h('div', { class: 'stemlist' });
  const channels = P.channels.map((ch, i) => {
    const box = h('input', { type: 'checkbox', checked: !ch.mute, onchange: estimate });
    list.append(h('label', {}, box, h('span', { text: ch.name })));
    return { box, i };
  });
  const chosen = () => channels.filter(x => x.box.checked);
  function estimate() {
    const n = chosen().length;
    const size = n * seconds * 44100 * 4 / 1048576;
    run.disabled = !n || size > 3900;
    status.textContent = n + ' selected · ' + seconds.toFixed(1) + ' s each · ' + size.toFixed(1) + ' MiB' +
      (size > 3900 ? ' · Select fewer channels for ZIP.' : size > 90 ? ' · Consider smaller batches on mobile.' : '');
  }
  const select = yes => { for (const { box } of channels) box.checked = yes; estimate(); };
  const controls = h('div', { class: 'row' }, toolButton('All', () => select(true)), toolButton('None', () => select(false)), run);
  const body = h('div', { class: 'col tools' },
    toolNote((mode === 'song' ? 'Song' : 'Pattern · ' + pattern.name) + ' · Stereo WAV, 44.1 kHz / 16-bit. Each channel plays alone through its mixer and master effects. Shared dynamics may sound different in the full mix.'),
    controls, status, list, toolNote('Channel selection overrides mute and solo. Mixer and playlist mutes still apply. Close to cancel after the current render.'));
  openSheet('Export stems', body);
  estimate();
  async function render() {
    const tracks = chosen(), project = deep(P), files = [];
    if (tracks.some(({i}) => project.channels[i].sample && !sampleBuffer(project.channels[i].sample))) {
      status.textContent = 'Load missing samples or deselect their channels.'; return;
    }
    const inputs = body.querySelectorAll('button,input');
    inputs.forEach(el => el.disabled = true);
    stop();
    try {
      for (const { i } of tracks) {
        const ch = project.channels[i];
        project.channels.forEach((x, j) => { x.solo = false; x.mute = i !== j; });
        const label = (files.length + 1) + ' / ' + tracks.length + ' · ' + ch.name;
        status.textContent = label;
        const audio = await renderOffline(project, mode, pat, v => { status.textContent = label + ' · ' + Math.round(v * 100) + '%'; });
        if (!body.isConnected) return;
        const data = new Uint8Array(encodeWav(audio));
        files.push({ name: String(i + 1).padStart(2, '0') + '-' + slug(ch.name) + '.wav',
          data: new Blob([data]), crc: crc32(data) });
      }
      const result = await offerFile(slug(project.name) + '-stems.zip', multiZip(files));
      status.textContent = ['saved','delivered'].includes(result) ? 'ZIP ready · ' + files.length + ' stems' : 'Download incomplete. Try again.';
    } catch (e) {
      status.textContent = 'Render failed. Try a shorter pattern or fewer channels.';
    } finally {
      inputs.forEach(el => el.disabled = false);
    }
  }
}
