/* =====================================================================
   PC EXTRAS: MIDI keyboards, full screen, installing as an app, offline
   ===================================================================== */
const MIDI = { access: null, on: false, sus: false, held: new Set(), names: [], warned: false };
let DESK = null, deskState = 'unavailable', pwaPrompt = null;

const midiStatus = () => (MIDI.names.length ? MIDI.names.join(', ') : 'Waiting for a keyboard');
async function midiConnect(fromClick) {
  if (fromClick) ensureAudio(); // a click is our chance to unlock audio before the first key
  if (MIDI.on) { if (fromClick) { if (!pads) closeSheet(); toast('MIDI: ' + midiStatus()); } return; }
  if (!navigator.requestMIDIAccess) { if (fromClick) toast('This browser has no Web MIDI. Chrome or Edge on a computer has it.', null, 4500); return; }
  try {
    const acc = await navigator.requestMIDIAccess();
    MIDI.access = acc; MIDI.on = true;
    bindMidi();
    acc.onstatechange = bindMidi;
    try { localStorage.setItem('dawg.midi', '1'); } catch (e) {}
    if (fromClick) { if (!pads) closeSheet(); toast(MIDI.names.length ? 'MIDI connected: ' + midiStatus() : 'MIDI is on. Plug in a keyboard and it connects by itself.', null, 4000); }
  } catch (e) {
    if (fromClick) toast(inClaude() ? 'MIDI is blocked in this viewer. Open the studio from its own web page in Chrome or Edge.' : 'The browser blocked MIDI access', null, 5000);
  }
}
function bindMidi() {
  if (!MIDI.access) return;
  const names = [];
  for (const inp of MIDI.access.inputs.values()) {
    inp.onmidimessage = onMidi;
    if (inp.state !== 'disconnected') names.push(inp.name || 'MIDI input');
  }
  const added = names.filter(n => !MIDI.names.includes(n));
  MIDI.names = names;
  if (added.length && UI.booted) toast('MIDI connected: ' + added.join(', '));
}
function onMidi(e) {
  const d = e.data;
  if (!d || d.length < 2) return;
  const cmd = d[0] & 0xf0, note = d[1], vel = d.length > 2 ? d[2] : 0, key = 'midi' + note;
  if (cmd === 0x90 && vel > 0) {
    if ((!AC || AC.state !== 'running') && !MIDI.warned) { MIDI.warned = true; toast('Click or tap anywhere once to turn the sound on'); }
    MIDI.held.delete(key);
    if (pads && pads.midi(key, note, vel / 127)) return;
    noteOn(key, selCh(), note, Math.max(0.05, vel / 127));
  } else if (cmd === 0x80 || cmd === 0x90) {
    if (MIDI.sus) MIDI.held.add(key); else noteOff(key);
  } else if (cmd === 0xb0 && note === 64) { // sustain pedal
    MIDI.sus = vel >= 64;
    if (!MIDI.sus) { for (const k of MIDI.held) noteOff(k); MIDI.held.clear(); }
  } else if (cmd === 0xb0 && (note === 120 || note === 123)) { MIDI.held.clear(); allLiveOff(); }
}
async function midiAuto() { // reconnect on load if MIDI was used before and is still allowed
  try { if (localStorage.getItem('dawg.midi') !== '1' || !navigator.requestMIDIAccess || !navigator.permissions) return; } catch (e) { return; }
  try { const st = await navigator.permissions.query({ name: 'midi' }); if (st.state === 'granted') midiConnect(false); } catch (e) {}
}

function toggleFullscreen() {
  const d = document;
  try {
    if (d.fullscreenElement) { d.exitFullscreen(); return; }
    const r = d.documentElement.requestFullscreen ? d.documentElement.requestFullscreen() : null;
    if (!r) { toast('Full screen is not supported here'); return; }
    r.catch(() => toast('Full screen is blocked in this view. Press F11 in a desktop browser.', null, 4000));
  } catch (e) { toast('Full screen is blocked in this view'); }
}

/* Install: inside Claude's desktop app the page can install itself as a desktop app;
   in Chrome or Edge the web build installs as an offline-capable app. */
function installOffer() {
  if (DESK && DESK.install && deskState === 'available') return { label: 'Install as a desktop app', sub: 'Its own window and icon, through the Claude desktop app', fn: deskInstall };
  if (DESK && DESK.install && deskState === 'installed' && DESK.install.open) return { label: 'Open the desktop app', sub: 'DAWG Studio is installed on this computer', fn: () => { DESK.install.open().catch(() => {}); } };
  if (pwaPrompt) return { label: 'Install as an app', sub: 'Runs in its own window and works offline', fn: pwaInstall };
  return null;
}
async function deskInstall() {
  try {
    const r = await DESK.install.request();
    if (r === 'installed') { deskState = 'installed'; closeSheet(); toast('Installing DAWG Studio as a desktop app'); }
    else if (r === 'failed' || r === 'unavailable') toast('Install is not available right now');
  } catch (e) { toast('Install is not available here'); }
}
async function pwaInstall() {
  const ev = pwaPrompt; pwaPrompt = null; closeSheet();
  if (!ev) return;
  try { ev.prompt(); const c = await ev.userChoice; if (c && c.outcome === 'accepted') toast('Installed. DAWG Studio is with your apps now.'); } catch (e) {}
}
// The favicon drawn at 256 px, used as the desktop app's window and taskbar icon.
function drawAppIcon() {
  return new Promise(res => {
    const link = document.querySelector('link[rel="icon"]');
    if (!link) { res(null); return; }
    const img = new Image();
    img.onload = () => { try { const c = document.createElement('canvas'); c.width = c.height = 256; c.getContext('2d').drawImage(img, 0, 0, 256, 256); res(c.toDataURL('image/png')); } catch (e) { res(null); } };
    img.onerror = () => res(null);
    img.src = link.href;
  });
}
async function extrasInit() {
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); pwaPrompt = e; });
  window.addEventListener('appinstalled', () => { pwaPrompt = null; });
  // the web build ships a manifest and service worker so it keeps working offline
  const secure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if ('serviceWorker' in navigator && secure && document.querySelector('link[rel="manifest"]')) navigator.serviceWorker.register('sw.js').catch(() => {});
  midiAuto();
  const cl = window.claude;
  if (!cl || typeof cl.use !== 'function') return;
  try {
    DESK = await cl.use('desktop');
    if (DESK && DESK.app && DESK.app.dock) { const png = await drawAppIcon(); if (png) DESK.app.dock.setIcon(png).catch(() => {}); }
    if (DESK && DESK.install) deskState = await DESK.install.state();
  } catch (e) { DESK = null; }
}
