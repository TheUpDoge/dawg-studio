/* =====================================================================
   CANVAS EDITORS: piano roll and song playlist
   A viewport-sized canvas sticks inside a big scrolling spacer, so native
   scrolling (one finger, wheel, trackpad) just works and only what is
   visible gets drawn.
   ===================================================================== */
class CanvasView {
  constructor(sc, draw) {
    this.sc = sc; this.draw = draw;
    this.sp = h('div', { class: 'sp' }); this.cv = h('canvas', { class: 'cv' });
    this.sp.append(this.cv); sc.append(this.sp);
    this.w = 0; this.h = 0; this.dpr = 1; this.raf = 0;
    sc.addEventListener('scroll', () => this.req(), { passive: true });
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(sc);
  }
  setSize(W, H) { this.sp.style.width = Math.ceil(W) + 'px'; this.sp.style.height = Math.ceil(H) + 'px'; }
  resize() {
    const w = this.sc.clientWidth, hh = this.sc.clientHeight;
    if (!w || !hh) { this.w = 0; return; }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (w !== this.w || hh !== this.h || dpr !== this.dpr) {
      this.w = w; this.h = hh; this.dpr = dpr;
      this.cv.width = Math.round(w * dpr); this.cv.height = Math.round(hh * dpr);
      this.cv.style.width = w + 'px'; this.cv.style.height = hh + 'px';
    }
    this.req();
  }
  req() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); }); }
  paint() {
    if (!this.w) { this.resize(); if (!this.w) return; }
    const g = this.cv.getContext('2d');
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.draw(g, this.w, this.h, this.sc.scrollLeft, this.sc.scrollTop);
  }
  pt(e) { const r = this.cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
}

/* Gestures shared by both editors.
   Mouse: click empty = create (drag to place it), click a thing = select it, drag = move (all selected),
          drag its end = resize, Ctrl/Shift-drag on empty = box select, right-click or right-drag = delete.
   Touch: tap empty = create, tap a thing = delete, hold then drag = move/resize, swipe = scroll. */
function bindGestures(view, H) {
  const cv = view.cv;
  let G = null;
  const mods = e => ({ shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey });
  const finish = (e, cancelled) => {
    if (!G || e.pointerId !== G.id) return;
    clearTimeout(G.timer);
    const g = G; G = null;
    if (g.active) H.dragEnd();
    else if (!cancelled && !g.moved) H.tap(g.info, g.p0, g.touch, g.mods);
  };
  cv.addEventListener('pointerdown', e => {
    if (G) return;
    UI.lastPT = e.pointerType;
    const p = view.pt(e), touch = e.pointerType !== 'mouse', m = mods(e);
    if (H.immediate && H.immediate(p, e, touch)) return;
    if (!touch && e.button === 2) { if (H.erase) startErase(view, H, e, p); return; }
    if (!touch && e.button !== 0) return;
    G = { id: e.pointerId, touch, x0: e.clientX, y0: e.clientY, p0: p, moved: false, active: false, info: H.hit(p, touch), timer: 0, mods: m };
    if (!touch) {
      e.preventDefault();
      try { cv.setPointerCapture(e.pointerId); } catch (er) {}
      if (!G.info.target) G.active = !!H.dragStart(G.info, p, 'create', m);
    } else {
      const g0 = G;
      g0.timer = setTimeout(() => {
        if (G !== g0 || g0.moved) return;
        g0.active = !!H.dragStart(g0.info, g0.p0, 'hold', g0.mods);
        if (g0.active && navigator.vibrate) { try { navigator.vibrate(12); } catch (er) {} }
      }, 320);
    }
  });
  cv.addEventListener('pointermove', e => {
    if (!G) { if (e.pointerType === 'mouse' && H.hover) H.hover(view.pt(e)); return; }
    if (e.pointerId !== G.id) return;
    const d = Math.hypot(e.clientX - G.x0, e.clientY - G.y0);
    if (!G.touch) {
      if (!G.moved && d > 4) { G.moved = true; if (!G.active && G.info.target) G.active = !!H.dragStart(G.info, G.p0, 'grab', G.mods); }
      if (G.active && G.moved) H.dragMove(view.pt(e));
    } else {
      if (!G.active) { if (d > 10) { G.moved = true; clearTimeout(G.timer); } return; }
      G.moved = true; H.dragMove(view.pt(e));
    }
  });
  cv.addEventListener('pointerup', e => finish(e, false));
  cv.addEventListener('pointercancel', e => finish(e, true));
  cv.addEventListener('pointerleave', () => { if (!G && H.leave) H.leave(); });
  cv.addEventListener('touchmove', e => { if (G && G.active) e.preventDefault(); }, { passive: false });
  cv.addEventListener('contextmenu', e => e.preventDefault());
}
// Right-button erase: delete whatever the pointer passes over until the button comes up.
function startErase(view, H, e, p) {
  pushUndo();
  H.erase(p);
  const mv = ev => { if (ev.pointerId === e.pointerId) H.erase(view.pt(ev)); };
  const up = ev => {
    if (ev.pointerId !== e.pointerId) return;
    window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up);
    markDirty();
  };
  window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
}
// Ctrl+wheel (and trackpad pinch) zooms around the pointer.
function bindWheelZoom(view, zoom) {
  view.cv.addEventListener('wheel', e => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    zoom(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025)), view.pt(e), e.shiftKey);
  }, { passive: false });
}
function emptyHint(g, text, x, y, w, hh) {
  if (w < 120 || hh < 60) return;
  g.font = '600 15px ' + FONT; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = '#8a7d9e'; g.fillText(text, x + w / 2, y + hh / 2, w - 24);
  g.textAlign = 'left';
}

/* ---------- piano roll ---------- */
const PR = { sw: TOUCH ? 26 : 24, rh: TOUCH ? 20 : 17, KW: 50, RH: 24, VH: 56, LO: 24, HI: 108, snap: 1, len: 1, drag: null, keys: new Map(), centerKey: '', selKey: '', sel: new Set(), clip: null, hover: null };
const snapFloor = x => Math.floor(x / PR.snap + 1e-6) * PR.snap;
const snapRound = x => Math.round(x / PR.snap) * PR.snap;
const snapCeil = x => Math.ceil(x / PR.snap - 1e-6) * PR.snap;
function prLayout() {
  if (!prView) return;
  const pat = curPat(), key = UI.sel + '|' + UI.pat;
  if (key !== PR.selKey) { PR.selKey = key; PR.sel.clear(); } // a selection belongs to one channel in one pattern
  prView.setSize(PR.KW + pat.len * PR.sw + PR.sw * 2, PR.RH + (PR.HI - PR.LO + 1) * PR.rh + PR.VH);
  if (key !== PR.centerKey && prView.sc.clientHeight) { PR.centerKey = key; centerPR(); }
  prView.req();
}
function centerPR() {
  const ch = selCh(), pat = curPat(), notes = (ch && pat.notes[ch.id]) || [];
  let c = ch ? ch.root : 60;
  if (notes.length) c = Math.round(notes.reduce((a, n) => a + n.p, 0) / notes.length);
  const sc = prView.sc;
  sc.scrollTop = Math.max(0, PR.RH + (PR.HI - c) * PR.rh - (sc.clientHeight - PR.RH - PR.VH) / 2);
  sc.scrollLeft = 0;
}
function prZoom(f, p, vertical) {
  const sc = prView.sc;
  if (vertical) {
    const ay = p ? clamp(p.y, PR.RH, prView.h - PR.VH) : PR.RH + (sc.clientHeight - PR.RH - PR.VH) / 2;
    const row = (sc.scrollTop + ay - PR.RH) / PR.rh;
    PR.rh = clamp(PR.rh * f, 11, 36); prLayout();
    sc.scrollTop = Math.max(0, row * PR.rh - (ay - PR.RH));
    return;
  }
  const ax = p ? Math.max(PR.KW, p.x) : PR.KW + (sc.clientWidth - PR.KW) / 2;
  const at = (sc.scrollLeft + ax - PR.KW) / PR.sw;
  PR.sw = clamp(PR.sw * f, 8, 96); prLayout();
  sc.scrollLeft = Math.max(0, at * PR.sw - (ax - PR.KW));
}
function prZone(p) {
  if (p.y < PR.RH) return 'ruler';
  if (p.y >= prView.h - PR.VH) return p.x < PR.KW ? 'none' : 'lane';
  return p.x < PR.KW ? 'keys' : 'grid';
}
function prCoords(p) {
  const sc = prView.sc;
  return { step: (p.x - PR.KW + sc.scrollLeft) / PR.sw, pitch: PR.HI - Math.floor((p.y - PR.RH + sc.scrollTop) / PR.rh) };
}
const prContent = p => ({ x: p.x - PR.KW + prView.sc.scrollLeft, y: p.y - PR.RH + prView.sc.scrollTop });
function prHit(p, touch) {
  const zone = prZone(p), info = { zone, target: null };
  if (zone !== 'grid') return info;
  const c = prCoords(p); info.step = c.step; info.pitch = c.pitch;
  const ch = selCh(); if (!ch) return info;
  const arr = curPat().notes[ch.id] || [];
  for (let i = arr.length - 1; i >= 0; i--) {
    const n = arr[i];
    if (n.p === c.pitch && c.step >= n.s && c.step < n.s + n.l) {
      info.target = n;
      const wpx = n.l * PR.sw, fromEnd = (n.s + n.l - c.step) * PR.sw;
      info.edge = touch ? wpx >= 20 && fromEnd < Math.min(18, wpx * 0.45) : wpx >= 12 && fromEnd < 8;
      break;
    }
  }
  return info;
}
function prSetVel(p) {
  const ch = selCh(), arr = ch && curPat().notes[ch.id];
  if (!arr) return;
  const cx = p.x - PR.KW + prView.sc.scrollLeft, ly = prView.h - PR.VH;
  const v = clamp(1 - (p.y - ly - 8) / (PR.VH - 16), 0.05, 1);
  let best = null, bd = 1e9;
  for (const n of arr) { const d = Math.abs(n.s * PR.sw + 1.5 - cx); if (d < bd) { bd = d; best = n; } }
  if (!best || bd > Math.max(8, PR.sw * 0.5)) return;
  // with a selection, the lane edits the selected notes in that column only
  for (const n of arr) if (Math.abs(n.s - best.s) < 1e-6 && (!PR.sel.size || PR.sel.has(n) || !PR.sel.has(best))) n.v = v;
  prView.req();
}
function addNote(pat, ch, n) { (pat.notes[ch.id] || (pat.notes[ch.id] = [])).push(n); }
function removeNote(pat, ch, n) { const a = pat.notes[ch.id]; if (!a) return; const i = a.indexOf(n); if (i >= 0) a.splice(i, 1); if (!a.length) delete pat.notes[ch.id]; }
const newNoteAt = (info, pat) => ({ s: clamp(snapFloor(info.step), 0, Math.max(0, pat.len - PR.snap)), l: PR.len, p: clamp(info.pitch, PR.LO, PR.HI), v: 0.8 });
// Adds notes, growing the pattern (up to 4 bars) when they run past its end.
function placeNotes(pat, ch, notes) {
  let maxS = 0;
  for (const n of notes) { n.s = clamp(n.s, 0, 63.75); maxS = Math.max(maxS, n.s); addNote(pat, ch, n); }
  if (maxS >= pat.len) { pat.len = Math.min(64, Math.ceil((maxS + 0.001) / 16) * 16); prLayout(); toast('Pattern grew to ' + pat.len / 16 + ' bars'); }
}
function prMarquee(d) {
  const ch = selCh(), arr = ch ? curPat().notes[ch.id] || [] : [];
  const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1), y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
  const s = new Set(d.base);
  for (const n of arr) { const nx = n.s * PR.sw, ny = (PR.HI - n.p) * PR.rh; if (nx < x1 && nx + n.l * PR.sw > x0 && ny < y1 && ny + PR.rh > y0) s.add(n); }
  PR.sel = s;
}
const prH = {
  immediate(p, e, touch) {
    const z = prZone(p);
    if (z === 'keys') {
      const ch = selCh(); if (!ch) return true;
      const key = 'prk' + e.pointerId;
      noteOn(key, ch, clamp(prCoords(p).pitch, PR.LO, PR.HI));
      const off = ev => {
        if (ev.pointerId !== e.pointerId) return;
        noteOff(key);
        window.removeEventListener('pointerup', off); window.removeEventListener('pointercancel', off);
      };
      window.addEventListener('pointerup', off); window.addEventListener('pointercancel', off);
      return true;
    }
    if (z === 'lane' && !touch) {
      if (e.button !== 0) return true;
      pushUndo(); prSetVel(p);
      const mv = ev => prSetVel(prView.pt(ev));
      const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); markDirty(); };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
      return true;
    }
    return z === 'ruler' || z === 'none';
  },
  hit: prHit,
  tap(info, p, touch, m) {
    const ch = selCh(), pat = curPat();
    if (!ch) return;
    if (info.zone === 'lane') { pushUndo(); prSetVel(p); markDirty(); return; }
    if (info.zone !== 'grid') return;
    const n = info.target;
    if (n && touch) { pushUndo(); removeNote(pat, ch, n); PR.sel.delete(n); markDirty(); }
    else if (n) {
      if (m && (m.shift || m.ctrl)) { if (PR.sel.has(n)) PR.sel.delete(n); else PR.sel.add(n); }
      else PR.sel = new Set([n]);
      blip(ch, n.p, Math.min(0.4, n.l * stepDur()));
    } else {
      pushUndo();
      const nn = newNoteAt(info, pat);
      addNote(pat, ch, nn); PR.sel.clear(); blip(ch, nn.p, Math.min(0.5, nn.l * stepDur()));
      markDirty();
    }
    prView.req();
  },
  dragStart(info, p, kind, m) {
    if (info.zone !== 'grid') return false;
    const ch = selCh(), pat = curPat();
    if (!ch) return false;
    const touch = kind === 'hold';
    if (!info.target && kind === 'create' && m && (m.ctrl || m.shift)) {
      const c = prContent(p);
      PR.drag = { mode: 'marquee', x0: c.x, y0: c.y, x1: c.x, y1: c.y, base: m.shift ? new Set(PR.sel) : new Set() };
      if (!m.shift) PR.sel.clear();
      prView.req();
      return true;
    }
    pushUndo();
    if (!info.target) {
      const n = newNoteAt(info, pat);
      addNote(pat, ch, n); blip(ch, n.p, Math.min(0.4, n.l * stepDur()));
      if (!touch) PR.sel = new Set([n]);
      PR.drag = { mode: kind === 'create' ? 'move' : 'draw', lead: n, lastP: n.p, items: [{ n, o: { s: n.s, l: n.l, p: n.p } }], gs: info.step, gp: info.pitch };
    } else {
      const n = info.target;
      let group = [n];
      if (!touch && PR.sel.has(n)) group = Array.from(PR.sel);
      else if (!touch) PR.sel = new Set([n]);
      PR.drag = { mode: info.edge ? 'resize' : 'move', lead: n, lastP: n.p, items: group.map(x => ({ n: x, o: { s: x.s, l: x.l, p: x.p } })), gs: info.step, gp: info.pitch };
      if (PR.drag.mode === 'move') blip(ch, n.p, 0.2);
    }
    prView.req();
    return true;
  },
  dragMove(p) {
    const d = PR.drag; if (!d) return;
    if (d.mode === 'marquee') { const c = prContent(p); d.x1 = c.x; d.y1 = c.y; prMarquee(d); prView.req(); return; }
    const pat = curPat(), ch = selCh(), c = prCoords(p);
    if (d.mode === 'move') {
      let minS = Infinity, maxS = -Infinity, minP = 999, maxP = -999;
      for (const it of d.items) { minS = Math.min(minS, it.o.s); maxS = Math.max(maxS, it.o.s); minP = Math.min(minP, it.o.p); maxP = Math.max(maxP, it.o.p); }
      const ds = clamp(snapRound(c.step - d.gs), -minS, Math.max(-minS, pat.len - PR.snap - maxS));
      const dp = clamp(c.pitch - d.gp, PR.LO - minP, PR.HI - maxP);
      for (const it of d.items) { it.n.s = it.o.s + ds; it.n.p = it.o.p + dp; }
      if (d.lead.p !== d.lastP) { d.lastP = d.lead.p; if (ch) blip(ch, d.lead.p, 0.15); }
    } else if (d.mode === 'resize') {
      const dl = snapRound(c.step - d.gs);
      for (const it of d.items) it.n.l = clamp(it.o.l + dl, PR.snap, 64);
    } else d.lead.l = clamp(snapCeil(c.step) - d.lead.s, PR.snap, 64);
    prView.req();
  },
  dragEnd() {
    const d = PR.drag; PR.drag = null;
    if (d && (d.mode === 'resize' || d.mode === 'draw')) PR.len = d.lead.l;
    if (d && d.mode !== 'marquee') markDirty();
    prView.req();
  },
  erase(p) {
    const info = prHit(p, false);
    if (info.target) { removeNote(curPat(), selCh(), info.target); PR.sel.delete(info.target); prView.req(); }
  },
  hover(p) {
    const i = prHit(p, false);
    prView.cv.style.cursor = i.zone === 'keys' ? 'pointer' : i.zone === 'lane' ? 'ns-resize' : i.target ? (i.edge ? 'ew-resize' : 'grab') : i.zone === 'grid' ? 'crosshair' : 'default';
    const hp = i.zone === 'grid' || i.zone === 'keys' ? prCoords(p).pitch : null;
    if (hp !== PR.hover) { PR.hover = hp; prView.req(); }
  },
  leave() { if (PR.hover != null) { PR.hover = null; prView.req(); } }
};
// Keyboard editing in the piano roll (desktop). Returns true when the key was used.
function prKey(e, k, mod) {
  const ch = selCh(), pat = curPat();
  if (!ch) return false;
  const arr = pat.notes[ch.id] || [], sel = arr.filter(n => PR.sel.has(n)), plural = n => n + ' note' + (n === 1 ? '' : 's');
  if (mod && k === 'a') { PR.sel = new Set(arr); prView.req(); return true; }
  if (mod && (k === 'c' || k === 'x')) {
    if (!sel.length) return true;
    PR.clip = sel.map(n => ({ s: n.s, l: n.l, p: n.p, v: n.v }));
    if (k === 'x') { pushUndo(); for (const n of sel) removeNote(pat, ch, n); PR.sel.clear(); markDirty(); prView.req(); }
    toast((k === 'x' ? 'Cut ' : 'Copied ') + plural(sel.length));
    return true;
  }
  if (mod && k === 'v') {
    if (!PR.clip || !PR.clip.length) { toast('Copy some notes first (Ctrl+C)'); return true; }
    pushUndo();
    const added = PR.clip.map(n => Object.assign({}, n));
    placeNotes(pat, ch, added); PR.sel = new Set(added);
    markDirty(); prView.req(); toast('Pasted ' + plural(added.length));
    return true;
  }
  if (mod && (k === 'd' || k === 'b')) {
    if (!sel.length) return true;
    pushUndo();
    const minS = Math.min(...sel.map(n => n.s)), span = Math.max(...sel.map(n => n.s + n.l)) - minS;
    const q = span >= 4 ? 4 : PR.snap, shift = Math.max(PR.snap, Math.ceil(span / q - 1e-6) * q);
    const added = sel.map(n => ({ s: n.s + shift, l: n.l, p: n.p, v: n.v })).filter(n => n.s < 64);
    placeNotes(pat, ch, added); PR.sel = new Set(added);
    markDirty(); prView.req();
    return true;
  }
  if (mod) return false;
  if (k === 'delete' || k === 'backspace') {
    if (!sel.length) return false;
    pushUndo(); for (const n of sel) removeNote(pat, ch, n); PR.sel.clear();
    markDirty(); prView.req();
    return true;
  }
  const dir = { arrowup: [0, 1], arrowdown: [0, -1], arrowleft: [-1, 0], arrowright: [1, 0] }[k];
  if (dir && sel.length) {
    pushUndo('nudge');
    if (dir[1]) {
      const d = dir[1] * (e.shiftKey ? 12 : 1);
      if (sel.every(n => n.p + d >= PR.LO && n.p + d <= PR.HI)) { for (const n of sel) n.p += d; blip(ch, sel[0].p, 0.2); }
    } else {
      const d = dir[0] * (e.shiftKey ? 4 : PR.snap);
      if (sel.every(n => n.s + d >= 0 && n.s + d <= pat.len - PR.snap)) for (const n of sel) n.s += d;
    }
    markDirty(); prView.req();
    return true;
  }
  return false;
}
function drawPR(g, w, hh, sx, sy) {
  const pat = curPat(), ch = selCh(), { sw, rh, KW, RH, VH, HI, LO } = PR, gb = hh - VH;
  g.fillStyle = '#120d19'; g.fillRect(0, 0, w, hh);
  const r0 = Math.max(0, Math.floor(sy / rh)), r1 = Math.min(HI - LO, Math.ceil((sy + gb - RH) / rh));
  for (let r = r0; r <= r1; r++) {
    const p = HI - r, y = RH + r * rh - sy;
    g.fillStyle = p === PR.hover ? '#2a2238' : isBlack(p) ? '#150f1d' : '#1c1626'; g.fillRect(KW, y, w - KW, rh);
    g.fillStyle = pcl(p) === 0 ? '#41345a' : '#231c2d'; g.fillRect(KW, y + rh - 1, w - KW, 1);
  }
  const s0 = Math.max(0, Math.floor(sx / sw)), s1 = Math.min(pat.len + 2, Math.ceil((sx + w) / sw));
  for (let s = s0; s <= s1; s++) {
    const x = Math.round(KW + s * sw - sx);
    if (x < KW) continue;
    if (sw < 12 && s % 4) continue;
    g.fillStyle = s % 16 === 0 ? '#5d4c78' : s % 4 === 0 ? '#3b3050' : '#261f32';
    g.fillRect(x, RH, 1, gb - RH);
  }
  const xe = KW + pat.len * sw - sx;
  if (xe < w) { g.fillStyle = 'rgba(8,6,12,.62)'; g.fillRect(Math.max(KW, xe), RH, w, gb - RH); }
  // ghost notes: other melodic channels in this pattern, faintly, to write against
  for (const c of P.channels) {
    if (c === ch || !pat.notes[c.id] || isStepMode(pat, c)) continue;
    g.fillStyle = hexA(c.color, 0.16);
    for (const n of pat.notes[c.id]) {
      const x = KW + n.s * sw - sx, y = RH + (HI - n.p) * rh - sy, nw = Math.max(3, n.l * sw - 1);
      if (x > w || x + nw < KW || y > gb || y + rh < RH) continue;
      g.fillRect(x + 0.5, y + 2, nw - 1, rh - 4);
    }
  }
  const notes = ch ? pat.notes[ch.id] || [] : [];
  g.textBaseline = 'middle'; g.font = '700 13px ' + FONT;
  for (const n of notes) {
    const x = KW + n.s * sw - sx, y = RH + (HI - n.p) * rh - sy, nw = Math.max(4, n.l * sw - 1);
    if (x > w || x + nw < KW || y > gb || y + rh < RH) continue;
    g.globalAlpha = 0.5 + n.v * 0.5; g.fillStyle = ch.color;
    rr(g, x + 0.5, y + 1, nw - 1, rh - 2, 3); g.fill();
    g.globalAlpha = 1;
    g.fillStyle = 'rgba(0,0,0,.3)'; g.fillRect(x + nw - 5, y + 4, 2, rh - 8);
    if (PR.sel.has(n)) { g.strokeStyle = '#ffffff'; g.lineWidth = 2; rr(g, x + 1, y + 1.5, nw - 2, rh - 3, 3); g.stroke(); }
    if (nw > 34 && rh >= 15) { g.fillStyle = 'rgba(14,9,20,.85)'; g.fillText(noteName(n.p), x + 5, y + rh / 2 + 1); }
  }
  if (!notes.length && ch) emptyHint(g, (TOUCH ? 'Tap' : 'Click') + ' the grid to draw ' + ch.name + ' notes', KW, RH, w - KW, gb - RH);
  const d = PR.drag;
  if (d && d.mode === 'marquee') {
    const x = KW + Math.min(d.x0, d.x1) - sx, y = RH + Math.min(d.y0, d.y1) - sy, mw = Math.abs(d.x1 - d.x0), mh = Math.abs(d.y1 - d.y0);
    g.fillStyle = 'rgba(94,242,214,.12)'; g.fillRect(x, y, mw, mh);
    g.strokeStyle = '#5ef2d6'; g.lineWidth = 1; g.setLineDash([4, 3]); g.strokeRect(x + 0.5, y + 0.5, mw, mh); g.setLineDash([]);
  }
  const ph = patLocalPos();
  if (ph != null) { const x = KW + ph * sw - sx; if (x >= KW && x <= w) { g.fillStyle = '#ffffffd0'; g.fillRect(x, RH, 2, gb - RH); } }
  // velocity lane
  g.fillStyle = '#0e0a14'; g.fillRect(0, gb, w, VH); g.fillStyle = '#3b3050'; g.fillRect(0, gb, w, 1);
  if (ch) for (const n of notes) {
    const x = KW + n.s * sw - sx; if (x < KW - 4 || x > w) continue;
    const lh = n.v * (VH - 16), top = gb + VH - 8 - lh;
    g.fillStyle = PR.sel.has(n) ? '#ffffff' : ch.color; g.fillRect(x, top, 3, lh);
    g.beginPath(); g.arc(x + 1.5, top, 4, 0, Math.PI * 2); g.fill();
  }
  g.fillStyle = '#0e0a14'; g.fillRect(0, gb + 1, KW, VH - 1);
  g.fillStyle = '#8a7d9e'; g.font = '600 13px ' + FONT; g.fillText('Vel', 12, gb + VH / 2);
  // ruler
  g.fillStyle = '#1b1622'; g.fillRect(0, 0, w, RH); g.fillStyle = '#3a3049'; g.fillRect(0, RH - 1, w, 1);
  g.font = '700 13px ' + FONT;
  for (let s = Math.floor(s0 / 4) * 4; s <= s1; s += 4) {
    const x = Math.round(KW + s * sw - sx); if (x < KW) continue;
    if (s % 16 === 0) { g.fillStyle = '#f3ecfb'; g.fillRect(x, 5, 1, RH - 6); g.fillText(String(s / 16 + 1), x + 5, RH / 2); }
    else if (sw >= 10) { g.fillStyle = '#5d4c78'; g.fillRect(x, RH - 8, 1, 7); }
  }
  if (ph != null) { const x = KW + ph * sw - sx; if (x >= KW) { g.fillStyle = '#5ef2d6'; g.fillRect(x - 1, 0, 3, RH - 1); } }
  // keyboard
  g.fillStyle = '#0e0a14'; g.fillRect(0, RH, KW, gb - RH);
  const pressed = new Set(PR.keys.values()), kcol = ch ? ch.color : '#ffffff';
  g.font = '700 12px ' + FONT;
  for (let r = r0; r <= r1; r++) {
    const p = HI - r, y = RH + r * rh - sy, on = pressed.has(p);
    if (y + rh < RH || y > gb) continue;
    g.fillStyle = on ? kcol : p === PR.hover ? '#d9cdec' : '#efe8f7'; g.fillRect(0, y, KW - 1, rh - 1);
    if (isBlack(p) && !on) { g.fillStyle = p === PR.hover ? '#3b3050' : '#251d2f'; g.fillRect(0, y, Math.round(KW * 0.6), rh - 1); }
    if (pcl(p) === 0) { g.fillStyle = '#3b3050'; g.fillText(noteName(p), KW - 24, y + rh / 2); }
  }
  g.fillStyle = '#1b1622'; g.fillRect(0, 0, KW, RH);
  g.fillStyle = '#3a3049'; g.fillRect(0, RH - 1, KW, 1);
}

/* ---------- song playlist ---------- */
const SV = { bw: TOUCH ? 52 : 60, rh: TOUCH ? 50 : 46, HW: 96, RH: 26, drag: null, sel: null };
function songLayout() {
  if (!songView) return;
  let e = 0; for (const c of P.song.clips) e = Math.max(e, c.start + c.len);
  songView.setSize(SV.HW + Math.max(32, e + 8) * SV.bw, SV.RH + P.song.tracks.length * SV.rh + 12);
  songView.req();
}
function songZoom(f, p) {
  const sc = songView.sc, ax = p ? Math.max(SV.HW, p.x) : SV.HW + (sc.clientWidth - SV.HW) / 2;
  const at = (sc.scrollLeft + ax - SV.HW) / SV.bw;
  SV.bw = clamp(SV.bw * f, 16, 200); songLayout();
  sc.scrollLeft = Math.max(0, at * SV.bw - (ax - SV.HW));
}
function svZone(p) { if (p.y < SV.RH) return p.x < SV.HW ? 'none' : 'ruler'; return p.x < SV.HW ? 'header' : 'grid'; }
function svCoords(p) { const sc = songView.sc; return { bar: (p.x - SV.HW + sc.scrollLeft) / SV.bw, track: Math.floor((p.y - SV.RH + sc.scrollTop) / SV.rh) }; }
function svHit(p, touch) {
  const info = { zone: svZone(p), target: null }, c = svCoords(p);
  info.bar = c.bar; info.track = c.track;
  if ((info.zone === 'grid' || info.zone === 'header') && (c.track < 0 || c.track >= P.song.tracks.length)) { info.zone = 'none'; return info; }
  if (info.zone !== 'grid') return info;
  for (let i = P.song.clips.length - 1; i >= 0; i--) {
    const cl = P.song.clips[i];
    if (cl.track === c.track && c.bar >= cl.start && c.bar < cl.start + cl.len) {
      info.target = cl;
      const wpx = cl.len * SV.bw, fromEnd = (cl.start + cl.len - c.bar) * SV.bw;
      info.edge = touch ? wpx >= 30 && fromEnd < Math.min(20, wpx * 0.4) : wpx >= 20 && fromEnd < 9;
      break;
    }
  }
  return info;
}
function removeClip(cl) { const i = P.song.clips.indexOf(cl); if (i >= 0) P.song.clips.splice(i, 1); if (SV.sel === cl) SV.sel = null; }
const svH = {
  hit: svHit,
  tap(info, p, touch) {
    if (info.zone === 'ruler') { setSongPos(Math.max(0, Math.floor(info.bar)) * 16); return; }
    if (info.zone === 'header') {
      const t = P.song.tracks[info.track]; if (!t) return;
      if (p.x > SV.HW - 32) { pushUndo(); t.mute = !t.mute; markDirty(); songView.req(); }
      else openTrack(info.track);
      return;
    }
    if (info.zone !== 'grid') return;
    if (info.target && touch) { pushUndo(); removeClip(info.target); toast('Clip removed', { label: 'Undo', fn: undo }, 3000); markDirty(); songLayout(); return; }
    if (info.target) { SV.sel = info.target; if (info.target.pat !== UI.pat) selectPattern(info.target.pat); songView.req(); return; }
    pushUndo();
    const pat = curPat(), cl = { id: uid(), pat: pat.id, track: info.track, start: Math.max(0, Math.floor(info.bar)), len: patBars(pat) };
    P.song.clips.push(cl); SV.sel = cl;
    markDirty(); songLayout();
  },
  dragStart(info, p, kind) {
    if (info.zone !== 'grid') return false;
    pushUndo();
    if (!info.target) {
      const pat = curPat(), cl = { id: uid(), pat: pat.id, track: info.track, start: Math.max(0, Math.floor(info.bar)), len: patBars(pat) };
      P.song.clips.push(cl); SV.sel = cl;
      SV.drag = { cl, mode: kind === 'create' ? 'move' : 'draw', gb: info.bar, gt: info.track, o: Object.assign({}, cl) };
    } else {
      const cl = info.target; SV.sel = cl;
      SV.drag = { cl, mode: info.edge ? 'resize' : 'move', gb: info.bar, gt: info.track, o: Object.assign({}, cl) };
      if (cl.pat !== UI.pat) selectPattern(cl.pat);
    }
    songView.req();
    return true;
  },
  dragMove(p) {
    const d = SV.drag; if (!d) return;
    const c = svCoords(p), cl = d.cl;
    if (d.mode === 'move') { cl.start = Math.max(0, d.o.start + Math.round(c.bar - d.gb)); cl.track = clamp(d.o.track + (c.track - d.gt), 0, P.song.tracks.length - 1); }
    else if (d.mode === 'resize') cl.len = clamp(d.o.len + Math.round(c.bar - d.gb), 1, 256);
    else cl.len = clamp(Math.ceil(c.bar - 1e-6) - cl.start, 1, 256);
    songView.req();
  },
  dragEnd() { SV.drag = null; markDirty(); songLayout(); },
  erase(p) { const i = svHit(p, false); if (i.target) { removeClip(i.target); songView.req(); } },
  hover(p) {
    const i = svHit(p, false);
    songView.cv.style.cursor = i.target ? (i.edge ? 'ew-resize' : 'grab') : i.zone === 'grid' ? 'copy' : i.zone === 'none' ? 'default' : 'pointer';
  }
};
function songKey(e, k, mod) {
  const cl = SV.sel && P.song.clips.includes(SV.sel) ? SV.sel : null;
  if (!cl) return false;
  if (mod && (k === 'd' || k === 'b')) {
    pushUndo();
    const c2 = Object.assign({}, cl, { id: uid(), start: cl.start + cl.len });
    P.song.clips.push(c2); SV.sel = c2; markDirty(); songLayout();
    return true;
  }
  if (mod) return false;
  if (k === 'delete' || k === 'backspace') { pushUndo(); removeClip(cl); markDirty(); songLayout(); return true; }
  const dir = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[k];
  if (dir) { pushUndo('clipnudge'); cl.start = Math.max(0, cl.start + dir[0]); cl.track = clamp(cl.track + dir[1], 0, P.song.tracks.length - 1); markDirty(); songLayout(); return true; }
  return false;
}
function patLook(pat, cache) {
  let L = cache.get(pat.id);
  if (L) return L;
  const chans = P.channels.filter(c => pat.notes[c.id] && pat.notes[c.id].length);
  if (chans.some(c => !isStepMode(pat, c))) {
    let lo = 127, hi = 0;
    for (const c of chans) for (const n of pat.notes[c.id]) { if (n.p < lo) lo = n.p; if (n.p > hi) hi = n.p; }
    L = { chans, lo, hi };
  } else L = { chans, lanes: chans.map(c => c.id) };
  cache.set(pat.id, L);
  return L;
}
function drawClipNotes(g, pat, L, x, y, hh, steps, stw) {
  const reps = Math.ceil(steps / pat.len);
  for (const c of L.chans) {
    g.fillStyle = c.color;
    const lane = L.lanes ? L.lanes.indexOf(c.id) : -1, k = L.lanes ? L.lanes.length : 0;
    for (const n of pat.notes[c.id]) {
      let ny, nh;
      if (L.lanes) { nh = Math.max(2, Math.min(5, hh / k - 1)); ny = y + (k === 1 ? hh / 2 - nh / 2 : (lane * (hh - nh)) / (k - 1)); }
      else { const span = Math.max(1, L.hi - L.lo); nh = Math.max(2, Math.min(4, hh / (span + 1))); ny = y + (1 - (n.p - L.lo) / span) * (hh - nh); }
      for (let r = 0; r < reps; r++) {
        const s = r * pat.len + n.s;
        if (s >= steps) break;
        g.fillRect(x + s * stw, ny, Math.max(1.5, Math.min(n.l, steps - s) * stw - 1), nh);
      }
    }
  }
}
function drawSong(g, w, hh, sx, sy) {
  const { bw, rh, HW, RH } = SV, T = P.song.tracks, cache = new Map();
  g.fillStyle = '#120d19'; g.fillRect(0, 0, w, hh);
  for (let t = 0; t < T.length; t++) { const y = RH + t * rh - sy; if (y > hh || y + rh < RH) continue; g.fillStyle = t % 2 ? '#150f1d' : '#191322'; g.fillRect(HW, y, w - HW, rh); }
  const gridB = Math.min(hh, RH + T.length * rh - sy);
  const b0 = Math.max(0, Math.floor(sx / bw)), b1 = Math.ceil((sx + w) / bw);
  for (let b = b0; b <= b1; b++) {
    const x = Math.round(HW + b * bw - sx); if (x < HW) continue;
    g.fillStyle = b % 4 === 0 ? '#3e3253' : '#251e30'; g.fillRect(x, RH, 1, gridB - RH);
    if (bw >= 48) { g.fillStyle = '#1d1727'; for (let q = 1; q < 4; q++) g.fillRect(Math.round(x + (q * bw) / 4), RH, 1, gridB - RH); }
  }
  g.textBaseline = 'middle';
  for (const cl of P.song.clips) {
    const pat = patById(P, cl.pat); if (!pat) continue;
    const x = HW + cl.start * bw - sx + 1, y = RH + cl.track * rh - sy + 3, cw = cl.len * bw - 2, ch = rh - 6;
    if (x > w || x + cw < HW || y > hh || y + ch < RH) continue;
    const muted = T[cl.track] && T[cl.track].mute, hot = (SV.drag && SV.drag.cl === cl) || SV.sel === cl;
    g.globalAlpha = muted ? 0.35 : 1;
    g.fillStyle = hexA(pat.color, 0.2); rr(g, x, y, cw, ch, 6); g.fill();
    g.lineWidth = hot ? 2 : 1; g.strokeStyle = hot ? '#ffffff' : hexA(pat.color, 0.85); g.stroke();
    g.save(); rr(g, x, y, cw, ch, 6); g.clip();
    g.fillStyle = hexA(pat.color, 0.9); g.fillRect(x, y, cw, 16);
    g.fillStyle = '#140f1a'; g.font = '700 13px ' + FONT; g.fillText(pat.name, x + 6, y + 8.5);
    const reps = (cl.len * 16) / pat.len;
    g.fillStyle = hexA(pat.color, 0.45);
    for (let r = 1; r < reps; r++) g.fillRect(Math.round(x + ((r * pat.len) / 16) * bw), y + 16, 1, ch - 16);
    drawClipNotes(g, pat, patLook(pat, cache), x, y + 20, ch - 24, cl.len * 16, bw / 16);
    g.restore(); g.globalAlpha = 1;
  }
  if (!P.song.clips.length) emptyHint(g, 'Pick a pattern up top, then ' + (TOUCH ? 'tap' : 'click') + ' a track to place it', HW, RH, w - HW, gridB - RH);
  if (Seq.playing && Seq.curMode === 'song' && Seq.cur >= 0) {
    const x = HW + ((Seq.cur + seqFrac()) / 16) * bw - sx;
    if (x >= HW && x <= w) { g.fillStyle = '#ffffffd0'; g.fillRect(x, RH, 2, gridB - RH); }
  }
  // ruler
  g.fillStyle = '#1b1622'; g.fillRect(0, 0, w, RH); g.fillStyle = '#3a3049'; g.fillRect(0, RH - 1, w, 1);
  g.font = '700 13px ' + FONT;
  const every = bw < 30 ? 4 : bw < 44 ? 2 : 1;
  for (let b = b0; b <= b1; b++) {
    if (b % every) continue;
    const x = Math.round(HW + b * bw - sx); if (x < HW) continue;
    g.fillStyle = b % 4 === 0 ? '#f3ecfb' : '#8a7d9e'; g.fillRect(x, 6, 1, RH - 7); g.fillText(String(b + 1), x + 5, RH / 2);
  }
  const mx = HW + (Seq.songStart / 16) * bw - sx;
  if (mx >= HW - 1) { g.fillStyle = '#ffc145'; g.beginPath(); g.moveTo(mx, RH - 1); g.lineTo(mx + 9, RH - 1); g.lineTo(mx, RH - 12); g.closePath(); g.fill(); }
  if (Seq.playing && Seq.curMode === 'song') { const x = HW + ((Seq.cur + seqFrac()) / 16) * bw - sx; if (x >= HW) { g.fillStyle = '#5ef2d6'; g.fillRect(x - 1, 0, 3, RH - 1); } }
  // track headers
  g.fillStyle = '#100c16'; g.fillRect(0, RH, HW, hh - RH);
  for (let t = 0; t < T.length; t++) {
    const y = RH + t * rh - sy; if (y > hh || y + rh < RH) continue;
    g.fillStyle = '#1b1622'; g.fillRect(0, y + 1, HW - 1, rh - 2);
    g.fillStyle = T[t].mute ? '#6a5d7e' : '#f3ecfb'; g.font = '700 14px ' + FONT;
    let name = T[t].name;
    while (name.length > 2 && g.measureText(name).width > HW - 44) name = name.slice(0, -1);
    if (name !== T[t].name) name = name.slice(0, -1) + '…';
    g.fillText(name, 10, y + rh / 2);
    g.beginPath(); g.arc(HW - 17, y + rh / 2, 6.5, 0, Math.PI * 2);
    g.fillStyle = T[t].mute ? '#2a2236' : '#46e38a'; g.fill();
    g.lineWidth = 1.5; g.strokeStyle = T[t].mute ? '#5d4c78' : '#2a8c55'; g.stroke();
  }
  g.fillStyle = '#1b1622'; g.fillRect(0, 0, HW, RH);
  g.fillStyle = '#8a7d9e'; g.font = '600 13px ' + FONT; g.fillText('Tracks', 10, RH / 2);
}
function openTrack(i) {
  const t = P.song.tracks[i], inp = h('input', { type: 'text', id: 'trackName', value: t.name, maxlength: '30', 'aria-label': 'Track name' });
  const save = () => { const v = inp.value.trim().slice(0, 30); if (v && v !== t.name) { pushUndo(); t.name = v; markDirty(); } };
  inp.onchange = save;
  inp.onkeydown = e => { if (e.key === 'Enter') { save(); closeSheet(); songView.req(); } };
  openSheet('Track ' + (i + 1), h('div', { class: 'col' }, inp, h('div', { class: 'row' },
    toggle('Mute', t.mute, v => { pushUndo(); t.mute = v; markDirty(); songView.req(); }),
    h('button', { class: 'btn', text: 'Clear clips', onclick: () => { pushUndo(); P.song.clips = P.song.clips.filter(c => c.track !== i); SV.sel = null; markDirty(); closeSheet(); songLayout(); toast('Track cleared', { label: 'Undo', fn: undo }); } }),
    h('button', { class: 'btn primary', text: 'Done', onclick: () => { save(); closeSheet(); } }))), () => songView.req());
}
function addTrack() {
  if (P.song.tracks.length >= 32) { toast('32 tracks is the limit for now'); return; }
  pushUndo(); P.song.tracks.push({ name: 'Track ' + (P.song.tracks.length + 1), mute: false });
  markDirty(); songLayout();
  const sc = songView.sc; sc.scrollTop = sc.scrollHeight;
}
function clearSelection() { if (PR.sel.size) { PR.sel.clear(); prView.req(); } if (SV.sel) { SV.sel = null; songView.req(); } }
