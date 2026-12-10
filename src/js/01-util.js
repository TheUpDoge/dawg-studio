'use strict';
/* =====================================================================
   DAWG Studio: shared state and small helpers
   https://github.com/TheUpDoge/dawg-studio  (MIT)
   ===================================================================== */
const VERSION = '0.2.0';
let P = null;        // the project: plain JSON, saved and undone as a whole
let AC = null;       // live AudioContext (made on the first tap)
let E = null;        // live audio engine
let prView = null;   // piano roll canvas view
let songView = null; // playlist canvas view

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

/* h('button', {class, text, onclick, ...attrs}, ...children): tiny DOM builder.
   User-provided strings always go in as text, never as markup. */
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  let val;
  if (props) for (const k in props) {
    const v = props[k];
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'html') e.innerHTML = v; // only ever used with constant icon markup
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k === 'value') val = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'disabled' || k === 'controls') e[k] = !!v;
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    e.append(c instanceof Node ? c : String(c));
  }
  if (val !== undefined) e.value = val;
  return e;
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const uid = () => Math.random().toString(36).slice(2, 10);
const deep = o => JSON.parse(JSON.stringify(o));
const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
const NN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const pcl = m => ((m % 12) + 12) % 12;
const noteName = m => NN[pcl(m)] + (Math.floor(m / 12) - 1);
const isBlack = m => pcl(m) === 1 || pcl(m) === 3 || pcl(m) === 6 || pcl(m) === 8 || pcl(m) === 10;
const debounce = (fn, ms) => { let t = 0; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const COLORS = ['#ff3d8b', '#ffc145', '#5ef2d6', '#8a5cff', '#ff7a3d', '#46e38a', '#4fa3ff', '#ff6bd6', '#c6f04a', '#ff4d5e'];
const TOUCH = (window.matchMedia && matchMedia('(pointer: coarse)').matches) || ('ontouchstart' in window);
const FONT = '"Barlow Semi Condensed", system-ui, -apple-system, "Segoe UI", sans-serif';
const stepDur = () => 60 / P.bpm / 4;

const hexCache = new Map();
function hexA(hex, a) {
  const key = hex + a;
  let s = hexCache.get(key);
  if (!s) { const n = parseInt(hex.slice(1), 16); s = `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`; hexCache.set(key, s); }
  return s;
}
function rr(g, x, y, w, hh, r) {
  r = Math.max(0, Math.min(r, w / 2, hh / 2));
  g.beginPath(); g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + hh, r); g.arcTo(x + w, y + hh, x, y + hh, r);
  g.arcTo(x, y + hh, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
const dbStr = g => (g <= 0.0005 ? '-inf' : (20 * Math.log10(g) >= 0 ? '+' : '') + (20 * Math.log10(g)).toFixed(1));
const panFmt = v => (Math.abs(v) < 0.02 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100));
const pctFmt = v => Math.round(v * 100) + '%';
const fmtDur = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
function fmtVal(p, v) {
  if (p.fmt) return p.fmt(v);
  switch (p.unit) {
    case 'Hz': return v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 1 : 2) + ' kHz' : Math.round(v) + ' Hz';
    case 's': return v < 1 ? Math.round(v * 1000) + ' ms' : v.toFixed(2) + ' s';
    case 'st': return (v > 0 ? '+' : '') + Math.round(v) + ' st';
    case 'ct': return Math.round(v) + ' ct';
    case 'dB': return (v > 0 ? '+' : '') + v.toFixed(1) + ' dB';
    case '%': return pctFmt(v);
  }
  return p.step >= 1 ? String(Math.round(v)) : v.toFixed(2);
}
const slug = s => String(s || 'song').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'song';
function abToB64(ab) {
  const u = new Uint8Array(ab); let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64ToAb(b64) {
  const s = atob(b64), u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u.buffer;
}

const svg = (d, s = 20) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  play: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M7 4.6v14.8L19.4 12z" fill="currentColor"/></svg>',
  stop: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2.5" fill="currentColor"/></svg>',
  metro: svg('<path d="M9 3h6l4 18H5z"/><path d="M12 16l5-9"/><path d="M8.5 16h7"/>'),
  rec: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="6.5" fill="currentColor"/></svg>',
  undo: svg('<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 010 10h-4"/>'),
  menu: svg('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  piano: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8.5 4v9M15.5 4v9M12 13v7M8.5 13v7M15.5 13v7"/>', 19),
  open: svg('<path d="M4 7a2 2 0 012-2h4l2 2h6a2 2 0 012 2v8a2 2 0 01-2 2H6a2 2 0 01-2-2z"/>'),
  save: svg('<path d="M12 4v11M7 10l5 5 5-5"/><path d="M5 20h14"/>'),
  wave: svg('<path d="M3 12h2l2-6 3 12 3-9 2 5 2-2h4"/>'),
  copy: svg('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>'),
  paste: svg('<path d="M9 4h6v3H9z"/><path d="M9 5H7a2 2 0 00-2 2v11a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2"/>'),
  star: svg('<path d="M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.5 6.7 19.4l1.2-6L3.4 9.3l6-.7z"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  redo: svg('<path d="M15 14l5-5-5-5"/><path d="M20 9H9a5 5 0 000 10h4"/>'),
  help: svg('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 114 2c-1 .7-1.5 1.2-1.5 2.5"/><path d="M12 17h.01"/>'),
  full: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  unfull: svg('<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>'),
  midi: svg('<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 6v7M11 6v7M15 6v7M19 6v7"/>'),
  install: svg('<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 7v6M9 10.5l3 3 3-3M8 21h8"/>'),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>')
};
