// Small shared helpers for the PostFax web app.
export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const dateTime = new Intl.DateTimeFormat('nl-NL', {dateStyle:'medium', timeStyle:'short'});
const clock = new Intl.DateTimeFormat('nl-NL', {hour:'2-digit', minute:'2-digit', second:'2-digit'});
const day = new Intl.DateTimeFormat('nl-NL', {day:'numeric', month:'short'});
export const stamp = value => value ? dateTime.format(Number(value)) : '—';
export const clockTime = value => clock.format(Number(value));
export function logTime(value) {
  const d = new Date(Number(value));
  return d.toDateString() === new Date().toDateString() ? clock.format(d) : `${day.format(d)} ${clock.format(d)}`;
}
export function ago(value) {
  if (!value) return 'nooit';
  const s = Math.round((Date.now() - Number(value)) / 1000);
  if (s < 10) return 'zojuist';
  if (s < 60) return `${s} s geleden`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min geleden`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} uur geleden`;
  const d = Math.round(h / 24);
  return d === 1 ? 'gisteren' : `${d} dagen geleden`;
}
export const cm = mm => `${(Number(mm) / 10).toFixed(1).replace('.', ',')} cm`;

let csrf = null;
export const setCsrf = value => { csrf = value; };
export async function api(url, body, method = body ? 'POST' : 'GET') {
  const encoded = body === undefined ? undefined : JSON.stringify(body);
  if (encoded && encoded.length > 4200000) throw new Error('Dit is te groot om te versturen.');
  let res;
  try {
    res = await fetch(url, {method, headers: {'content-type':'application/json', ...(csrf ? {'x-csrf-token':csrf} : {})}, body: encoded, credentials:'same-origin'});
  } catch {
    throw new Error('Geen verbinding met PostFax. Controleer je internet.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON error page */ }
  if (!res.ok) throw new Error(data?.error || (res.status === 413 ? 'Dit is te groot om te versturen.' : `Er ging iets mis (${res.status}).`));
  return data;
}

let toastTimer;
export function toast(message, kind = '') {
  const el = $('#toast');
  el.textContent = message;
  el.className = `visible ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('visible'), kind === 'error' ? 7000 : 4500);
}

export function confirmAction(title, copy, okLabel = 'Bevestigen') {
  const dialog = $('#confirm-dialog');
  $('#confirm-title').textContent = title;
  $('#confirm-copy').textContent = copy;
  $('#confirm-ok').textContent = okLabel;
  dialog.returnValue = 'cancel';
  dialog.showModal();
  return new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), {once:true}));
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Gekopieerd.'); }
  catch { toast('Kopiëren lukte niet; selecteer de tekst handmatig.'); }
}

// Replace a region's HTML without destroying what the user is doing in it: skip while
// an input inside has focus, keep <details data-key> open and scroll positions.
export function patch(target, html) {
  const el = typeof target === 'string' ? $(target) : target;
  if (!el || el.__html === html) return;
  const active = document.activeElement;
  if (active && active !== document.body && el.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return;
  const open = new Set($$('details[data-key]', el).filter(d => d.open).map(d => d.dataset.key));
  const scrolls = new Map($$('[data-scroll-key]', el).map(s => [s.dataset.scrollKey, s.scrollTop]));
  el.__html = html;
  el.innerHTML = html;
  for (const d of $$('details[data-key]', el)) if (open.has(d.dataset.key)) d.open = true;
  for (const s of $$('[data-scroll-key]', el)) if (scrolls.has(s.dataset.scrollKey)) s.scrollTop = scrolls.get(s.dataset.scrollKey);
}

export function logList(logs, key = 'logs') {
  if (!logs?.length) return '<p class="empty small-copy">Nog geen logregels.</p>';
  return `<ol class="logs" data-scroll-key="${esc(key)}">${logs.map(l => `<li class="log ${esc(l.level)}"><time title="${esc(stamp(l.at))}">${esc(logTime(l.at))}</time><span class="log-src">${l.source === 'device' ? 'printer' : 'cloud'}</span><span class="log-msg">${esc(l.message)}</span></li>`).join('')}</ol>`;
}

export const ledInfo = desired => {
  const [effect = 'off', color = '#000000'] = String(desired || 'off').split('|');
  const c = color.toUpperCase();
  let label = 'Uit';
  if (effect !== 'off') {
    if (c === '#FFFFFF') label = effect === 'breathe' ? 'Wit ademend: wacht op koppeling' : 'Wit';
    else if (c === '#00CC66') label = effect === 'solid' ? 'Groen: er wacht post' : 'Groen ademend: aan het printen';
    else label = effect === 'solid' ? `Brandt ${c}: er wacht post` : effect === 'breathe' ? `Ademt ${c}` : `${effect} ${c}`;
  }
  return {effect, color: effect === 'off' ? '#3a3a3a' : c, label};
};

// Read any image the browser can decode (incl. HEIC on iPhones) into a JPEG data URL.
export async function imageFile(file, maxSide = 1600) {
  if (!file) throw new Error('Kies een afbeelding.');
  if (file.size > 25 * 1024 * 1024) throw new Error('Kies een afbeelding van maximaal 25 MB.');
  let image;
  try { image = await createImageBitmap(file, {imageOrientation:'from-image'}); }
  catch { throw new Error('Deze afbeelding kan je browser niet openen. Probeer een JPEG of PNG.'); }
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close?.();
  for (const quality of [0.85, 0.7, 0.55, 0.4]) {
    const data = canvas.toDataURL('image/jpeg', quality);
    if (data.length < 1200000) return data;
  }
  throw new Error('Deze afbeelding blijft te groot. Kies een kleinere foto.');
}

export const icons = {
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11.5 21 3l-7.5 18-2.5-7.5z"/><path d="M11 13.5 21 3"/></svg>',
  friends: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><circle cx="17" cy="9" r="2.5"/><path d="M16.5 14c3 0 5 1.8 5 5"/></svg>',
  sent: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 2.5h12v19l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6M9 16h3"/></svg>',
  printer: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 9V3h10v6"/><rect x="2.5" y="9" width="19" height="8" rx="1.5"/><path d="M7 14h10v7H7z"/><circle cx="18" cy="12" r=".6"/></svg>',
  wifi: '<svg class="wifi-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 8.5a15 15 0 0 1 20 0"/><path d="M5 12a10 10 0 0 1 14 0"/><path d="M8.5 15.5a5 5 0 0 1 7 0"/><circle cx="12" cy="19" r="1.3"/></svg>',
  admin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.7 6.3a4.2 4.2 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4.2 4.2 0 0 0 5.4-5.4l-2.7 2.7-2.4-.6-.6-2.4z"/></svg>',
};
