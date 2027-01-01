// The editor: you compose directly on the paper strip, like a story editor.
// Every layer (text, photo, sticker, shape, drawing) sits on the 384 px wide print area and
// can be dragged, pinched, rotated and styled. What you see is the exact 1-bit print.
import {esc, api, toast, confirmAction, imageFile, cm, icons} from './ui.js';
import {WIDTH, MAX_HEIGHT, DITHERS, pack} from './raster-core.js';
import {keep, thumbnail} from './keepsakes.js';

const MIN_H = 320, BOTTOM = 24, LH = 1.22, SNAP_PX = 8;
const DRAFT_KEY = 'postfax.draft.v2';
const FONTS = {
  sans: {label:'Helder', css:'"PF Sans", Arial, sans-serif'},
  display: {label:'Poster', css:'Press, Impact, "Arial Narrow", sans-serif'},
  serif: {label:'Klassiek', css:'Georgia, "Times New Roman", serif'},
  mono: {label:'Typemachine', css:'"PF Mono", "Courier New", monospace'},
  hand: {label:'Hand', css:'"Segoe Print", "Bradley Hand", "Chalkboard SE", "Comic Sans MS", cursive'},
};
const DITHER_LABELS = {atkinson:'Foto', floyd:'Zacht', bayer:'Raster', threshold:'Inkt'};
const EMOJI = '❤️ 😂 😍 🥰 😘 😎 🥳 😭 🙈 👋 👍 🙌 ✌️ 💪 🤞 🎉 🎂 🎁 🎈 🌸 🌻 🌈 ☀️ 🌙 ⭐ ✨ 🔥 ❄️ ☕ 🍕 🍰 🍓 🍺 🐶 🐱 🐻 🐸 🦄 🐝 🦋 🌵 🍀 ✈️ 🏠 🚲 🎵 📮 💌 ✏️ 💡 👀 💯'.split(' ');
const STAMPS = [
  {text:'LIEFS', font:'display', invert:true, size:44},
  {text:'XOXO', font:'display', size:52},
  {text:'HOI!', font:'display', invert:true, size:48},
  {text:'Dikke knuffel', font:'hand', size:34},
  {text:'Ik mis je', font:'hand', size:36},
  {text:'Gefeliciteerd!', font:'display', size:42},
  {text:'P.S.', font:'serif', size:40, bold:true},
  {text:'', date:true, font:'mono', size:20, invert:true},
];
const SHAPES = [['line','Lijn'], ['dash','Stippellijn'], ['box','Kader'], ['circle','Cirkel'], ['heart','Hart'], ['star','Ster']];
const I = {
  undo:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>',
  redo:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/></svg>',
  photo:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 8"/></svg>',
  sticker:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 14a5 5 0 0 0 8 0"/><path d="M9 9.5h.01M15 9.5h.01"/></svg>',
  pen:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l4-1 11-11-3-3L5 16z"/><path d="m14 6 3 3"/></svg>',
  trash:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
  dup:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="1"/><path d="M16 8V4H4v12h4"/></svg>',
  up:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="12" height="12" rx="1"/><path d="M6 8H3v13h13v-3"/></svg>',
  down:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="9" width="12" height="12" rx="1"/><path d="M9 6V3h12v12h-3" stroke-dasharray="2 2"/></svg>',
  left:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 10h10M4 14h16M4 18h10"/></svg>',
  center:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M7 10h10M4 14h16M7 18h10"/></svg>',
  right:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M10 10h10M4 14h16M10 18h10"/></svg>',
};

const ui = {};
let ctx = null, doc = null, abort = null, resizer = null;
let sel = null, editing = null, editBefore = null, drawMode = false, liveDraw = null, drawBefore = null;
let pen = {size:6, white:false};
let history = [], future = [];
let gesture = null, inputSession = false, nudgeAt = 0, scale = 1, renderPending = false, saveTimer = null;
const pointers = new Map();
const measure = document.createElement('canvas').getContext('2d');
const wrapCache = new Map(), imageCache = new Map(), ditherCache = new Map();
const fontsReady = Promise.all(['400 20px "PF Sans"', '700 20px "PF Sans"', '20px "PF Mono"', '20px Press']
  .map(f => document.fonts?.load(f).catch(() => {}))).then(() => { wrapCache.clear(); requestRender(); });

const uid = () => Math.random().toString(36).slice(2, 10);
const checksum = bytes => { let h = 2166136261; for (const b of bytes) h = Math.imul(h ^ b, 16777619); return (h >>> 0).toString(36); };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const byId = id => doc?.layers.find(l => l.id === id);
const today = opts => new Intl.DateTimeFormat('nl-NL', opts).format(new Date());

// ---------- geometry ----------
const fontCss = (l, k = 1) => `${l.bold ? '700 ' : ''}${Math.round(l.size * k * 100) / 100}px ${(FONTS[l.font] || FONTS.sans).css}`;
const textPad = l => l.invert ? Math.round(l.size * 0.3) : 0;
function wrap(text, width) {
  const lines = [];
  for (const paragraph of text.split('\n')) {
    if (!paragraph) { lines.push(''); continue; }
    let line = '';
    for (const word of paragraph.split(/(?<=\s)/)) {
      const trial = line + word;
      if (measure.measureText(trial.trimEnd()).width <= width) { line = trial; continue; }
      if (line) { lines.push(line.trimEnd()); line = ''; }
      let piece = '';
      for (const ch of word) {
        if (measure.measureText(piece + ch).width > width && piece) { lines.push(piece); piece = ''; }
        piece += ch;
      }
      line = piece;
    }
    lines.push(line.trimEnd());
  }
  return lines;
}
function textLines(l) {
  const width = Math.max(10, l.w - textPad(l) * 2), font = fontCss(l), key = `${font}|${width}|${l.text}`;
  let lines = wrapCache.get(key);
  if (!lines) {
    measure.font = font;
    lines = wrap(l.text || ' ', width);
    if (wrapCache.size > 400) wrapCache.clear();
    wrapCache.set(key, lines);
  }
  return lines;
}
function dims(l) {
  if (l.type === 'text') return {w:l.w, h:Math.ceil(textLines(l).length * l.size * LH + textPad(l) * 2)};
  if (l.type === 'shape' && (l.kind === 'line' || l.kind === 'dash')) return {w:l.w, h:Math.max(28, l.stroke + 20)};
  return {w:l.w, h:l.h};
}
function extent(l) {
  const {w, h} = dims(l), r = (l.rot || 0) * Math.PI / 180;
  const cy = l.y + h / 2, half = Math.abs(w / 2 * Math.sin(r)) + Math.abs(h / 2 * Math.cos(r));
  return {top:cy - half, bottom:cy + half};
}
const blank = l => l.type === 'text' && !l.text.trim();
const contentBottom = () => doc.layers.filter(l => !blank(l) || l.id === editing).reduce((m, l) => Math.max(m, extent(l).bottom), 0);
const tooLong = () => contentBottom() + BOTTOM > MAX_HEIGHT;
const paperHeight = () => Math.min(MAX_HEIGHT, Math.ceil(Math.max(MIN_H, contentBottom() + BOTTOM, doc.length || 0)));
const isEmpty = () => doc.layers.every(l => l.header || blank(l));

// ---------- document & history ----------
function headerLayer() {
  const u = ctx.state.session.user;
  const text = headerText(u, toGroups(), toChannel());
  return {id:uid(), type:'text', header:true, auto:text, x:16, y:14, w:352, rot:0, text, size:16, font:'mono', align:'left', bold:true, invert:false};
}
// A slip for one channel carries its name, like the title of a paper.
const headerText = (u, groups, channel) => channel ? `${channel.name.toUpperCase()} · ${today({day:'numeric', month:'short', year:'numeric'}).toUpperCase()}` : `POSTFAX VAN @${u.username} · ${today({day:'numeric', month:'short', year:'numeric'}).toUpperCase()}${groups.length ? `\nAAN ${groups.map(g => g.name.toUpperCase()).join(' + ')}` : ''}`;
const OWN_HEADER = /^POSTFAX VAN @\S+ · \d{1,2} \S+ \d{4}(\nAAN [^\n]*)?$/;
// Post that only goes to groups says so on the slip. Next to loose friends it would be
// wrong for them, because everyone gets the same slip.
const toGroups = () => { const to = doc ? chosen() : []; return to.every(r => r.group) ? to : []; };
const toChannel = () => { const to = doc ? chosen() : []; return to.length === 1 && to[0].channel ? to[0] : null; };
// Keep the header right for today and for whoever is chosen, unless the user rewrote it.
// When it gains or loses a line, everything below it moves along.
function syncHeader() {
  if (!doc || sending || gesture || drawMode) return;
  const h = doc.layers.find(l => l.header && (l.text === l.auto || OWN_HEADER.test(l.text)));
  if (!h || editing) return;
  const text = headerText(ctx.state.session.user, toGroups(), toChannel());
  if (text === h.text) return;
  const before = extent(h).bottom;
  h.text = h.auto = text;
  const shift = extent(h).bottom - before;
  if (shift) for (const l of doc.layers) if (l !== h && extent(l).top >= before - 2) l.y += shift;
  requestRender(); saveDraft();
}
const freshDoc = () => ({layers:[headerLayer()], length:0, recipients:[]});
const snapLayer = l => ({...l, paths:l.paths?.map(p => ({...p, pts:p.pts.slice()}))});
const snap = () => ({layers:doc.layers.filter(l => !l.live).map(snapLayer), length:doc.length});
const signature = s => JSON.stringify([s.length, s.layers.map(l => ({...l, src:l.srcKey, paths:l.paths?.length}))]);
function pushHistory(before) {
  if (signature(before) === signature(snap())) return;
  history.push(before);
  if (history.length > 80) history.shift();
  future = [];
  updateUndo();
}
function checkpoint() { history.push(snap()); if (history.length > 80) history.shift(); future = []; updateUndo(); }
function restore(s) {
  doc.layers = s.layers; doc.length = s.length;
  syncHeader();
  if (!byId(sel)) sel = null;
  changed(); renderContext();
}
function undo() { if (!history.length) return; future.push(snap()); restore(history.pop()); }
function redo() { if (!future.length) return; history.push(snap()); restore(future.pop()); }

function saveDraft(now = false) {
  clearTimeout(saveTimer);
  const write = () => {
    if (!doc) return;
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({layers:doc.layers.filter(l => !l.live), length:doc.length, recipients:doc.recipients, only:doc.only, key:doc.key})); }
    catch { /* storage full (big photos): the draft stays in memory for this visit */ }
  };
  now ? write() : saveTimer = setTimeout(write, 500);
}
function loadDraft() {
  try { const d = JSON.parse(localStorage.getItem(DRAFT_KEY)); if (Array.isArray(d?.layers)) return {...d, recipients:Array.isArray(d.recipients) ? d.recipients : [d.recipient].filter(Boolean)}; } catch {}
  return null;
}
export function clearDraft() { localStorage.removeItem(DRAFT_KEY); doc = null; history = []; future = []; sel = null; }

// ---------- rasterizing ----------
function source(l) {
  if (l.type === 'emoji') {
    const key = `emoji:${l.char}`;
    let e = imageCache.get(key);
    if (!e) {
      const c = document.createElement('canvas'); c.width = c.height = 200;
      const x = c.getContext('2d');
      x.font = '160px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
      x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(l.char, 100, 110);
      e = {img:c, ready:true}; imageCache.set(key, e);
    }
    return e.img;
  }
  let e = imageCache.get(l.src);
  if (!e) {
    const img = new Image();
    e = {img, ready:false};
    e.promise = new Promise(resolve => {
      img.onload = () => { e.ready = true; requestRender(); resolve(); };
      img.onerror = () => resolve();
    });
    img.src = l.src;
    imageCache.set(l.src, e);
  }
  return e.ready ? e.img : null;
}
function dithered(l, w, h) {
  const src = source(l);
  if (!src) return null;
  const key = `${l.type === 'emoji' ? l.char : l.srcKey}|${w}x${h}|${l.dither}|${l.bright}|${l.contrast}`;
  const hit = ditherCache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', {willReadFrequently:true});
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, 0, 0, w, h);
  const img = x.getImageData(0, 0, w, h), d = img.data, gray = new Uint8ClampedArray(w * h);
  const k = l.contrast ?? 1, b = l.bright ?? 0;
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) {
    const a = d[i + 3] / 255, lum = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) * a + 255 * (1 - a);
    gray[j] = (lum - 128) * k + 128 + b;
  }
  const mono = (DITHERS[l.dither] || DITHERS.atkinson)(gray, w, h);
  for (let i = 0, j = 0; j < mono.length; i += 4, j++) {
    const opaque = d[i + 3] >= 100;
    d[i] = d[i + 1] = d[i + 2] = mono[j] ? 0 : 255;
    d[i + 3] = mono[j] || opaque ? 255 : 0;
  }
  x.putImageData(img, 0, 0);
  ditherCache.set(key, c);
  if (ditherCache.size > 30) ditherCache.delete(ditherCache.keys().next().value);
  return c;
}
function strokePaths(c, paths) {
  c.lineCap = 'round'; c.lineJoin = 'round';
  for (const p of paths) {
    const pts = p.pts;
    c.strokeStyle = c.fillStyle = p.white ? '#fff' : '#000';
    c.lineWidth = p.size;
    c.beginPath();
    if (pts.length <= 2) { c.arc(pts[0], pts[1], p.size / 2, 0, Math.PI * 2); c.fill(); continue; }
    c.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length - 2; i += 2) c.quadraticCurveTo(pts[i], pts[i + 1], (pts[i] + pts[i + 2]) / 2, (pts[i + 1] + pts[i + 3]) / 2);
    c.lineTo(pts[pts.length - 2], pts[pts.length - 1]);
    c.stroke();
  }
}
function shapePath(c, kind, w, h, inset) {
  c.beginPath();
  if (kind === 'circle') c.ellipse(w / 2, h / 2, Math.max(1, w / 2 - inset), Math.max(1, h / 2 - inset), 0, 0, Math.PI * 2);
  else if (kind === 'box') c.rect(inset, inset, Math.max(1, w - inset * 2), Math.max(1, h - inset * 2));
  else if (kind === 'heart') {
    const X = v => inset + v * (w - inset * 2), Y = v => inset + v * (h - inset * 2);
    c.moveTo(X(.5), Y(.25));
    c.bezierCurveTo(X(.5), Y(.2), X(.42), Y(0), X(.24), Y(0));
    c.bezierCurveTo(X(0), Y(0), X(0), Y(.3), X(0), Y(.32));
    c.bezierCurveTo(X(0), Y(.55), X(.2), Y(.75), X(.5), Y(1));
    c.bezierCurveTo(X(.8), Y(.75), X(1), Y(.55), X(1), Y(.32));
    c.bezierCurveTo(X(1), Y(.3), X(1), Y(0), X(.76), Y(0));
    c.bezierCurveTo(X(.58), Y(0), X(.5), Y(.2), X(.5), Y(.25));
    c.closePath();
  } else if (kind === 'star') {
    const rx = w / 2 - inset, ry = h / 2 - inset;
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + i * Math.PI / 5, f = i % 2 ? 0.45 : 1;
      c[i ? 'lineTo' : 'moveTo'](w / 2 + Math.cos(a) * rx * f, h / 2 + Math.sin(a) * ry * f);
    }
    c.closePath();
  }
}
function drawShape(c, l, w, h) {
  c.strokeStyle = c.fillStyle = '#000';
  c.lineWidth = l.stroke; c.lineCap = 'round'; c.lineJoin = 'round';
  if (l.kind === 'line' || l.kind === 'dash') {
    if (l.kind === 'dash') c.setLineDash([l.stroke * 2.5, l.stroke * 2]);
    c.beginPath(); c.moveTo(l.stroke / 2, h / 2); c.lineTo(w - l.stroke / 2, h / 2); c.stroke();
    c.setLineDash([]);
    return;
  }
  shapePath(c, l.kind, w, h, l.fill ? 0 : l.stroke / 2);
  l.fill ? c.fill() : c.stroke();
}
function drawLayer(c, l) {
  const {w, h} = dims(l);
  if (w <= 0 || h <= 0) return;
  c.save();
  if (l.live) { strokePaths(c, l.paths); c.restore(); return; }
  c.translate(l.x + w / 2, l.y + h / 2);
  c.rotate((l.rot || 0) * Math.PI / 180);
  c.translate(-w / 2, -h / 2);
  if (l.type === 'text') {
    const pad = textPad(l), lines = textLines(l);
    if (l.invert) { c.fillStyle = '#000'; c.fillRect(0, 0, w, h); }
    c.fillStyle = l.invert ? '#fff' : '#000';
    c.font = fontCss(l); c.textBaseline = 'top'; c.textAlign = l.align;
    const tx = l.align === 'center' ? w / 2 : l.align === 'right' ? w - pad : pad;
    lines.forEach((line, i) => c.fillText(line, tx, pad + i * l.size * LH + l.size * (LH - 1) / 2));
  } else if (l.type === 'image' || l.type === 'emoji') {
    const bmp = dithered(l, Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
    if (bmp) {
      c.imageSmoothingEnabled = false;
      if (l.flip) { c.translate(w, 0); c.scale(-1, 1); }
      c.drawImage(bmp, 0, 0, w, h);
    }
  } else if (l.type === 'draw') {
    c.scale(w / l.ow, h / l.oh);
    strokePaths(c, l.paths);
  } else if (l.type === 'shape') drawShape(c, l, w, h);
  c.restore();
}
// Draws everything, then forces every pixel to pure black or white: this is the print.
function rasterize(canvas, exclude) {
  const H = paperHeight();
  canvas.width = WIDTH; canvas.height = H;
  const c = canvas.getContext('2d', {willReadFrequently:true});
  c.fillStyle = '#fff'; c.fillRect(0, 0, WIDTH, H);
  for (const l of doc.layers) if (l.id !== exclude) drawLayer(c, l);
  const img = c.getImageData(0, 0, WIDTH, H), d = img.data, mono = new Uint8Array(WIDTH * H);
  let ink = 0;
  for (let i = 0, j = 0; j < mono.length; i += 4, j++) {
    const black = d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114 < 128000;
    mono[j] = black ? 1 : 0; ink += mono[j];
    d[i] = d[i + 1] = d[i + 2] = black ? 17 : 255; d[i + 3] = 255;
  }
  c.putImageData(img, 0, 0);
  return {mono, height:H, ink};
}
function requestRender() {
  if (renderPending) return;
  renderPending = true;
  requestAnimationFrame(() => {
    renderPending = false;
    if (!ui.canvas?.isConnected) return;
    rasterize(ui.canvas, editing);
    layoutOverlay();
    updateMeta();
  });
}

// ---------- overlay: hit boxes, selection, text editor ----------
function place(el, l) {
  const {w, h} = dims(l);
  el.style.left = `${(l.x + w / 2) * scale}px`;
  el.style.top = `${(l.y + h / 2) * scale}px`;
  el.style.width = `${w * scale}px`;
  el.style.height = `${h * scale}px`;
  el.style.transform = `translate(-50%,-50%) rotate(${l.rot || 0}deg)`;
}
const layerLabel = l => l.type === 'text' ? `Tekst: ${l.text.slice(0, 40)}` : ({image:'Foto', emoji:`Sticker ${l.char}`, shape:'Vorm', draw:'Tekening'})[l.type];
function layoutOverlay() {
  if (!ui.canvas) return;
  scale = ui.canvas.clientWidth / WIDTH || 1;
  ui.canvas.classList.toggle('shrunk', scale * devicePixelRatio < 1);
  const want = doc.layers.filter(l => !l.live).map(l => l.id);
  if (want.join() !== [...ui.hits.children].map(e => e.dataset.id).join()) {
    ui.hits.innerHTML = want.map(id => `<div class="hit" data-id="${id}" role="button" tabindex="0"></div>`).join('');
  }
  for (const el of ui.hits.children) {
    const l = byId(el.dataset.id);
    place(el, l);
    el.classList.toggle('is-editing', l.id === editing);
    el.classList.toggle('selected', l.id === sel && !editing);
    el.setAttribute('aria-label', layerLabel(l));
  }
  const l = sel && !editing && !drawMode ? byId(sel) : null;
  ui.sel.hidden = !l;
  if (l) { place(ui.sel, l); ui.sel.dataset.type = l.type === 'shape' ? `shape-${l.kind}` : l.type; }
  if (editing) placeEditor();
  ui.hint.hidden = !isEmpty() || !!editing || drawMode;
}
function placeEditor() {
  const l = byId(editing);
  if (!l) return;
  const t = ui.text, {w, h} = dims(l), pad = textPad(l);
  t.style.left = `${l.x * scale}px`;
  t.style.top = `${l.y * scale}px`;
  t.style.width = `${w * scale}px`;
  t.style.font = fontCss(l, scale);
  t.style.lineHeight = String(LH);
  t.style.textAlign = l.align;
  t.style.padding = `${pad * scale}px`;
  t.style.transform = `rotate(${l.rot || 0}deg)`;
  t.classList.toggle('inverted', !!l.invert);
  t.style.height = 'auto';
  t.style.height = `${Math.max(t.scrollHeight, h * scale)}px`;
}
function showGuides(list) {
  ui.guides.innerHTML = list.map(g => `<div class="guide ${g.axis}" style="${g.axis === 'v' ? 'left' : 'top'}:${g.at * scale}px"></div>`).join('');
}
function updateMeta() {
  const H = paperHeight(), long = tooLong();
  ui.length.textContent = long ? 'Te lang! Maximaal ±49 cm. Maak iets kleiner of haal iets weg.' : `≈ ${cm(H / 8 + 12.5)} papier${doc.length > contentBottom() + BOTTOM ? ' · tik om in te korten' : ' · sleep om te verlengen'}`;
  ui.root.classList.toggle('too-long', long);
  const send = ui.bottom.querySelector('[data-cmp=send]');
  if (send) send.disabled = !canSend();
}
const canSend = () => !sending && chosen().length > 0 && !isEmpty() && !tooLong();

// ---------- toolbars ----------
const slider = (prop, label, value, min, max, step) => `<label class="slider"><span>${label}</span><input type="range" data-prop="${prop}" min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${label || prop}"></label>`;
const fontChips = l => `<div class="chips-row">${Object.entries(FONTS).map(([k, f]) => `<button class="font-chip f-${k} ${l.font === k ? 'on' : ''}" data-cmp="font" data-font="${k}" aria-pressed="${l.font === k}">${f.label}</button>`).join('')}</div>`;
const alignBtn = l => `<button class="tbtn" data-cmp="align" aria-label="Uitlijning: ${l.align}">${I[l.align]}</button>`;
function renderTop() {
  if (!ui.top) return;
  if (editing) {
    const l = byId(editing);
    ui.top.innerHTML = `<div class="cmp-row">${fontChips(l)}</div><div class="cmp-row">${alignBtn(l)}<button class="tbtn ${l.bold ? 'on' : ''}" data-cmp="bold" aria-pressed="${!!l.bold}"><b>B</b></button><button class="tbtn ${l.invert ? 'on' : ''}" data-cmp="invert" aria-pressed="${!!l.invert}" title="Wit op zwart"><span class="inv-icon">A</span></button>${slider('size', '', l.size, 10, 160, 1)}<button class="tbtn done" data-cmp="done">Klaar</button></div>`;
  } else if (drawMode) {
    ui.top.innerHTML = `<div class="cmp-row"><div class="pens">${[3, 6, 12, 24].map(s => `<button class="pen ${pen.size === s ? 'on' : ''}" data-cmp="pen" data-size="${s}" aria-label="Dikte ${s}"><span style="width:${Math.min(20, s)}px;height:${Math.min(20, s)}px"></span></button>`).join('')}</div><button class="tbtn ${pen.white ? '' : 'on'}" data-cmp="pen-color" data-white="0">Zwart</button><button class="tbtn ${pen.white ? 'on' : ''}" data-cmp="pen-color" data-white="1">Wit</button><button class="tbtn" data-cmp="draw-undo" aria-label="Laatste lijn weg">${I.undo}</button><span class="cmp-spacer"></span><button class="tbtn done" data-cmp="draw-done">Klaar</button></div>`;
  } else {
    ui.top.innerHTML = `<div class="cmp-row"><button class="tbtn" data-cmp="undo" aria-label="Ongedaan maken">${I.undo}</button><button class="tbtn" data-cmp="redo" aria-label="Opnieuw">${I.redo}</button><span class="cmp-spacer"></span>
      <button class="tool" data-cmp="add-text"><span class="tool-aa">Aa</span><span>Tekst</span></button>
      <button class="tool" data-cmp="add-photo">${I.photo}<span>Foto</span></button>
      <button class="tool" data-cmp="stickers">${I.sticker}<span>Sticker</span></button>
      <button class="tool" data-cmp="draw">${I.pen}<span>Teken</span></button>
      <span class="cmp-spacer"></span><button class="tbtn" data-cmp="clear" aria-label="Nieuw vel">${I.trash}</button></div>`;
    updateUndo();
  }
}
function updateUndo() {
  const u = ui.top?.querySelector('[data-cmp=undo]'), r = ui.top?.querySelector('[data-cmp=redo]');
  if (u) u.disabled = !history.length;
  if (r) r.disabled = !future.length;
}
function renderContext() {
  if (!ui.context) return;
  const l = !editing && !drawMode && byId(sel);
  if (!l) { ui.context.innerHTML = ''; ui.context.hidden = true; return; }
  const icon = (cmd, label, svg, cls = '') => `<button class="tbtn ${cls}" data-cmp="${cmd}" aria-label="${label}" title="${label}">${svg}</button>`;
  const edit = icon('dup', 'Dupliceer', I.dup) + icon('delete', 'Verwijder', I.trash, 'danger');
  const order = icon('back', 'Naar achteren', I.down) + icon('front', 'Naar voren', I.up);
  const row = (a, b) => `<div class="cmp-row">${a}${b}</div>`;
  let rows;
  if (l.type === 'text') rows = row(`<div class="chips-row"><button class="pill" data-cmp="edit">Bewerk</button>${fontChips(l).replace(/^<div class="chips-row">|<\/div>$/g, '')}</div>`, edit)
    + row(`${alignBtn(l)}<button class="tbtn ${l.bold ? 'on' : ''}" data-cmp="bold" aria-label="Vet"><b>B</b></button><button class="tbtn ${l.invert ? 'on' : ''}" data-cmp="invert" title="Wit op zwart" aria-label="Wit op zwart"><span class="inv-icon">A</span></button>${slider('size', 'Grootte', l.size, 10, 160, 1)}`, order);
  else if (l.type === 'image') rows = row(`<div class="chips-row">${Object.entries(DITHER_LABELS).map(([k, label]) => `<button class="font-chip ${l.dither === k ? 'on' : ''}" data-cmp="dither" data-dither="${k}">${label}</button>`).join('')}<button class="pill" data-cmp="fullwidth">Hele breedte</button><button class="pill" data-cmp="flip">Spiegel</button></div>`, edit)
    + row(`${slider('bright', 'Licht', l.bright, -100, 100, 1)}${slider('contrast', 'Contrast', l.contrast, 0.4, 2.5, 0.05)}`, order);
  else if (l.type === 'emoji') rows = row(`<span class="ctx-label">Sticker ${esc(l.char)}</span><span class="cmp-spacer"></span>`, edit)
    + row(`${slider('bright', 'Licht', l.bright, -100, 100, 1)}${slider('contrast', 'Contrast', l.contrast, 0.4, 2.5, 0.05)}`, order);
  else if (l.type === 'shape') rows = row(`<div class="chips-row">${['box','circle','heart','star'].includes(l.kind) ? `<button class="font-chip ${l.fill ? 'on' : ''}" data-cmp="fill">Opgevuld</button>` : ''}<button class="pill" data-cmp="fullwidth">Hele breedte</button></div>`, edit)
    + row(slider('stroke', 'Dikte', l.stroke, 1, 24, 1), order);
  else rows = row(`<span class="ctx-label">Tekening</span><span class="cmp-spacer"></span>${order}`, edit);
  ui.context.innerHTML = rows;
  ui.context.hidden = false;
}
// Everyone this slip goes to. With only one possible friend there is nothing to choose.
function chosen() {
  const list = ctx.recipients().filter(r => r.ready), picked = list.filter(r => doc.recipients.includes(r.id));
  if (picked.length) return picked;
  // A channel is always a choice of your own: it reaches people you may not know.
  const people = list.filter(r => !r.channel), friends = people.filter(r => !r.self);
  return friends.length === 1 ? friends : people.length === 1 ? people : [];
}
const firstOf = r => r.self ? 'jezelf' : r.group || r.channel ? r.name : r.name.split(' ')[0];
const names = list => list.length < 2 ? list.map(firstOf).join('') : list.length > 4 ? `${list.length} mensen` : `${list.slice(0, -1).map(firstOf).join(', ')} en ${firstOf(list.at(-1))}`;
// How many printers this slip goes to. Someone who is chosen twice gets it once, and after
// a send that partly failed (doc.only) just the rest.
function reach(to) {
  const ids = new Set(to.filter(r => !r.channel).flatMap(r => r.group ? r.members : [r.id])), readers = to.reduce((n, r) => n + (r.channel ? r.reach : 0), 0);
  return readers + (doc.only ? doc.only.filter(id => ids.has(id)).length : ids.size);
}
function renderSend() {
  if (!ui.send) return;
  syncHeader();
  const list = ctx.recipients(), to = chosen(), count = reach(to), only = to.length === 1 && !to[0].self && !to[0].group && !to[0].channel ? to[0] : null;
  if (!list.length) {
    ui.send.innerHTML = '<p class="small-copy send-empty">Nog niemand om naar te sturen. <a href="/friends" data-route>Voeg een vriend toe</a> of <a href="/printer" data-route>koppel je printer</a>.</p>';
    return;
  }
  const chip = f => {
    const on = to.some(r => r.id === f.id), name = f.self ? 'Mezelf' : f.name;
    return `<button role="checkbox" aria-checked="${on}" aria-label="${esc(f.group ? `Groep ${name}` : f.channel ? `Abonnement ${name}` : name)}" class="recipient ${on ? 'on' : ''}" data-cmp="to" data-id="${esc(f.id)}" ${f.ready ? '' : `disabled title="${f.group ? 'Nog niemand anders met een printer' : 'Heeft nog geen printer'}"`}><span class="avatar tiny ${f.group ? 'is-group' : f.channel ? 'is-channel' : ''}">${f.avatar ? `<img src="${esc(f.avatar)}" alt="">` : esc((f.self ? '♥' : f.name[0] || '?').toUpperCase())}</span><span>${esc(f.group || f.channel ? name : name.split(' ')[0])}</span>${f.online ? '<span class="online-dot" title="Printer online"></span>' : ''}</button>`;
  };
  const wave = only ? `<button class="wave-button" data-action="wave" data-id="${esc(only.id)}" data-name="${esc(firstOf(only))}" aria-label="Zwaai naar ${esc(firstOf(only))}" title="Zwaai: de printer van ${esc(firstOf(only))} gloeit roze"><span aria-hidden="true">👋</span></button>` : '';
  const scroll = ui.send.querySelector('.recipients')?.scrollLeft || 0;
  ui.send.innerHTML = `<div class="recipients ${list.length > 1 ? 'many' : ''}" role="group" aria-label="Aan wie? Je kunt meer mensen kiezen."><span class="to-label">Aan</span>${list.map(chip).join('')}</div>${wave}<button class="send-button" data-cmp="send" aria-label="Stuur${to.length ? ` naar ${esc(names(to))}` : ''}" ${canSend() ? '' : 'disabled'}>${icons.send}<span>Stuur${count > 1 ? ` ×${count}` : ''}</span></button>`;
  ui.send.querySelector('.recipients').scrollLeft = scroll;
}
export function refreshRecipients() { if (ui.root?.isConnected) { renderSend(); updateMeta(); } }

// ---------- adding things ----------
function viewCenterY() {
  const r = ui.canvas.getBoundingClientRect();
  return clamp((innerHeight / 2 - r.top) / scale, 60, paperHeight() - 60);
}
const insertY = () => Math.round(isEmpty() ? Math.max(48, contentBottom() + 14) : contentBottom() + 14);
function fits(l) {
  if (extent(l).bottom + BOTTOM > MAX_HEIGHT) throw new Error('Je papier is vol (±49 cm). Haal iets weg of maak iets kleiner.');
}
function addLayer(l, edit = false) {
  if (editing) commitEdit();
  fits(l);
  if (edit) { const before = snap(); doc.layers.push(l); startEdit(l, before); return; }
  checkpoint();
  doc.layers.push(l);
  sel = l.id;
  changed(); renderContext();
  requestAnimationFrame(() => ui.hits.querySelector(`[data-id="${l.id}"]`)?.scrollIntoView({block:'center', behavior:'smooth'}));
}
function addText(text = '') {
  addLayer({id:uid(), type:'text', x:20, y:insertY(), w:344, rot:0, text, size:28, font:'sans', align:'left', bold:false, invert:false}, !text);
}
async function addPhoto(file) {
  const src = await imageFile(file, 1400);
  const img = new Image(); img.src = src; await img.decode();
  let w = WIDTH, h = Math.round(WIDTH * img.naturalHeight / img.naturalWidth);
  if (h > 800) { h = 800; w = Math.round(800 * img.naturalWidth / img.naturalHeight); }
  imageCache.set(src, {img, ready:true, promise:Promise.resolve()});
  addLayer({id:uid(), type:'image', src, srcKey:uid(), x:(WIDTH - w) / 2, y:insertY(), w, h, rot:0, dither:'atkinson', bright:10, contrast:1.15, flip:false});
}
function addEmoji(char) {
  const size = 110;
  addLayer({id:uid(), type:'emoji', char, x:WIDTH / 2 - size / 2, y:viewCenterY() - size / 2, w:size, h:size, rot:0, dither:'atkinson', bright:-35, contrast:1.5});
}
function addStamp(i) {
  const s = STAMPS[i];
  const l = {id:uid(), type:'text', rot:0, text:s.date ? today({weekday:'long', day:'numeric', month:'long'}).toUpperCase() : s.text, size:s.size, font:s.font, align:'center', bold:!!s.bold, invert:!!s.invert, w:100, x:0, y:0};
  measure.font = fontCss(l);
  l.w = Math.min(WIDTH, Math.ceil(measure.measureText(l.text).width + textPad(l) * 2 + 6));
  l.x = WIDTH / 2 - l.w / 2; l.y = viewCenterY() - dims(l).h / 2;
  addLayer(l);
}
function addShape(kind) {
  const base = {id:uid(), type:'shape', kind, rot:0, stroke:4, fill:false};
  if (kind === 'line' || kind === 'dash') addLayer({...base, x:32, y:insertY(), w:320, h:28});
  else {
    const w = kind === 'box' ? 220 : 150, h = kind === 'box' ? 130 : kind === 'heart' ? 132 : 150;
    addLayer({...base, x:WIDTH / 2 - w / 2, y:viewCenterY() - h / 2, w, h});
  }
}

// ---------- text editing ----------
function startEdit(l, before = snap()) {
  if (!l || l.type !== 'text') return;
  if (drawMode) exitDraw();
  editing = l.id; sel = l.id; editBefore = before;
  const t = ui.text;
  t.value = l.text; t.hidden = false;
  ui.root.classList.add('is-editing'); document.body.classList.add('composer-editing');
  layoutOverlay();
  t.focus({preventScroll:true});
  t.setSelectionRange(t.value.length, t.value.length);
  renderTop(); renderContext(); requestRender();
  requestAnimationFrame(() => t.scrollIntoView({block:'center', behavior:'smooth'}));
}
function commitEdit() {
  if (!editing) return;
  const l = byId(editing);
  editing = null;
  ui.text.hidden = true; ui.text.blur();
  ui.root.classList.remove('is-editing'); document.body.classList.remove('composer-editing');
  if (l && !l.text.trim() && !l.header) { doc.layers = doc.layers.filter(x => x !== l); sel = null; }
  if (editBefore) pushHistory(editBefore);
  editBefore = null;
  changed(); renderTop(); renderContext();
}

// ---------- drawing ----------
function enterDraw() {
  if (editing) commitEdit();
  sel = null; drawMode = true;
  ui.root.classList.add('is-drawing');
  renderTop(); renderContext(); layoutOverlay();
  toast('Teken met je vinger of muis op het papier.');
}
function liveBox(l) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const p of l.paths) for (let i = 0; i < p.pts.length; i += 2) {
    const r = p.size / 2 + 1;
    x1 = Math.min(x1, p.pts[i] - r); x2 = Math.max(x2, p.pts[i] + r);
    y1 = Math.min(y1, p.pts[i + 1] - r); y2 = Math.max(y2, p.pts[i + 1] + r);
  }
  Object.assign(l, x1 === Infinity ? {x:0, y:0, w:0, h:0} : {x:x1, y:y1, w:x2 - x1, h:y2 - y1});
}
function startStroke(e, p) {
  if (!liveDraw) {
    drawBefore = snap();
    liveDraw = {id:uid(), type:'draw', live:true, paths:[], rot:0, x:0, y:0, w:0, h:0};
    doc.layers.push(liveDraw);
  }
  liveDraw.paths.push({size:pen.size, white:pen.white, pts:[p.x, p.y]});
  gesture = {type:'draw', id:e.pointerId};
  liveBox(liveDraw); requestRender();
  try { e.target.setPointerCapture(e.pointerId); } catch {}
}
function finishDraw() {
  const l = liveDraw;
  liveDraw = null;
  if (!l) return;
  if (!l.paths.length) { doc.layers = doc.layers.filter(x => x !== l); return; }
  liveBox(l);
  for (const p of l.paths) for (let i = 0; i < p.pts.length; i += 2) { p.pts[i] -= l.x; p.pts[i + 1] -= l.y; }
  l.ow = l.w; l.oh = l.h; delete l.live;
  if (drawBefore) pushHistory(drawBefore);
  drawBefore = null;
}
function exitDraw() {
  finishDraw();
  drawMode = false;
  ui.root.classList.remove('is-drawing');
  changed(); renderTop(); renderContext();
}

// ---------- gestures ----------
function toPaper(e) {
  const r = ui.canvas.getBoundingClientRect();
  return {x:(e.clientX - r.left) / scale, y:(e.clientY - r.top) / scale};
}
function snapAngle(a) {
  a = ((a + 180) % 360 + 360) % 360 - 180;
  for (const c of [-180, -90, 0, 90, 180]) if (Math.abs(a - c) < 4) return c === -180 ? 180 : c;
  return a;
}
function baseOf(l) { const d = dims(l); return {...snapLayer(l), ...d, cx:l.x + d.w / 2, cy:l.y + d.h / 2}; }
function startGesture(type, l, p, e, extra = {}) {
  gesture = {type, layer:l, start:p, id:e.pointerId, moved:false, before:snap(), base:l ? baseOf(l) : {len:paperHeight()}, ...extra};
  try { e.target.setPointerCapture(e.pointerId); } catch {}
}
function scaleLayer(l, b, f, cx, cy) {
  if (l.type === 'text') {
    l.size = clamp(b.size * f, 8, 240);
    l.w = clamp(b.w * f, 30, 1600);
  } else {
    f = Math.max(f, 14 / Math.max(1, Math.min(b.w, b.h)));
    l.w = b.w * f;
    if (!(l.type === 'shape' && (l.kind === 'line' || l.kind === 'dash'))) l.h = b.h * f;
  }
  const d = dims(l);
  l.x = cx - d.w / 2; l.y = cy - d.h / 2;
}
function resizeAxis(l, b, p, axis) {
  const r = (b.rot || 0) * Math.PI / 180;
  if (axis === 'w') {
    const ux = Math.cos(r), uy = Math.sin(r), lx = b.cx - ux * b.w / 2, ly = b.cy - uy * b.w / 2;
    l.w = clamp((p.x - lx) * ux + (p.y - ly) * uy, 30, 1600);
    const h = dims(l).h;
    l.x = lx + ux * l.w / 2 - l.w / 2; l.y = ly + uy * l.w / 2 - h / 2;
  } else {
    const vx = -Math.sin(r), vy = Math.cos(r), tx = b.cx - vx * b.h / 2, ty = b.cy - vy * b.h / 2;
    l.h = clamp((p.x - tx) * vx + (p.y - ty) * vy, 14, 3000);
    l.x = tx + vx * l.h / 2 - l.w / 2; l.y = ty + vy * l.h / 2 - l.h / 2;
  }
}
function snapMove(l) {
  const {w, h} = dims(l), t = SNAP_PX / scale, guides = [];
  if (Math.abs(l.x + w / 2 - WIDTH / 2) < t) { l.x = WIDTH / 2 - w / 2; guides.push({axis:'v', at:WIDTH / 2}); }
  else if (!(l.rot % 360) && Math.abs(l.x) < t) { l.x = 0; guides.push({axis:'v', at:0}); }
  else if (!(l.rot % 360) && Math.abs(l.x + w - WIDTH) < t) { l.x = WIDTH - w; guides.push({axis:'v', at:WIDTH}); }
  l.y = clamp(l.y, -h + 12, MAX_HEIGHT - BOTTOM - 12);
  showGuides(guides);
}
function onDown(e) {
  if (e.button > 0 || !doc || sending) return;
  if (e.target === ui.text) return;
  const p = toPaper(e);
  if (editing) commitEdit();
  pointers.set(e.pointerId, p);
  if (drawMode) {
    if (e.target.closest('#cmp-tear')) return;
    e.preventDefault(); startStroke(e, p); return;
  }
  if (pointers.size === 2 && gesture?.layer && gesture.type !== 'pinch') {
    const [a, b] = [...pointers.values()], l = gesture.layer;
    gesture = {type:'pinch', layer:l, before:gesture.before, moved:true, ids:[...pointers.keys()], a0:{...a}, b0:{...b}, base:baseOf(l)};
    return;
  }
  if (pointers.size > 1) return;
  const handle = e.target.closest('[data-handle]');
  if (handle && sel) {
    e.preventDefault();
    if (handle.dataset.handle === 'delete') { pointers.delete(e.pointerId); removeLayer(sel); return; }
    startGesture(handle.dataset.handle, byId(sel), p, e);
    return;
  }
  const hit = e.target.closest('.hit');
  if (hit) {
    const l = byId(hit.dataset.id), was = sel === l.id;
    startGesture('move', l, p, e, {was});
    return;
  }
  if (e.target.closest('#cmp-tear')) { startGesture('tear', null, p, e); return; }
  gesture = {type:'bg', start:p, id:e.pointerId, moved:false};
}
function onMove(e) {
  if (!pointers.has(e.pointerId)) return;
  const p = toPaper(e);
  pointers.set(e.pointerId, p);
  const g = gesture;
  if (!g) return;
  if (g.type === 'draw') {
    if (e.pointerId !== g.id) return;
    const path = liveDraw.paths.at(-1), n = path.pts.length;
    if (Math.hypot(p.x - path.pts[n - 2], p.y - path.pts[n - 1]) < 1.2) return;
    path.pts.push(p.x, p.y); liveBox(liveDraw); requestRender();
    return;
  }
  if (g.type === 'pinch') {
    const [a, b] = g.ids.map(id => pointers.get(id));
    if (!a || !b) return;
    const d0 = Math.hypot(g.b0.x - g.a0.x, g.b0.y - g.a0.y), d1 = Math.hypot(b.x - a.x, b.y - a.y);
    const turn = Math.atan2(b.y - a.y, b.x - a.x) - Math.atan2(g.b0.y - g.a0.y, g.b0.x - g.a0.x);
    g.layer.rot = snapAngle(g.base.rot + turn * 180 / Math.PI);
    scaleLayer(g.layer, g.base, d1 / Math.max(1, d0), g.base.cx + (a.x + b.x - g.a0.x - g.b0.x) / 2, g.base.cy + (a.y + b.y - g.a0.y - g.b0.y) / 2);
    requestRender();
    return;
  }
  if (e.pointerId !== g.id) return;
  const dx = p.x - g.start.x, dy = p.y - g.start.y;
  if (!g.moved) {
    if (Math.hypot(dx, dy) * scale < 4) return;
    g.moved = true;
    if (g.type === 'bg') { gesture = null; return; }
    if (g.type === 'move' && sel !== g.layer.id) { sel = g.layer.id; renderContext(); }
  }
  const l = g.layer, b = g.base;
  if (g.type === 'move') { l.x = b.x + dx; l.y = b.y + dy; snapMove(l); }
  else if (g.type === 'rotate') {
    const a0 = Math.atan2(g.start.y - b.cy, g.start.x - b.cx), a1 = Math.atan2(p.y - b.cy, p.x - b.cx);
    l.rot = snapAngle(b.rot + (a1 - a0) * 180 / Math.PI);
  } else if (g.type === 'scale') {
    const f = Math.hypot(p.x - b.cx, p.y - b.cy) / Math.max(1, Math.hypot(g.start.x - b.cx, g.start.y - b.cy));
    scaleLayer(l, b, f, b.cx, b.cy);
  } else if (g.type === 'width') resizeAxis(l, b, p, 'w');
  else if (g.type === 'height') resizeAxis(l, b, p, 'h');
  else if (g.type === 'tear') doc.length = clamp(Math.round(b.len + dy), MIN_H, MAX_HEIGHT);
  requestRender();
}
function onUp(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  const g = gesture;
  if (!g) return;
  if (g.type === 'pinch') { if (pointers.size < 2) endGesture(); return; }
  if (e.pointerId !== g.id) return;
  if (g.type === 'draw') { gesture = null; changed(); return; }
  if (g.type === 'bg') {
    gesture = null;
    if (e.type === 'pointerup' && sel) { sel = null; layoutOverlay(); renderContext(); }
    return;
  }
  if (e.type === 'pointercancel' && g.layer && g.base) {
    // The browser took over (page scroll): undo whatever the finger did to the layer.
    const original = g.before?.layers.find(x => x.id === g.layer.id);
    if (original) Object.assign(g.layer, snapLayer(original));
    gesture = null; showGuides([]); requestRender();
    return;
  }
  if (!g.moved && e.type === 'pointerup') {
    gesture = null;
    if (g.type === 'move' && !g.was) { sel = g.layer.id; layoutOverlay(); renderContext(); }
    else if (g.type === 'move' && g.layer.type === 'text') startEdit(g.layer);
    if (g.type === 'tear' && doc.length) { const before = snap(); doc.length = 0; pushHistory(before); changed(); toast('Papier ingekort.'); }
    return;
  }
  endGesture();
}
function endGesture() {
  const g = gesture;
  gesture = null;
  showGuides([]);
  if (g?.moved && g.before) pushHistory(g.before);
  changed();
}

// ---------- commands ----------
function changed() { requestRender(); saveDraft(); updateUndo(); }
function setProp(key, value) {
  const l = byId(editing || sel);
  if (!l) return;
  if (!editing) checkpoint();
  l[key] = value;
  changed(); renderTop(); renderContext();
  if (editing) { placeEditor(); ui.text.focus({preventScroll:true}); }
}
function removeLayer(id) {
  checkpoint();
  doc.layers = doc.layers.filter(l => l.id !== id);
  if (sel === id) sel = null;
  changed(); renderContext();
}
function duplicate() {
  const l = byId(sel);
  if (!l) return;
  const copy = {...snapLayer(l), id:uid(), x:l.x + 18, y:l.y + 18, header:false};
  addLayer(copy);
}
function reorder(step) {
  const i = doc.layers.findIndex(l => l.id === sel), j = i + step;
  if (i < 0 || j < 0 || j >= doc.layers.length) return;
  checkpoint();
  [doc.layers[i], doc.layers[j]] = [doc.layers[j], doc.layers[i]];
  changed();
}
// One send at a time, and the paper stays as it is until it has left.
let sending = false;
async function send() {
  if (sending) return;
  sending = true;
  ui.root.classList.add('is-sending');
  const root = ui.root;
  try { await sendNow(); }
  finally { sending = false; root.classList.remove('is-sending'); if (ui.send) { renderSend(); updateMeta(); } }
}
async function sendNow() {
  if (editing) commitEdit();
  if (drawMode) exitDraw();
  gesture = null; pointers.clear();
  const to = chosen(), rest = to.filter(r => !r.channel);
  if (!to.length) throw new Error('Kies eerst aan wie je het stuurt.');
  if (isEmpty()) throw new Error('Je papier is nog leeg.');
  if (tooLong()) throw new Error('Je papier is te lang.');
  await Promise.all(doc.layers.filter(l => l.type === 'image').map(l => { source(l); return imageCache.get(l.src)?.promise; }));
  // The slip is read from the paper on screen, never drawn a second time somewhere else:
  // Safari renders a hidden canvas a little differently. What you see is what is sent.
  const canvas = ui.canvas, out = rasterize(canvas, null);
  if (!out.ink) throw new Error('Er staat nog niets zichtbaars op je papier.');
  const bytes = pack(out.mono, WIDTH, out.height), thumb = thumbnail(canvas);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  // Channels first. Each one that has it is no longer chosen, so "Stuur" after a failure only
  // repeats the rest. The id makes a repeat after a lost answer harmless as well.
  const placed = [];
  for (const c of to.filter(r => r.channel)) {
    doc.key ??= uid() + uid(); saveDraft(true);
    const issue = await api(`/api/channels/${c.id}/issues`, {bitmap:btoa(binary), height:out.height, id:`web-${doc.key}-${checksum(bytes)}`});
    placed.push({...c, printers:issue.printers.total});
    doc.recipients = to.filter(r => !placed.some(p => p.id === r.id)).map(r => r.id);
  }
  const body = {recipient_ids:rest.filter(r => !r.group).map(r => r.id), group_ids:rest.filter(r => r.group).map(r => r.id), bitmap:btoa(binary), height:out.height};
  const {results} = rest.length ? await api('/api/messages', doc.only ? {...body, only:doc.only} : body) : {results:[]};
  const people = results.map(r => ({...r, self:r.recipient_id === ctx.state.session.user.id}));
  const sent = people.filter(r => r.id), failed = people.filter(r => r.error);
  for (const r of sent) keep(r.id, thumb);
  if (rest.length) localStorage.setItem('postfax.lastRecipient', rest.map(r => r.id).join(','));
  if (failed.length) {
    // Keep the paper, aimed at whoever did not get it, so "Stuur" only repeats those.
    const missed = failed.map(r => r.recipient_id);
    doc.only = missed;
    doc.recipients = rest.filter(r => r.group ? r.members.some(id => missed.includes(id)) : missed.includes(r.id)).map(r => r.id);
    saveDraft(true);
    ctx.sent?.();
    throw new Error(`Verstuurd naar ${names(sent)}. Niet gelukt voor ${names(failed)}: ${failed[0].error}`);
  }
  if (ui.root) await sendOff().catch(() => {});
  doc.recipients = rest.map(r => r.id);
  doc = {...freshDoc(), recipients:doc.recipients};
  history = []; future = []; sel = null;
  saveDraft(true);
  ctx.sent?.();
  if (!ui.root) return;  // left the page while it was sending
  ui.sheet.classList.remove('feed', 'thud');
  ui.root.classList.remove('sending-off');
  ui.sheet.querySelector('.send-postmark')?.remove();
  renderTop(); renderContext(); requestRender();
  showSent(to, people, placed);
}
// A postmark lands on the sheet, then it feeds away in jerks, like paper leaving a thermal printer.
async function sendOff() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  ui.root.classList.add('sending-off');
  const box = ui.sheet.getBoundingClientRect();
  const mark = document.createElement('div');
  mark.className = 'send-postmark';
  mark.setAttribute('aria-hidden', 'true');
  mark.style.top = `${clamp(innerHeight * .4 - box.top, 40, box.height - 150)}px`;
  mark.innerHTML = `<span>POSTFAX</span><strong>${esc(new Date().toLocaleDateString('nl-NL', {day:'numeric', month:'short'}).replace('.', '').toUpperCase())}</strong><span>VERSTUURD</span>`;
  ui.sheet.append(mark);
  await wait(200);
  ui.sheet.classList.add('thud');
  try { navigator.vibrate?.(35); } catch { /* not supported */ }
  await wait(380);
  ui.sheet.classList.add('feed');
  await wait(720);
}
function showSent(to, people, placed = []) {
  const sent = people.filter(r => r.id), now = sent.filter(r => r.state === 'authorized'), later = sent.filter(r => r.state !== 'authorized');
  const without = people.filter(r => r.no_printer), only = sent.length === 1 ? sent[0] : null, groups = to.filter(r => r.group);
  const how = only?.self
    ? (now.length ? 'Het komt nu uit je printer.' : 'Druk op de knop van je printer.')
    : only ? (now.length ? `Het komt nu uit de printer van ${only.name}.` : `Zodra ${only.name} op de knop drukt, komt het eruit.`)
    : [now.length && `Het komt nu uit de printer van ${names(now)}.`, later.length && `Bij ${names(later)} komt het eruit na een druk op de knop.`].filter(Boolean).join(' ');
  const papers = placed.map(c => c.printers ? `${c.name} gaat naar ${c.printers === 1 ? '1 printer' : `${c.printers} printers`}.` : `Geplaatst in ${c.name}. Er zijn nog geen abonnees met een printer.`).join(' ');
  const copy = esc([papers, groups.length && `Naar ${groups.map(g => g.name).join(' en ')}.`, how, without.length && `${names(without)} ${without.length > 1 ? 'hebben' : 'heeft'} nog geen printer.`].filter(Boolean).join(' '));
  ui.done.innerHTML = `<div class="sent-card"><h2>${sent.length ? 'VERSTUURD.' : 'GEPLAATST.'}</h2><p>${copy}</p><div class="actions"><button class="button red" data-cmp="sent-close">Nog iets maken</button>${sent.length ? '<a href="/sent" data-route class="button secondary">Verzonden</a>' : `<a href="/redactie/${esc(placed[0]?.id || '')}" data-route class="button secondary">Redactie</a>`}</div></div>`;
  ui.done.hidden = false;
}

const CMD = {
  undo, redo,
  'add-text': () => addText(),
  'add-photo': () => ui.file.click(),
  stickers: () => { if (editing) commitEdit(); ui.stickers.showModal(); },
  draw: () => enterDraw(),
  'draw-done': () => exitDraw(),
  'draw-undo': () => { if (liveDraw?.paths.length) { liveDraw.paths.pop(); liveBox(liveDraw); requestRender(); } else undo(); },
  pen: b => { pen.size = Number(b.dataset.size); renderTop(); },
  'pen-color': b => { pen.white = b.dataset.white === '1'; renderTop(); },
  clear: async () => {
    if (isEmpty() && !doc.length) return;
    if (!(await confirmAction('Nieuw vel?', 'Alles op dit papier wordt gewist. Met Ongedaan maken haal je het terug.', 'Wissen'))) return;
    checkpoint();
    doc.layers = [headerLayer()]; doc.length = 0; sel = null;
    delete doc.only;
    changed(); renderContext(); renderSend();
  },
  emoji: b => { ui.stickers.close(); addEmoji(b.dataset.char); },
  stamp: b => { ui.stickers.close(); addStamp(Number(b.dataset.i)); },
  shape: b => { ui.stickers.close(); addShape(b.dataset.kind); },
  'sheet-close': () => ui.stickers.close(),
  edit: () => startEdit(byId(sel)),
  done: () => commitEdit(),
  font: b => setProp('font', b.dataset.font),
  align: () => { const l = byId(editing || sel); setProp('align', {left:'center', center:'right', right:'left'}[l.align] || 'left'); },
  bold: () => setProp('bold', !byId(editing || sel).bold),
  invert: () => setProp('invert', !byId(editing || sel).invert),
  dither: b => setProp('dither', b.dataset.dither),
  fill: () => setProp('fill', !byId(sel).fill),
  flip: () => setProp('flip', !byId(sel).flip),
  fullwidth: () => {
    const l = byId(sel);
    checkpoint();
    if (l.type === 'image') l.h = l.h * WIDTH / l.w;
    l.w = WIDTH; l.x = 0; l.rot = 0;
    changed();
  },
  front: () => reorder(1),
  back: () => reorder(-1),
  dup: () => duplicate(),
  delete: () => removeLayer(sel),
  to: b => {
    const id = b.dataset.id, now = chosen().map(r => r.id);
    doc.recipients = now.includes(id) ? now.filter(x => x !== id) : [...now, id];
    delete doc.only;
    saveDraft(); renderSend(); updateMeta();
    ui.send.querySelector(`[data-id="${CSS.escape(id)}"]`)?.focus({preventScroll:true});
  },
  send: () => send(),
  'sent-close': () => { ui.done.hidden = true; },
};

// ---------- mount ----------
export function skeleton() {
  return `<div class="composer">
    <div class="cmp-top" id="cmp-top"></div>
    <div class="cmp-stage">
      <div class="paper-sheet" id="cmp-sheet">
        <div class="paper-print" id="cmp-print">
          <canvas id="cmp-canvas" width="${WIDTH}" height="${MIN_H}" aria-label="Je papier, precies zoals het geprint wordt"></canvas>
          <div class="cmp-hits" id="cmp-hits"></div>
          <div class="cmp-guides" id="cmp-guides"></div>
          <div class="cmp-sel" id="cmp-sel" hidden><button class="h h-del" data-handle="delete" aria-label="Verwijder">×</button><span class="h h-rot" data-handle="rotate" title="Draaien"></span><span class="h h-scale" data-handle="scale" title="Groter/kleiner"></span><span class="h h-width" data-handle="width" title="Breedte"></span><span class="h h-height" data-handle="height" title="Hoogte"></span></div>
          <textarea id="cmp-text" class="cmp-text" hidden rows="1" spellcheck="true" aria-label="Tekst"></textarea>
          <div class="cmp-hint" id="cmp-hint">Tik op <strong>Aa</strong> om te schrijven.</div>
        </div>
        <div class="paper-tear" id="cmp-tear"><span id="cmp-length"></span></div>
      </div>
    </div>
    <div class="cmp-bottom" id="cmp-bottom"><div class="cmp-context" id="cmp-context" hidden></div><div class="cmp-send" id="cmp-send"></div></div>
    <div class="cmp-done" id="cmp-done" hidden></div>
    <input type="file" id="cmp-file" accept="image/*" hidden>
    <dialog class="sheet" id="cmp-stickers" aria-label="Stickers">
      <div class="sheet-head"><strong>Stickers</strong><button class="tbtn" data-cmp="sheet-close">Sluit</button></div>
      <h4>Emoji</h4><div class="emoji-grid">${EMOJI.map(c => `<button data-cmp="emoji" data-char="${c}" aria-label="${c}">${c}</button>`).join('')}</div>
      <h4>Stempels</h4><div class="stamp-grid">${STAMPS.map((s, i) => `<button data-cmp="stamp" data-i="${i}" class="stamp f-${s.font} ${s.invert ? 'inv' : ''}">${esc(s.date ? 'DATUM' : s.text)}</button>`).join('')}</div>
      <h4>Vormen</h4><div class="shape-grid">${SHAPES.map(([k, label]) => `<button data-cmp="shape" data-kind="${k}"><span class="shape-icon s-${k}"></span>${label}</button>`).join('')}</div>
    </dialog>
  </div>`;
}

export function mount(root, context) {
  ctx = context;
  abort?.abort();
  abort = new AbortController();
  const signal = abort.signal;
  for (const [key, id] of Object.entries({root:'.composer', top:'#cmp-top', sheet:'#cmp-sheet', print:'#cmp-print', canvas:'#cmp-canvas', hits:'#cmp-hits', guides:'#cmp-guides', sel:'#cmp-sel', text:'#cmp-text', hint:'#cmp-hint', length:'#cmp-length', bottom:'#cmp-bottom', context:'#cmp-context', send:'#cmp-send', done:'#cmp-done', file:'#cmp-file', stickers:'#cmp-stickers'})) ui[key] = root.querySelector(id);
  if (!doc) doc = loadDraft() || freshDoc();
  const user = ctx.state.session.user;
  const to = new URLSearchParams(location.search).get('to');
  if (to) { doc.recipients = [to]; delete doc.only; }
  else if (!doc.recipients.length) doc.recipients = (localStorage.getItem('postfax.lastRecipient') || '').split(',').filter(Boolean);
  sel = null; editing = null; drawMode = false; gesture = null; pointers.clear();

  ui.sheet.addEventListener('pointerdown', onDown, {signal});
  window.addEventListener('pointermove', onMove, {signal});
  window.addEventListener('pointerup', onUp, {signal});
  window.addEventListener('pointercancel', onUp, {signal});
  // While a layer is being handled, the finger must not scroll the page.
  ui.sheet.addEventListener('touchmove', e => { if (gesture && gesture.type !== 'bg') e.preventDefault(); }, {passive:false, signal});
  ui.root.addEventListener('click', e => {
    if (e.target === ui.stickers) { ui.stickers.close(); return; }
    const b = e.target.closest('[data-cmp]');
    if (!b || b.disabled) return;
    e.preventDefault();
    Promise.resolve(CMD[b.dataset.cmp]?.(b)).catch(err => toast(err.message, 'error'));
  }, {signal});
  ui.root.addEventListener('input', e => {
    const el = e.target;
    if (el === ui.text) {
      const l = byId(editing);
      if (l) { l.text = el.value; placeEditor(); requestRender(); saveDraft(); }
      return;
    }
    if (!el.dataset.prop) return;
    const l = byId(editing || sel);
    if (!l) return;
    if (!inputSession && !editing) { checkpoint(); inputSession = true; }
    l[el.dataset.prop] = Number(el.value);
    if (editing) placeEditor();
    changed();
  }, {signal});
  ui.root.addEventListener('change', async e => {
    if (e.target.dataset.prop) inputSession = false;
    if (e.target === ui.file && ui.file.files[0]) {
      try { await addPhoto(ui.file.files[0]); } catch (err) { toast(err.message, 'error'); }
      ui.file.value = '';
    }
  }, {signal});
  ui.hits.addEventListener('focusin', e => { const id = e.target.dataset?.id; if (id && sel !== id && !gesture) { sel = id; layoutOverlay(); renderContext(); } }, {signal});
  ui.text.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); commitEdit(); } }, {signal});
  document.addEventListener('keydown', onKey, {signal});
  document.addEventListener('paste', onPaste, {signal});
  ui.sheet.addEventListener('dragover', e => { e.preventDefault(); ui.sheet.classList.add('drop'); }, {signal});
  ui.sheet.addEventListener('dragleave', () => ui.sheet.classList.remove('drop'), {signal});
  ui.sheet.addEventListener('drop', e => {
    e.preventDefault(); ui.sheet.classList.remove('drop');
    const file = [...(e.dataTransfer?.files || [])].find(f => f.type.startsWith('image/'));
    if (file) addPhoto(file).catch(err => toast(err.message, 'error'));
  }, {signal});
  resizer = new ResizeObserver(() => layoutOverlay());
  resizer.observe(ui.print);

  renderTop(); renderContext(); renderSend();
  requestRender();
  fontsReady.then(requestRender);
}
function onKey(e) {
  if (!ui.root?.isConnected || ui.stickers.open || sending) return;
  const tag = document.activeElement?.tagName;
  if (editing || /^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
  const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
  if (mod && key === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && key === 'y') { e.preventDefault(); redo(); return; }
  if (drawMode && e.key === 'Escape') { exitDraw(); return; }
  const l = byId(sel);
  if (!l) return;
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeLayer(l.id); }
  else if (mod && key === 'd') { e.preventDefault(); duplicate(); }
  else if (e.key === 'Enter' && l.type === 'text') { e.preventDefault(); startEdit(l); }
  else if (e.key === 'Escape') { sel = null; layoutOverlay(); renderContext(); }
  else if (e.key.startsWith('Arrow')) {
    e.preventDefault();
    if (Date.now() - nudgeAt > 800) checkpoint();
    nudgeAt = Date.now();
    const step = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowLeft') l.x -= step; if (e.key === 'ArrowRight') l.x += step;
    if (e.key === 'ArrowUp') l.y -= step; if (e.key === 'ArrowDown') l.y += step;
    changed();
  }
}
function onPaste(e) {
  if (!ui.root?.isConnected || editing || sending || /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;
  const file = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith('image/'));
  if (file) { e.preventDefault(); addPhoto(file).catch(err => toast(err.message, 'error')); return; }
  const text = e.clipboardData?.getData('text/plain');
  if (text?.trim()) { e.preventDefault(); try { addText(text.slice(0, 6000)); } catch (err) { toast(err.message, 'error'); } }
}
export function unmount() {
  if (!ui.root) return;
  if (editing) commitEdit();
  if (drawMode) { finishDraw(); drawMode = false; }
  document.body.classList.remove('composer-editing');
  abort?.abort(); resizer?.disconnect();
  saveDraft(true);
  for (const k of Object.keys(ui)) delete ui[k];
}
