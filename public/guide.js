// The printer manual (/handleiding): what the button and the light do, how to set up,
// and what to do when something is off. Readable without an account.
// The facts follow the firmware: firmware/src/button.cpp, main.cpp, net.cpp and led.cpp.
import {esc} from './ui.js';

// The address a printer's hotspot page (field "PostFax API") is filled with when nobody changes it.
const DEFAULT_API = 'https://post-fax.vercel.app';
// Button timing, the same as firmware/include/slip_config.h.
const GAP_MS = 350, LONG_MS = 1500, PORTAL_MS = 5000;

// What the light means. The printer page shows the same rows in short.
export const LEDS = [
  {group:'gewoon', color:'', effect:'off', word:'uit', label:'Niets te doen'},
  {group:'gewoon', color:'#00CC66', effect:'solid', word:'brandt', label:'Post wacht', short:true, help:'Druk 1× om te printen.'},
  {group:'gewoon', color:'#00CC66', effect:'blink', word:'knippert', label:'Bezig met printen', short:true, help:'Meteen na je druk, tot de bon eruit is.'},
  {group:'gewoon', color:'#FF2E88', effect:'breathe', word:'ademt', label:'Iemand zwaait', short:true, help:'Druk 1× om terug te zwaaien. Na 3 minuten gaat hij uit.'},
  {group:'instellen', color:'#0040FF', effect:'breathe', word:'ademt', label:'Hotspot open', short:true, help:'Verbind je telefoon met Slip-XXXX.'},
  {group:'instellen', color:'#FFFFFF', effect:'breathe', word:'ademt', label:'Wacht op koppeling', short:true, help:'Koppel hem met de code van de bon.'},
  {group:'instellen', color:'#FFFFFF', effect:'flash3', word:'knippert 3×', label:'Hier ben ik', help:'Iemand koos Laat knipperen op de site.'},
  {group:'let op', color:'#FF0000', effect:'breathe', word:'ademt', label:'Geen wifi', short:true, help:'Hij blijft het zelf proberen.'},
  {group:'let op', color:'#FF8000', effect:'breathe', word:'ademt', label:'Geen server', short:true, help:'Wifi werkt, PostFax niet. Meestal is het zo weer goed.'},
  {group:'let op', color:'#A000FF', effect:'blink', word:'knippert snel', label:'Update', short:true, help:'Niet uitzetten.'},
];
export const ledDot = (l, big = false) => `<span class="led-dot ${l.effect}${big ? ' big' : ''}"${l.color ? ` style="--led:${l.color}"` : ''}></span>`;

// What a press does. `bars` draws the press over time: s = short tap, a number = seconds held.
export const presses = name => [
  {key:'1×', bars:['s'], text:'Print de oudste post. Gloeit hij roze? Dan zwaai je terug.'},
  {key:'2×', bars:['s', 's'], text:'Print alle post die wacht.'},
  {key:'2 tel', hold:true, bars:[2], text:`Zwaai naar ${name}: die printer gloeit roze.`},
  {key:'5 tel', hold:true, bars:[5], text:'Wifi-hotspot (blauw). Kort drukken print het wachtwoord.'},
];
export const pressChip = p => `<span class="press${p.hold ? ' hold' : ''}">${p.key}</span>`;

const host = origin => { try { return new URL(origin).host; } catch { return origin; } };
// The hotspot page already holds the right address unless this site runs somewhere else.
export function apiFieldHtml(origin) {
  if (origin === DEFAULT_API) return 'Laat <strong>PostFax API</strong> staan zoals het is.';
  return `Vul bij <strong>PostFax API</strong> in: <code>${esc(origin)}</code> <button class="link-button" data-action="copy" data-text="${esc(origin)}">Kopieer</button>`;
}

// A drawn QR code. It only looks like one: the real codes are on the printed slips.
function fakeQr(seed) {
  const n = 21, on = [];
  const nearEye = (x, y) => (x < 8 && y < 8) || (x >= n - 8 && y < 8) || (x < 8 && y >= n - 8);
  let s = seed;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    if (nearEye(x, y)) continue;
    if (x === 6 || y === 6 ? (x + y) % 2 === 0 : (s >> 16) & 1) on.push(`M${x} ${y}h1v1h-1z`);
  }
  const eye = (x, y) => `M${x} ${y}h7v7h-7zM${x + 1} ${y + 1}v5h5v-5zM${x + 2} ${y + 2}h3v3h-3z`;
  return `<svg class="hg-qr" viewBox="-1 -1 ${n + 2} ${n + 2}" aria-hidden="true"><path fill-rule="evenodd" d="${eye(0, 0)}${eye(n - 7, 0)}${eye(0, n - 7)}${on.join('')}"/></svg>`;
}

// A small drawn printer. `led` is one of LEDS; `paper` is markup that sticks out of the slot.
const printer = (led, paper = '', cls = '') => `<div class="hg-printer ${cls}" aria-hidden="true">
  ${paper ? `<div class="hg-out"><div class="hg-paper">${paper}</div></div>` : ''}
  <div class="hg-slot"></div><div class="hg-face"><span class="hg-led ${led.effect}"${led.color ? ` style="--led:${led.color}"` : ''}></span><span class="hg-btn"></span></div>
</div>`;
const phone = inner => `<div class="hg-phone" aria-hidden="true"><div class="hg-screen">${inner}</div></div>`;
const ledOf = label => LEDS.find(l => l.label === label);

const setupSlip = () => `<div class="hg-mono"><b>SLIP INSTELLEN</b><i></i>Netwerk: Slip-XXXX<br>Wachtwoord: ••••••••<br>Open 192.168.4.1<i></i></div>${fakeQr(7)}`;
const postSlip = (from = '@vriend', big = 'HOI!') => `<div class="hg-note"><div class="hg-note-head">POSTFAX VAN ${esc(from)}</div><div class="hg-note-big">${esc(big)}</div></div>`;

function setupSection(origin) {
  const blue = ledOf('Hotspot open');
  const steps = [
    [printer(blue), 'Zet hem aan.', 'De led wordt blauw: de hotspot <strong>Slip-XXXX</strong> is open.'],
    [printer(blue, setupSlip(), 'printing'), 'Druk op de knop.', 'Eén keer. Er komt een bon uit met het wifi-wachtwoord en een QR om te scannen.'],
    [phone(`<div class="hg-bar">Wifi</div><ul class="hg-wifi"><li>Thuis</li><li class="on">Slip-XXXX <span>✓</span></li><li>Buren-5G</li></ul>`), 'Verbind met <span class="nowrap">Slip-XXXX.</span>', 'De instelpagina opent vanzelf. Zo niet: ga naar <code>192.168.4.1</code>.'],
    [phone(`<div class="hg-bar">Slip</div><div class="hg-form"><span>Thuis</span><span>••••••••</span><label>PostFax API</label><span>${esc(host(origin))}</span><b>Save</b></div>`), 'Kies je wifi.', `Wachtwoord erbij. ${apiFieldHtml(origin)} Dan Save.`],
  ];
  return `<section class="hg-sec" id="hg-aan"><h2 class="bar">AANZETTEN</h2>
    <ol class="hg-strip">${steps.map(([art, title, text], i) => `<li><div class="hg-art">${art}</div><span class="hg-n">${i + 1}</span><h3>${title}</h3><p>${text}</p></li>`).join('')}</ol>
  </section>`;
}

function claimSection(origin, user) {
  const white = ledOf('Wacht op koppeling');
  return `<section class="hg-sec" id="hg-koppel"><h2 class="bar">KOPPELEN</h2>
    <div class="hg-two">
      <div class="hg-slipwrap">
        <p class="hg-led-line">${ledDot(white, true)}<span><strong>Led ademt wit</strong>, er komt een bon uit.</span></p>
        <div class="hg-shadow"><div class="hg-slip" aria-label="Voorbeeld van de koppelbon">
          <b class="hg-slip-big">HALLO!</b>
          <p>Dit is jouw PostFax. Koppel hem met deze code:</p>
          <div class="hg-code">ABCD EFGH</div>
          <p>Vul hem in op ${esc(host(origin))} bij Printer, of scan:</p>
          ${fakeQr(41)}
          <p>Nieuwe bon nodig? Druk op de knop.</p>
        </div></div>
      </div>
      <div>
        <ol class="hg-ways">
          <li><span><strong>Scan de QR</strong> met je telefoon.</span></li>
          <li><span><strong>Of typ de code</strong> bij Printer.</span></li>
          <li><span><strong>Of kies Dit is mijn printer</strong> als hij daar al staat.</span></li>
        </ol>
        <p class="small-copy">Bon kwijt? Druk op de knop, dan komt er een nieuwe.</p>
        ${user ? '<a class="button blue" href="/printer" data-route>Naar Printer</a>' : '<div class="actions"><a class="button yellow" href="/account?nieuw" data-route>Account maken</a><a class="button secondary" href="/account?inloggen" data-route>Inloggen</a></div>'}
      </div>
    </div>
  </section>`;
}

// The bars of one press over time, drawn to scale: 1 s = 1 unit.
const timing = p => `<span class="hg-timing" aria-hidden="true">${p.bars.map(b => b === 's' ? '<i class="tap"></i>' : `<i class="held" style="--s:${b}"></i>`).join('<i class="gap"></i>')}</span>`;

function buttonSection(name) {
  const flashes = [['#FFFFFF', 'Wit', 'ontvangen'], ['#FF2E88', 'Roze', 'lang ingedrukt'], ['#FF0000', 'Rood', 'offline: druk later nog eens']];
  const green = ledOf('Post wacht');
  return `<section class="hg-sec" id="hg-knop"><h2 class="bar">DE KNOP</h2>
    <div class="hg-two">
      <div class="hg-try" data-mode="post" data-queue="3" data-fresh data-name="${esc(name)}">
        <div class="hg-printer big">
          <div class="hg-out"><div class="hg-paper">${postSlip('@vriend', 'HOI!')}</div></div>
          <div class="hg-slot"></div>
          <div class="hg-face"><span class="hg-led ${green.effect}" style="--led:${green.color}"></span><button type="button" class="hg-btn hg-try-btn" aria-label="Knop van de printer: probeer hem"></button></div>
        </div>
        <div class="hg-meter" aria-hidden="true"><span class="hg-fill"></span><span class="hg-mark" style="--at:${LONG_MS / 6000}">2 tel</span><span class="hg-mark" style="--at:${PORTAL_MS / 6000}">5 tel</span></div>
        <p class="hg-readout" aria-live="polite">Er wacht post. Druk op de rode knop.</p>
      </div>
      <div>
        <dl class="hg-presses">${presses(esc(name)).map(p => `<dt>${pressChip(p)}${timing(p)}</dt><dd>${p.text}</dd>`).join('')}</dl>
        <h3 class="hg-h3">Na een druk flitst de led</h3>
        <ul class="hg-flashes">${flashes.map(([c, w, t]) => `<li><span class="led-dot big" style="--led:${c}"></span><span><strong>${w}</strong> ${t}</span></li>`).join('')}</ul>
      </div>
    </div>
  </section>`;
}

function ledSection() {
  const groups = [['gewoon', 'Gewoon'], ['instellen', 'Instellen'], ['let op', 'Let op']];
  return `<section class="hg-sec" id="hg-led"><h2 class="bar">DE LED</h2>
    <div class="hg-leds">${groups.map(([g, title]) => `<div class="hg-ledgroup${g === 'let op' ? ' warn' : ''}"><h3 class="hg-h3">${title}</h3><ul>
      ${LEDS.filter(l => l.group === g).map(l => `<li>${ledDot(l, true)}<div><strong>${l.label}</strong> <span class="hg-word">${l.word}</span>${l.help ? `<p>${l.help}</p>` : ''}</div></li>`).join('')}
    </ul></div>`).join('')}</div>
  </section>`;
}

function paperSection() {
  return `<section class="hg-sec" id="hg-papier"><h2 class="bar">PAPIER</h2>
    <div class="hg-paperrow">
      <div class="hg-roll" aria-hidden="true"><span class="hg-roll-w">58 MM</span><span class="hg-roll-tail"></span><span class="hg-roll-body"></span><span class="hg-roll-end"></span></div>
      <ul class="hg-facts">
        <li><strong>Thermisch papier, 58 mm breed.</strong> Geen inkt nodig.</li>
        <li><strong>Lege bon?</strong> Dan zit de rol andersom.</li>
        <li><strong>Bon stopt halverwege?</strong> Druk op de knop: hij print hem opnieuw.</li>
      </ul>
      <div class="hg-shadow tilt"><div class="hg-slip small" aria-label="Voorbeeld van een onderbroken bon"><div class="hg-mono">- - onderbroken - -<br>druk op de knop om<br>opnieuw te printen</div></div></div>
    </div>
  </section>`;
}

function troubleSection() {
  const rows = [
    [ledDot(ledOf('Geen wifi')), 'Rood', 'Geen wifi. Hij blijft het opgeslagen wifi proberen. Ander wifi? Houd de knop 5 tel vast.'],
    [ledDot(ledOf('Geen server')), 'Oranje', 'Wifi werkt, PostFax niet. Meestal is het zo weer goed.'],
    ['<span class="led-dot" style="--led:#FF0000"></span>', 'Rode flits na een druk', 'Hij was offline en deed niets. Druk opnieuw als hij weer verbonden is.'],
    [ledDot(ledOf('Hotspot open')), 'Blauw, maar niet nodig', 'Houd de knop 2 tel vast. Of wacht: na 3 minuten probeert hij zelf je wifi weer.'],
    ['<span class="hg-ico">↻</span>', 'Herstart tijdens het printen', 'De voeding is te zwak. Gebruik een adapter van minstens 2 A.'],
    ['<span class="hg-ico">□</span>', 'Lege bon', 'De rol zit andersom.'],
  ];
  return `<section class="hg-sec" id="hg-hulp"><h2 class="bar">PROBLEMEN</h2>
    <dl class="hg-trouble">${rows.map(([icon, title, text]) => `<div><dt>${icon}<strong>${title}</strong></dt><dd>${text}</dd></div>`).join('')}</dl>
    <details class="hg-reset"><summary>Alles wissen</summary>
      <p>Houd de knop ingedrukt terwijl je de stroom erop zet, 10 tel, tot de led rood knippert. Wifi en instellingen zijn dan weg; de printer blijft van jou. Daarna stel je hem opnieuw in, vanaf stap 1.</p>
    </details>
  </section>`;
}

export function guidePage({user, friendName, origin}) {
  const toc = [['hg-aan', 'Aanzetten'], ['hg-koppel', 'Koppelen'], ['hg-knop', 'De knop'], ['hg-led', 'De led'], ['hg-papier', 'Papier'], ['hg-hulp', 'Problemen']];
  return `<div class="page hg">
    <div class="page-top"><h1 class="inked">HANDLEIDING.</h1></div>
    <nav class="hg-toc" aria-label="Inhoud">${toc.map(([id, label], i) => `<button type="button" data-action="hg-jump" data-to="${id}"><b>${i + 1}</b>${label}</button>`).join('')}</nav>
    ${setupSection(origin)}${claimSection(origin, user)}${buttonSection(friendName || 'je vriend')}${ledSection()}${paperSection()}${troubleSection()}
  </div>`;
}

export const guideActions = {
  'hg-jump': async b => document.getElementById(b.dataset.to)?.scrollIntoView({behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'}),
};

// ---------- try the button: the drawn printer reacts like the real one ----------
const green = ledOf('Post wacht'), blue = ledOf('Hotspot open');
let held = null, pending = null;

function setLed(box, led) {
  const el = box.querySelector('.hg-led');
  el.className = `hg-led ${led ? led.effect : 'off'}`;
  if (led?.color) el.style.setProperty('--led', led.color); else el.style.removeProperty('--led');
}
function restLed(box) {
  if (box.dataset.mode === 'portal') setLed(box, blue);
  else setLed(box, Number(box.dataset.queue) > 0 ? green : null);
}
function flash(box, color, times = 1) {
  const el = box.querySelector('.hg-led');
  for (let i = 0; i < times; i++) setTimeout(() => {
    el.style.setProperty('--flash', color); el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 220);
  }, i * 380);
}
function say(box, chip, text) {
  box.querySelector('.hg-readout').innerHTML = `${chip ? `<span class="press">${chip}</span> ` : ''}${text}`;
}
function feed(box, markup) {
  const paper = box.querySelector('.hg-paper');
  paper.innerHTML = markup;
  paper.classList.remove('feed'); void paper.offsetWidth; paper.classList.add('feed');
  setLed(box, ledOf('Bezig met printen'));
  setTimeout(() => { if (box.isConnected) restLed(box); }, 1600);
}
function refill(box) {
  setTimeout(() => {
    if (!box.isConnected || Number(box.dataset.queue) > 0) return;
    box.dataset.queue = 2;
    if (box.dataset.mode !== 'portal') restLed(box);
  }, 4000);
}

function pressed(box, kind) {
  const name = box.dataset.name, queue = Number(box.dataset.queue);
  if (box.dataset.mode === 'portal') {
    if (kind === 'long') { box.dataset.mode = 'post'; flash(box, '#FFFFFF', 2); setTimeout(() => box.isConnected && restLed(box), 800); return say(box, '2 tel', 'Hotspot dicht. Hij verbindt weer met je wifi.'); }
    feed(box, setupSlip());
    return say(box, kind === 'double' ? '2×' : '1×', 'Hotspot open, dus: de bon met het wifi-wachtwoord.');
  }
  if (kind === 'long') { flash(box, '#FF2E88'); return say(box, '2 tel', `Gezwaaid. Bij ${esc(name)} gloeit de led nu roze.`); }
  flash(box, '#FFFFFF');
  if (!queue) return say(box, kind === 'double' ? '2×' : '1×', 'Er wacht geen post.');
  if (kind === 'single') {
    box.dataset.queue = queue - 1;
    feed(box, postSlip());
    say(box, '1×', queue > 1 ? `De oudste post. Nog ${queue - 1} over.` : 'De laatste post.');
  } else {
    box.dataset.queue = 0;
    feed(box, postSlip('@vriend', 'HOI!') + postSlip('@vriend', 'XO'));
    say(box, '2×', 'Alle post die wacht.');
  }
  if (!Number(box.dataset.queue)) refill(box);
}

function holdTick() {
  if (!held) return;
  const ms = performance.now() - held.start;
  held.box.querySelector('.hg-fill').style.width = `${Math.min(ms / 6000, 1) * 100}%`;
  if (ms >= PORTAL_MS && !held.portal) {
    held.portal = true;
    held.box.dataset.mode = 'portal';
    restLed(held.box);
    say(held.box, '5 tel', 'Hotspot open: verbind met Slip-XXXX. Kort drukken print het wachtwoord.');
  }
  requestAnimationFrame(holdTick);
}
function down(btn) {
  if (held) return;
  const box = btn.closest('.hg-try');
  const second = pending?.box === box;
  if (pending) clearTimeout(pending.timer);
  pending = null;
  held = {box, btn, start: performance.now(), second, portal: false};
  box.removeAttribute('data-fresh');
  btn.classList.add('down');
  requestAnimationFrame(holdTick);
}
function up() {
  if (!held) return;
  const {box, btn, start, second, portal} = held, ms = performance.now() - start;
  held = null;
  btn.classList.remove('down');
  box.querySelector('.hg-fill').style.width = '0';
  if (portal) return;
  if (ms >= LONG_MS) return pressed(box, 'long');
  if (second) return pressed(box, 'double');
  pending = {box, timer: setTimeout(() => { pending = null; if (box.isConnected) pressed(box, 'single'); }, GAP_MS)};
}

document.addEventListener('pointerdown', event => {
  const btn = event.target.closest('.hg-try-btn');
  if (!btn || event.button > 0) return;
  event.preventDefault();
  btn.setPointerCapture?.(event.pointerId);
  down(btn);
});
document.addEventListener('pointerup', up);
document.addEventListener('pointercancel', up);
document.addEventListener('keydown', event => {
  if (event.repeat || !['Enter', ' '].includes(event.key) || !event.target.closest?.('.hg-try-btn')) return;
  event.preventDefault();
  down(event.target);
});
document.addEventListener('keyup', event => {
  if (!['Enter', ' '].includes(event.key) || !event.target.closest?.('.hg-try-btn')) return;
  event.preventDefault();
  up();
});
// Holding a finger on the drawing must not open the phone's text-selection menu.
document.addEventListener('contextmenu', event => { if (event.target.closest?.('.hg-try-btn')) event.preventDefault(); });
