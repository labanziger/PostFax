import {$, $$, esc, api, setCsrf, toast, confirmAction, copyText, patch, logList, ago, stamp, cm, ledInfo, imageFile, icons} from './ui.js';
import {admin, adminPage, loadAdmin, refreshAdmin, adminActions, adminForms, adminChanges} from './admin.js';
import * as composer from './composer.js';
import * as keepsakes from './keepsakes.js';
import * as groups from './groups.js';
import * as channels from './channels.js';
import {guidePage, guideActions, LEDS, ledDot, presses, pressChip, apiFieldHtml} from './guide.js';

const state = {
  session:null, friends:[], devices:[], dispatch:[], unclaimed:[], users:[], sims:[], waves:[], groups:[], joining:null, maker:false, channels:[], newsroom:[], channelSearch:'', channelResults:null, reading:null, desk:null, search:'',
  thumbs:new Map(), celebrate:new Set(), shownWaves:new Set(),
  authMode: localStorage.getItem('postfax.known') ? 'login' : 'register', avatar:undefined, claimTried:false,
};
const paperMm = height => height / 8 + 12.5;
const errors = {
  printer_busy:'De printer bleef te lang bezet.', paper_out:'Het papier was op.', no_wifi:'De wifi viel weg.',
  download_failed:'De printer kon de afdruk niet downloaden.', download_incomplete:'De download werd onderbroken.',
  size_mismatch:'De bestandsgrootte klopte niet.', connection_lost:'De verbinding viel weg.',
  terminal_event_timeout:'De printer bevestigde niet op tijd.', device_rebooted:'De printer herstartte tijdens het printen.',
  backend_restart:'De server herstartte tijdens het printen.', cleared_by_admin:'Gestopt via beheer.',
  bitmap_missing_or_invalid:'Het afdrukbestand ontbrak.', withdrawn:'Ingetrokken door de afzender.',
  printer_removed:'De printer werd ontkoppeld.', blocked:'Contact geblokkeerd.', friendship_revoked:'Vriendschap verwijderd.',
};
const errorText = code => errors[code] || `Printerfout: ${code}`;
function sentStatus(m) {
  if (m.state === 'printed') return ['green', 'Geprint'];
  if (m.state === 'discarded') return ['', m.error === 'withdrawn' ? 'Ingetrokken' : m.error === 'owner_confirmed_physical_output' ? 'Geprint' : 'Weggegooid'];
  if (['authorized','dispatched','accepted','printing'].includes(m.state)) return ['blue', 'Wordt geprint'];
  if (m.state === 'pending') return ['yellow', 'Wacht op de knop'];
  return ['red', 'Probleem'];
}
const badge = ([cls, label]) => `<span class="badge ${cls}">${esc(label)}</span>`;

// ---------- routing ----------
const ALIASES = {'/printing-room':'/send', '/dispatch':'/sent', '/press':'/printer', '/claim':'/printer'};
const route = (path = location.pathname) => path.startsWith('/admin') ? '/admin' : path.startsWith('/groep/') ? '/groep' : path.startsWith('/abonnement/') ? '/abonnement' : path.startsWith('/redactie') ? '/redactie' : ALIASES[path] || path;
const TITLES = {'/':'PostFax','/send':'Stuur iets — PostFax', '/friends':'Vrienden — PostFax', '/groep':'Groep — PostFax', '/abonnement':'Abonnement — PostFax', '/redactie':'Redactie — PostFax', '/sent':'Verzonden — PostFax', '/printer':'Printer — PostFax', '/account':'Account — PostFax', '/admin':'Beheer — PostFax', '/simulator':'Proefprinters — PostFax', '/handleiding':'Handleiding — PostFax'};

const firstName = u => String(u?.display_name || u?.username || '?').split(' ')[0];
const buzz = pattern => { try { navigator.vibrate?.(pattern); } catch { /* not supported */ } };
function avatar(user, large = false) {
  return user.avatar
    ? `<img class="avatar ${large ? 'large' : ''}" src="${esc(user.avatar)}" alt="">`
    : `<span class="avatar ${large ? 'large' : ''}" aria-hidden="true">${esc((user.display_name || user.username || '?')[0].toUpperCase())}</span>`;
}

function shell() {
  const user = state.session?.user, page = route(), current = ['/groep','/abonnement','/redactie'].includes(page) ? '/friends' : page;
  const incoming = state.friends.filter(f => f.relationship === 'pending' && f.requester !== user?.id).length + state.groups.filter(g => g.state === 'invited').length;
  const waiting = state.devices.reduce((n, d) => n + d.queue.length, 0);
  const waved = state.waves.some(w => w.direction === 'in' && !w.seen_at);
  const nav = user ? [['/send','Stuur','send'], ['/friends','Vrienden','friends', incoming, waved], ['/sent','Verzonden','sent'], ['/printer','Printer','printer', waiting || (state.devices.length ? 0 : '!')], ...(state.session.admin ? [['/admin','Beheer','admin']] : [])] : [];
  const link = ([href, label, icon, count, dot], cls) => `<a href="${href}" data-route class="${cls}" ${current === href ? 'aria-current="page"' : ''}>${cls === 'tab' ? icons[icon] : ''}<span>${label}</span>${count ? `<span class="count">${esc(count)}</span>` : dot ? '<span class="wave-dot" title="Iemand zwaaide naar je"></span>' : ''}</a>`;
  patch('#site-header', `<div class="masthead">
    <a href="/" data-route class="brand" aria-label="PostFax">POSTFAX</a>
    <nav class="main-nav" aria-label="Hoofdnavigatie">${nav.map(n => link(n, 'nav')).join('')}</nav>
    ${user ? `<a href="/account" data-route class="account-link" aria-label="Account">${avatar(user)}<span class="account-name">@${esc(user.username)}</span></a>` : current === '/' ? '<a href="/account?inloggen" data-route class="button small">Inloggen</a>' : ''}
  </div>`);
  // patch() skips identical markup: polls call shell() every few seconds, and replacing
  // the tab bar mid-tap would swallow the tap on a phone.
  patch('#tabbar', user ? nav.map(n => link(n, 'tab')).join('') : '');
  document.body.classList.toggle('has-tabbar', !!user);
  patch('#site-footer', `<a href="/" data-route class="brand">POSTFAX</a><nav class="footer-links" aria-label="Meer"><a href="/handleiding" data-route class="footer-help">? Handleiding &amp; hulp</a>${user && state.session.simulator ? '<a href="/simulator" data-route>Proefprinters</a>' : ''}</nav>`);
}
const pageTop = title => `<div class="page-top"><h1 class="inked">${title}</h1></div>`;

// ---------- pages ----------
const shortDate = (t = Date.now()) => new Date(t).toLocaleDateString('nl-NL', {day:'numeric', month:'short'}).replace('.', '').toUpperCase();
function frontPage() {
  return `<section class="front-hero"><div class="hero-inner">
    <div class="hero-text">
      <h1 class="inked">STUUR<br><span class="cutout">PAPIER.</span></h1>
      <p class="hero-copy">Schrijf, teken of plak een foto. Het rolt uit de bonprinter van een vriend.</p>
      <div class="actions"><a class="button yellow big" href="/account?nieuw" data-route>Account maken</a><a class="button ghost big" href="/account?inloggen" data-route>Inloggen</a></div>
    </div>
    <div class="hero-art" aria-hidden="true">
      <div class="art-postmark"><span>POSTFAX</span><strong>${esc(shortDate())}</strong><span>58 MM</span></div>
      <div class="art-machine">
        <div class="art-window"><div class="art-paper"><div class="paper-head">POSTFAX VAN @vriend · ${esc(shortDate())}</div><div class="paper-big">HOI!</div>
          <svg class="paper-doodle" viewBox="0 0 120 60"><circle cx="30" cy="30" r="22"/><path d="M21 25v2M39 25v2M20 36c6 7 14 7 20 0"/><path d="M70 40c4-14 10-22 14-22s6 7 2 12-12 8-6 12 14-4 20-14"/></svg></div></div>
        <div class="printer-illustration"><div class="printer-top"></div><div class="printer-face">POSTFAX<div class="printer-led"></div><div class="printer-button"></div></div></div>
      </div>
    </div>
  </div></section>
  <section class="how"><h2 class="bar">ZO WERKT HET</h2>
    <ol class="how-steps">
      <li><span class="how-n">1</span><div><h3>Koppel je printer.</h3><p>Zet hem aan en kies je wifi.</p></div></li>
      <li class="how-link" aria-hidden="true"></li>
      <li class="how-even"><span class="how-n">2</span><div><h3>Voeg een vriend toe.</h3><p>Zoek op gebruikersnaam.</p></div></li>
      <li class="how-link rev" aria-hidden="true"></li>
      <li><span class="how-n">3</span><div><h3>Stuur iets.</h3><p>Bij je vriend wordt de led groen. Eén druk op de knop en het komt eruit.</p></div></li>
    </ol><p class="how-more"><a class="button yellow big" href="/handleiding" data-route>Lees de handleiding</a></p></section>`;
}

function authPage() {
  const params = new URLSearchParams(location.search), invite = params.get('invite') || '';
  if (!state.authTouched && (invite || params.has('nieuw'))) state.authMode = 'register';
  if (!state.authTouched && params.has('inloggen')) state.authMode = 'login';
  const register = state.authMode === 'register', claiming = location.pathname === '/claim', joining = route() === '/groep', reading = route() === '/abonnement';
  return `<div class="page"><div class="auth-grid"><div class="auth-intro"><h1 class="inked">${claiming ? 'BIJNA<br>GEKOPPELD.' : joining ? 'BIJNA IN<br>DE GROEP.' : reading ? 'BIJNA<br>ABONNEE.' : register ? 'ACCOUNT<br>MAKEN.' : 'INLOGGEN.'}</h1>${claiming ? '<p>Log in of maak een account. Daarna is de printer van jou.</p>' : joining ? '<p>Log in of maak een account. Daarna kun je meedoen.</p>' : reading ? '<p>Log in of maak een account. Daarna kun je je abonneren.</p>' : ''}</div>
  <div class="panel"><div class="auth-tabs" role="tablist"><button data-action="auth-tab" data-mode="login" class="${!register ? 'active' : ''}">Inloggen</button><button data-action="auth-tab" data-mode="register" class="${register ? 'active' : ''}">Nieuw hier</button></div>
  <form data-form="auth">
    ${register ? '<label class="field"><span>Jouw naam</span><input name="display_name" required maxlength="48" autocomplete="name" placeholder="Hoe mogen vrienden je noemen?"></label>' : ''}
    <label class="field"><span>Gebruikersnaam</span><input name="username" required minlength="3" maxlength="24" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="bijvoorbeeld laurens">${register ? '<div class="form-help">3–24 letters, cijfers of _.</div>' : ''}</label>
    <label class="field"><span>Wachtwoord</span><input type="password" name="password" required minlength="${register ? 8 : 1}" maxlength="128" autocomplete="${register ? 'new-password' : 'current-password'}">${register ? '<div class="form-help">Minimaal 8 tekens.</div>' : ''}</label>
    ${register && state.session.invite_required ? `<label class="field"><span>Uitnodigingscode</span><input name="invite_code" required autocomplete="off" autocapitalize="characters" value="${esc(invite)}" placeholder="Van je vriend"></label>` : ''}
    <button class="button red wide" type="submit">${register ? 'Maak mijn account' : 'Inloggen'}</button>
    <p class="form-error" id="auth-error" role="alert"></p>
  </form></div></div></div>`;
}

function sendPage() { return `<div class="send-page" id="composer-root">${composer.skeleton()}</div>`; }

function contactCard(user) {
  const relation = user.relationship, me = state.session.user.id;
  let buttons = '';
  if (relation === 'accepted') buttons = `<a href="/send?to=${user.id}" data-route class="button small red">Stuur post</a><button class="button small wave-btn" data-action="wave" data-id="${user.id}" data-name="${esc(firstName(user))}"><span aria-hidden="true">👋</span> Zwaai</button>`;
  else if (relation === 'pending' && user.requester === me) buttons = `<span class="badge yellow">Verzoek verstuurd</span><button class="link-button" data-action="friend" data-id="${user.id}" data-kind="cancel">Intrekken</button>`;
  else if (relation === 'pending') buttons = `<button class="button small blue" data-action="friend" data-id="${user.id}" data-kind="accept">Accepteren</button><button class="button small secondary" data-action="friend" data-id="${user.id}" data-kind="decline">Afwijzen</button>`;
  else if (relation === 'blocked') buttons = user.blocked_by === me ? `<span class="badge red">Geblokkeerd</span><button class="link-button" data-action="friend" data-id="${user.id}" data-kind="unblock">Deblokkeren</button>` : '<span class="badge">Niet beschikbaar</span>';
  else buttons = `<button class="button small" data-action="friend" data-id="${user.id}" data-kind="request">Vrienden worden</button>`;
  const printer = relation === 'accepted' ? (user.has_printer ? `<span class="chip ${user.printer_online ? 'ok' : ''}">${user.printer_online ? 'Printer online' : 'Printer offline'}</span>` : '<span class="chip">Nog geen printer</span>') : '';
  const wave = relation === 'accepted' && state.waves.find(w => w.friend_id === user.id);
  const waveLine = wave ? `<p class="wave-line small-copy">${wave.direction === 'in' ? `👋 Zwaaide naar je · ${esc(ago(wave.created_at))}` : `👋 Jij zwaaide · ${esc(ago(wave.created_at))}`}</p>` : '';
  return `<article class="contact"><div class="contact-header">${avatar(user, true)}<div><h3>${esc(user.display_name)}</h3><div class="username">@${esc(user.username)}</div></div></div>${user.bio ? `<p>${esc(user.bio)}</p>` : ''}${printer ? `<div class="chips">${printer}</div>` : ''}${waveLine}<div class="actions">${buttons}</div>${relation === 'accepted' ? `<details data-key="f-${user.id}"><summary class="small-copy">Meer</summary><div class="actions"><button class="link-button" data-action="friend" data-id="${user.id}" data-kind="remove">Vriend verwijderen</button><button class="link-button" data-action="friend" data-id="${user.id}" data-kind="block">Blokkeren</button></div></details>` : ''}</article>`;
}
function friendsContent() {
  const me = state.session.user.id;
  const incoming = state.friends.filter(f => f.relationship === 'pending' && f.requester !== me);
  const friends = state.friends.filter(f => f.relationship === 'accepted');
  const other = state.friends.filter(f => !['accepted','declined'].includes(f.relationship) && !incoming.includes(f));
  return `${incoming.length ? `<h2 class="section-title">VRIENDSCHAPSVERZOEK</h2><div class="friends-grid">${incoming.map(contactCard).join('')}</div>` : ''}
    ${friends.length ? `<h2 class="section-title">VRIENDEN / ${friends.length}</h2><div class="friends-grid">${friends.map(contactCard).join('')}</div>` : ''}
    ${other.length ? `<h2 class="section-title">VERSTUURD & GEBLOKKEERD</h2><div class="friends-grid">${other.map(contactCard).join('')}</div>` : ''}`;
}
function searchResults() {
  const strangers = state.users.filter(u => !u.relationship || u.relationship === 'declined');
  if (strangers.length) return strangers.map(contactCard).join('');
  return `<p class="empty small-copy">${!state.users.length ? 'Niemand gevonden.' : 'Iedereen die je kunt vinden, staat hierboven al.'}</p>`;
}
function friendsPage() {
  return `<div class="page">${pageTop('VRIENDEN.')}<div id="friends-content">${friendsContent()}</div>
  <div id="groups-content">${groups.section(state)}</div>
  <div id="channels-content">${channels.section(state)}</div>${channels.searchBlock(state)}
  <h2 class="section-title">VRIEND ZOEKEN</h2><form data-form="search" class="friend-search"><label class="visually-hidden" for="user-search">Zoek</label><input id="user-search" class="search-input" value="${esc(state.search)}" type="search" maxlength="48" placeholder="Naam of @gebruikersnaam" autocapitalize="none"><button class="button" type="submit">Zoek</button></form><div id="search-results" class="friends-grid">${searchResults()}</div></div>`;
}

const ACTIVE = ['authorized','dispatched','accepted','printing'];
function progress(m) {
  if (m.state === 'discarded') return '';
  const printing = ACTIVE.includes(m.state), printed = m.state === 'printed', waiting = m.state === 'pending';
  const step = (label, cls) => `<li class="${cls}"><span class="step-dot"></span><span>${label}</span></li>`;
  return `<ol class="track" aria-label="Voortgang">${step('Verstuurd', 'done')}${step(waiting ? 'Wacht op knop' : 'Bij printer', waiting ? 'now' : 'done')}${step(printing ? 'Printen…' : 'Geprint', printing ? 'now' : printed ? 'done' : '')}</ol>`;
}
const WITHDRAWABLE = ['pending','authorized','failed','uncertain'];
// One press on "Stuur" can make several messages (one per printer): they show as one post.
function sends() {
  const map = new Map();
  for (const m of state.dispatch) map.has(m.send_id) ? map.get(m.send_id).push(m) : map.set(m.send_id, [m]);
  return [...map.values()];
}
const list = names => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} en ${names.at(-1)}`;
function sentTo(ms) {
  const groupNames = [...new Set(ms.map(m => m.group_name).filter(Boolean))], people = ms.filter(m => !m.group_name).map(firstName);
  if (ms.length === 1 && !groupNames.length) return ms[0].display_name;
  return list([...groupNames, ...(people.length > 3 ? [...people.slice(0, 2), `${people.length - 2} anderen`] : people)]);
}
function sentThumb(m, printed) {
  const src = slipSrc(m), mark = printed ? '<span class="printed-stamp" aria-hidden="true">Geprint</span>' : '';
  return src
    ? `<button type="button" class="sent-thumb" data-action="view-slip" data-id="${m.id}" aria-label="Bekijk wat je stuurde"><img src="${esc(src)}" alt="" loading="lazy">${mark}</button>`
    : `<div class="sent-thumb" title="Geen voorbeeld bewaard"><span class="sent-thumb-empty" aria-hidden="true">✉</span>${mark}</div>`;
}
const attemptNote = m => m.error && m.state !== 'printed' && m.state !== 'discarded' ? `<div class="small-copy warn-text">Vorige poging: ${esc(errorText(m.error))} Het staat weer klaar.</div>` : '';
const withdrawLink = (m, label = 'Intrekken') => WITHDRAWABLE.includes(m.state) ? `<button class="link-button" data-action="withdraw" data-id="${m.id}">${label}</button>` : '';
function sentItem(ms) {
  const [m] = ms, party = ms.some(x => state.celebrate.has(x.id)), many = ms.length > 1;
  const printed = ms.filter(x => sentStatus(x)[1] === 'Geprint').length, gone = ms.every(x => x.state === 'discarded');
  const cls = gone ? 'discarded' : !many ? m.state : '', src = ms.find(slipSrc) || m;
  const meta = `<div class="small-copy muted">${esc(stamp(m.created_at))} · ~${esc(cm(paperMm(m.height)))}${!many && m.printed_at && m.state === 'printed' ? ` · geprint ${esc(ago(m.printed_at))}` : ''}</div>`;
  const status = many ? [printed === ms.length ? 'green' : '', `${printed} van ${ms.length} geprint`] : sentStatus(m);
  const body = many
    ? `<ul class="sent-people">${ms.map(x => `<li><span>${esc(x.display_name)}</span>${badge(sentStatus(x))}${withdrawLink(x)}${attemptNote(x)}</li>`).join('')}</ul>`
    : `${progress(m)}${attemptNote(m)}${withdrawLink(m)}`;
  return `<li class="sent-item ${esc(cls)} ${party ? 'just-printed' : ''}">${sentThumb(src, printed === ms.length)}
    <div class="sent-body"><div class="sent-main"><strong>Aan ${esc(sentTo(ms))}</strong>${badge(status)}</div>${meta}${body}</div></li>`;
}
function sentList() {
  if (!state.dispatch.length) return '<div class="empty"><p>Je hebt nog niets verstuurd.</p><a class="button red" href="/send" data-route>Maak iets</a></div>';
  return `<ul class="sent-list">${sends().map(sentItem).join('')}</ul>`;
}
// The server keeps a copy for the sender (since the end of 2026); older posts may only
// have the thumbnail this browser kept when you sent them.
const slipSrc = m => m.preview ? `/api/messages/${m.id}/preview.png` : state.thumbs.get(m.id) || null;
function showSlip(m) {
  const ms = state.dispatch.filter(x => x.send_id === m.send_id), to = ms.length > 1 || m.group_name ? sentTo(ms) : firstName(m);
  const dialog = $('#slip-dialog'), src = slipSrc(m), status = ms.length > 1 ? `${ms.length} printers` : sentStatus(m)[1];
  const local = !m.preview;
  dialog.innerHTML = `<div class="slip-view">
    <div class="slip-view-head"><div><h2 id="slip-title">AAN ${esc(to.toUpperCase())}.</h2><p class="small-copy">${esc(stamp(m.created_at))} · ~${esc(cm(paperMm(m.height)))} · ${esc(status)}</p></div><button class="slip-close" data-action="slip-close" aria-label="Sluiten">✕</button></div>
    <div class="slip-scroll" tabindex="0"><div class="slip-paper"><img src="${esc(src)}" alt="Wat je aan ${esc(to)} stuurde"></div></div>
    ${local ? '<p class="small-copy muted">Dit is het begin van je bericht, zoals deze browser het bewaarde.</p>' : ''}
  </div>`;
  dialog.showModal();
}
function sentPage() {
  return `<div class="page narrow">${pageTop('VERZONDEN.')}<div id="sent-list">${sentList()}</div></div>`;
}

const paperLabel = p => ({ok:'Ja', near_end:'Bijna op', out:'Op', unknown:'Onbekend'})[p] || 'Onbekend';
// ---------- printer page: status, settings, wifi, help ----------
// Quick picks for the mail colour; any other colour comes from the colour picker.
const MAIL_COLORS = [['#00CC66','Groen'], ['#FFC800','Geel'], ['#00C8C8','Turquoise'], ['#FFFFFF','Wit']];
// The colours the printer already uses for something else (see LEDS in guide.js).
const SYSTEM_COLORS = [[225,'blauw','de hotspot'], [0,'rood','geen wifi'], [30,'oranje','geen server'], [278,'paars','een update'], [335,'roze','een zwaai']];
function hsv(hex) {
  const n = parseInt(hex.slice(1), 16), [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map(v => v / 255);
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  const h = !d ? 0 : max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  return {h:(h + 360) % 360, s:max ? d / max : 0, v:max};
}
// A warning when the chosen colour could be mistaken for a system colour, or is too dark.
function colorWarning(hex) {
  const {h, s, v} = hsv(hex);
  if (v < 40 / 255) return {block:true, text:'Te donker: de led lijkt dan uit. Kies een lichtere kleur.'};
  if (s < .18) return {text:'Wit ademt ook als de printer wacht op koppeling. Dat zie je alleen bij een nieuwe printer, dus meestal is dat geen probleem.'};
  if (s < .45) return null;
  const near = SYSTEM_COLORS.find(([hue]) => Math.min(Math.abs(h - hue), 360 - Math.abs(h - hue)) < 16);
  return near ? {text:`Lijkt op ${near[1]}: dat betekent ook ${near[2]}. Je kunt hem gewoon kiezen, maar dan is het lastiger te zien wat er aan de hand is.`} : null;
}
const swatchName = hex => MAIL_COLORS.find(([c]) => c === hex)?.[1];
let brightTimer;
const percent = v => `${Math.round(v / 255 * 100)}%`;
const hotspotName = d => `Slip-${String(d.id).slice(-4).toUpperCase()}`;
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const wifiWord = rssi => rssi == null ? '—' : rssi > -67 ? 'Goed' : rssi > -80 ? 'Matig' : 'Zwak';
// What the owner just changed, shown until the printer reports it back (or 45 s pass).
const optimistic = new Map();
function settingsOf(d) {
  const mine = optimistic.get(d.id), base = {...(d.settings || {})};
  if (!mine) return base;
  for (const [key, {value, at}] of Object.entries(mine)) {
    if (Date.now() - at > 45000 || JSON.stringify(base[key]) === JSON.stringify(value)) delete mine[key];
    else base[key] = value;
  }
  return base;
}
const busyPrinting = d => d.queue.some(m => ACTIVE.includes(m.state));

// What is wrong right now, in words, with what to do about it. The most urgent first.
function troubles(d) {
  const set = settingsOf(d), list = [];
  if (!d.online) list.push({kind:'bad', title:`Je printer is offline${d.state_at ? ` (laatst gezien ${ago(d.state_at)})` : ''}.`, body:`Kijk naar de led. <b>Uit</b>: geen stroom, controleer de stekker. <b>Rood</b>: geen wifi; hij blijft het zelf proberen. <b>Oranje</b>: wifi werkt, de server niet; meestal is dat zo over. <b>Blauw</b>: de hotspot staat open; verbind met <b>${esc(hotspotName(d))}</b> en kies je wifi.`, link:['hg-hulp','Alle oplossingen']});
  if (d.paper === 'out') list.push({kind:'bad', title:'Het papier is op.', body:'Leg een nieuwe rol van 58 mm erin, met de glanzende kant naar de printkop. Je post blijft bewaard.'});
  else if (d.paper === 'near_end') list.push({kind:'warn', title:'Het papier is bijna op.', body:'Leg alvast een nieuwe rol klaar.'});
  if (d.queue.some(m => m.error === 'device_rebooted')) list.push({kind:'warn', title:'Je printer herstartte tijdens het printen.', body:`Bijna altijd is de voeding te zwak voor donkere stukken. Gebruik een adapter van minstens 2 A en een korte, dikke kabel.${set.power_save ? ' Zuinig printen staat al aan.' : ' Of zet <b>zuinig printen</b> aan: dat trekt minder stroom.'}`, fix: set.power_save || !d.online ? null : ['power_save', 'Zuinig printen aanzetten']});
  if (d.online && d.rssi != null && d.rssi <= -80) list.push({kind:'warn', title:'Het wifi-signaal is zwak.', body:'Zet de printer dichter bij de router of een versterker. Bij zwak signaal mislukken downloads vaker.'});
  if (d.auto_print && d.queue.some(m => m.state === 'pending' && Number(m.attempts) >= 3)) list.push({kind:'warn', title:'Automatisch printen gaf het op.', body:'Een bericht mislukte drie keer. Druk op <b>Print nu</b> of op de knop van de printer om het nog eens te proberen.'});
  return list;
}
function troubleHtml(d) {
  const list = troubles(d);
  if (!list.length) return '';
  return `<div class="trouble-list">${list.map(t => `<div class="trouble ${t.kind}" role="status"><strong>${t.title}</strong><p>${t.body}</p>${t.fix || t.link ? `<div class="actions">${t.fix ? `<button class="button small" data-action="setting" data-id="${d.id}" data-key="${t.fix[0]}" data-value="true">${t.fix[1]}</button>` : ''}${t.link ? `<a class="link-button" href="/handleiding#${t.link[0]}" data-route>${t.link[1]} →</a>` : ''}</div>` : ''}</div>`).join('')}</div>`;
}

function queueItem(m) {
  const active = ACTIVE.includes(m.state);
  return `<li class="queue-item"><div><strong>${m.channel_name ? `Abonnement ${esc(m.channel_name)}` : `Van ${esc(m.sender_name || m.sender || '?')}${m.group_name ? ` aan ${esc(m.group_name)}` : ''}`}</strong><div class="small-copy muted">${esc(ago(m.created_at))} · ~${esc(cm(paperMm(m.height)))}</div>${m.error && !active ? `<div class="small-copy warn-text">${esc(errorText(m.error))}</div>` : ''}</div>
    <div class="actions">${active ? badge(['blue','Wordt geprint']) : `<button class="button small" data-action="resolve" data-kind="print" data-id="${m.id}">Print nu</button><button class="link-button" data-action="resolve" data-kind="discard" data-id="${m.id}">Weggooien</button>`}</div></li>`;
}
function statusCard(d) {
  const pending = d.queue.filter(m => m.state === 'pending').length, glow = d.designated && d.online && ledIdle(d) && !d.quiet_now ? glowingWave() : null;
  const set = settingsOf(d), off = d.online ? '' : 'disabled';
  let led = ledInfo(d.desired_led);
  if (led.effect !== 'off') led = {...led, label: busyPrinting(d) ? 'Aan het printen' : 'Er wacht post'};
  if (glow) led = {effect:'breathe', color:'#FF2E88', label:'Roze: er wordt naar je gezwaaid'};
  if (d.quiet_now) led = {effect:'off', color:'#3a3a3a', label:'Nachtrust: de led blijft uit'};
  if (!d.online) led = {effect:'off', color:'#3a3a3a', label:'Offline'};
  const brightness = set.led_max == null ? 1 : Math.max(.25, set.led_max / 255);
  return `<article class="device-card">${glow ? `<div class="glow-note"><span class="led-dot breathe" style="--led:#FF2E88"></span><span><strong>${esc(firstName(glow))} zwaait.</strong> Druk kort op de knop om terug te zwaaien.</span></div>` : ''}
    <div class="device-head"><span class="led-dot big ${esc(led.effect)}" style="--led:${esc(led.color)};opacity:${led.effect === 'off' ? 1 : brightness}" title="${esc(led.label)}"></span>
      <div><h2>${esc(d.name)}</h2><div class="chips"><span class="chip ${d.online ? 'ok' : 'bad'}">${d.online ? 'Online' : 'Offline'} · ${esc(ago(d.state_at))}</span>${d.printer === 'busy' ? '<span class="chip warn">Bezig</span>' : ''}${d.quiet_now ? `<span class="chip">🌙 Nachtrust tot ${esc(hhmm(set.quiet?.to ?? 420))}</span>` : ''}</div></div></div>
    <div class="device-stats"><div><small>POST WACHT</small><strong>${d.queue.length}</strong></div><div><small>PAPIER</small><strong>${paperLabel(d.paper)}</strong></div><div><small>WIFI</small><strong>${wifiWord(d.rssi)}</strong></div></div>
    ${troubleHtml(d)}
    ${d.queue.length ? `<h3 class="section-title">POST VOOR JOU</h3><ul class="queue">${d.queue.map(queueItem).join('')}</ul>${pending > 1 ? `<button class="button small red" data-action="device" data-kind="print_all" data-id="${d.id}" ${off}>Print alles (${pending})</button>` : ''}` : ''}
    <label class="switch-row"><span><strong>Automatisch printen</strong><br><span class="small-copy">${d.auto_print ? 'Nieuwe post komt meteen uit de printer.' : 'De led gaat aan en jij drukt op de knop.'}</span></span><input type="checkbox" class="switch" data-action="device-auto" data-id="${d.id}" ${d.auto_print ? 'checked' : ''}></label>
  </article>`;
}

function settingsPanel(d) {
  const set = settingsOf(d), offline = !d.online, color = set.mail_color || '#00CC66', quiet = set.quiet || {on:false, from:1380, to:420};
  const level = set.led_max ?? 128, friends = state.friends.filter(f => f.relationship === 'accepted'), auto = lastFriend();
  const times = sel => Array.from({length:48}, (_, i) => i * 30).map(m => `<option value="${m}" ${m === sel ? 'selected' : ''}>${hhmm(m)}</option>`).join('');
  const onPrinter = offline ? '<span class="chip">Kan alleen als de printer online is</span>' : '';
  return `<section class="panel settings" aria-labelledby="set-${d.id}"><h2 id="set-${d.id}">INSTELLINGEN.</h2>
    <div class="set-group"><h3>Licht</h3>
      <div class="set-row"><div class="set-label"><strong>Helderheid</strong><span class="small-copy muted">Voor alle lichtjes van de printer, ook die van de hotspot, een storing of een zwaai. ${onPrinter}</span></div>
        <div class="bright"><span class="led-dot" id="bright-dot-${d.id}" style="--led:${color};opacity:${Math.max(.2, level / 255)}"></span>
          <input type="range" class="range" min="8" max="255" step="1" value="${level}" data-led-max data-id="${d.id}" aria-label="Helderheid" aria-valuetext="${percent(level)}" style="--fill:${(level - 8) / 247 * 100}%" ${offline ? 'disabled' : ''}>
          <output id="bright-out-${d.id}">${percent(level)}</output></div></div>
      <div class="set-row"><div class="set-label"><strong>Kleur als er post wacht</strong><span class="small-copy muted">Kies een snelle kleur of tik op Eigen kleur. Op de led kan een kleur iets anders uitvallen dan op je scherm.</span></div>
        <div class="color-pick"><div class="swatches" role="radiogroup" aria-label="Kleur">${MAIL_COLORS.map(([c, label]) => `<button type="button" role="radio" aria-checked="${c === color}" class="swatch ${c === color ? 'on' : ''}" style="--sw:${c}" data-action="setting" data-id="${d.id}" data-key="mail_color" data-value="${c}"><span></span>${label}</button>`).join('')}
          <label class="swatch custom ${swatchName(color) ? '' : 'on'}" style="--sw:${color}"><span></span>${swatchName(color) ? 'Eigen kleur' : `Eigen kleur <code>${color}</code>`}<input type="color" value="${color.toLowerCase()}" data-mail-color data-id="${d.id}" aria-label="Kies een eigen kleur"></label></div>
          <p class="color-warn small-copy" id="color-warn-${d.id}" role="status">${colorWarning(color)?.text || ''}</p></div></div>
      <div class="set-row"><div class="set-label"><strong>Zo laat hij het zien</strong></div>
        <div class="seg" role="group" aria-label="Effect">${[['solid','Brandt'], ['breathe','Ademt']].map(([v, label]) => `<button type="button" class="seg-btn ${set.mail_effect === v || (!set.mail_effect && v === 'solid') ? 'on' : ''}" data-action="setting" data-id="${d.id}" data-key="mail_effect" data-value="${v}"><span class="led-dot ${v}" style="--led:${color}"></span>${label}</button>`).join('')}</div></div>
    </div>
    <div class="set-group"><h3>Nachtrust</h3>
      <label class="switch-row"><span><strong>'s Nachts rustig</strong><br><span class="small-copy">De led blijft uit en hij print niets vanzelf. Post wacht tot de ochtend, of tot je zelf op de knop drukt.</span></span><input type="checkbox" class="switch" data-action="quiet-toggle" data-id="${d.id}" ${quiet.on ? 'checked' : ''}></label>
      ${quiet.on ? `<div class="quiet-times"><label>Van <select data-quiet="from" data-id="${d.id}">${times(quiet.from)}</select></label><label>tot <select data-quiet="to" data-id="${d.id}">${times(quiet.to)}</select></label></div>` : ''}
    </div>
    <div class="set-group"><h3>Printen</h3>
      <label class="switch-row"><span><strong>Zuinig printen</strong><br><span class="small-copy">Verwarmt minder puntjes tegelijk. Trager, maar het trekt minder stroom. Zet dit aan als hij herstart tijdens het printen. ${onPrinter}</span></span><input type="checkbox" class="switch" data-action="setting-switch" data-key="power_save" data-id="${d.id}" ${set.power_save ? 'checked' : ''} ${offline ? 'disabled' : ''}></label>
    </div>
    <div class="set-group"><h3>Knop</h3>
      <div class="set-row"><div class="set-label"><strong>2 tel vasthouden zwaait naar</strong><span class="small-copy muted">Die printer gloeit dan 3 minuten roze.</span></div>
        <label class="visually-hidden" for="wave-${d.id}">Zwaai naar</label><select id="wave-${d.id}" class="select" data-wave-to data-id="${d.id}"><option value="">Wie je het laatst sprak${auto ? ` (nu ${esc(firstName(auto))})` : ''}</option>${friends.map(f => `<option value="${f.id}" ${set.wave_to === f.id ? 'selected' : ''}>${esc(f.display_name)}</option>`).join('')}</select></div>
    </div>
    <div class="set-group"><h3>Naam</h3>
      <form data-form="rename" data-id="${d.id}" class="inline-form"><label class="field"><span class="visually-hidden">Naam</span><input name="name" value="${esc(d.name)}" maxlength="32" required aria-label="Naam van de printer"></label><button class="button small" type="submit">Opslaan</button></form>
    </div>
  </section>`;
}

function wifiPanel(d) {
  const ap = esc(hotspotName(d));
  return `<section class="panel wifi-panel"><h2>WIFI.</h2>
    <div class="wifi-now">${icons.wifi}<div><strong>${d.ssid ? esc(d.ssid) : d.online ? 'Verbonden' : 'Niet verbonden'}</strong><div class="small-copy muted">${d.online ? `Signaal ${wifiWord(d.rssi).toLowerCase()}${d.rssi != null ? ` (${d.rssi} dBm)` : ''}` : 'Je printer is nu offline.'}</div></div></div>
    <details class="hotspot-what" data-key="hotspot-${d.id}"><summary>Wat is de hotspot?</summary>
      <p>Je printer kan zelf een klein wifi-netwerk maken: <strong>${ap}</strong>. Dat heet de hotspot. Je gebruikt hem alleen om de printer met je wifi te verbinden, bijvoorbeeld na een verhuizing of een nieuwe router. Via de hotspot kun je niets printen of kapotmaken: je kiest er alleen een wifi-netwerk.</p>
      <ol class="hotspot-steps">
        <li><span><b>Open de hotspot.</b> Met de knop hieronder, of houd de knop van de printer 5 tellen vast. De led ademt blauw.</span></li>
        <li><span><b>Verbind je telefoon met ${ap}.</b> Het wachtwoord? Druk één keer kort op de knop, dan print hij het, met een QR-code om te scannen.</span></li>
        <li><span><b>Kies je wifi.</b> De pagina opent vanzelf; zo niet, ga naar <code>192.168.4.1</code>. Kies je netwerk, vul het wachtwoord in en tik op Opslaan.</span></li>
        <li><span><b>Klaar.</b> De led gaat uit en hij is weer online. Zet je telefoon terug op je eigen wifi.</span></li>
      </ol>
      <p class="small-copy muted">Alleen 2,4 GHz-netwerken werken. Niemand op de hotspot? Na 3 minuten probeert hij zelf weer je oude wifi. Per ongeluk open? Houd de knop 2 tellen vast.</p>
    </details>
    <div class="actions"><button class="button small blue" data-action="device" data-kind="open_portal" data-id="${d.id}" ${d.online ? '' : 'disabled'}>Ander wifi kiezen</button>${d.online ? '' : '<span class="small-copy muted">Offline? Houd de knop van de printer 5 tellen vast.</span>'}</div>
  </section>`;
}

const uptime = ms => { if (ms == null) return '—'; const m = Math.floor(ms / 60000); return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} uur ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor(m % 1440 / 60)} uur`; };
function deviceFacts(d) {
  const i = d.info || {}, set = settingsOf(d);
  return [['Naam', d.name], ['Printer-id', d.id], ['Firmware', d.fw || '?'], ['Board', d.board || '?'], ['Wifi', d.ssid ? `${d.ssid} (${d.rssi ?? '?'} dBm)` : '—'], ['IP-adres', i.ip || '—'], ['MAC', i.mac || '—'],
    ['Aan sinds', uptime(i.uptime_ms)], ['Laatste herstart', i.reset_label || '—'], ['Vrij geheugen', i.free_heap ? `${Math.round(i.free_heap / 1024)} kB` : '—'], ['Laatst gezien', stamp(d.state_at)], ['Gekoppeld sinds', stamp(i.created_at)],
    ['Helderheid', set.led_max == null ? '—' : `${percent(set.led_max)} (${set.led_max})`], ['Zuinig printen', set.power_save ? 'aan' : 'uit'], ['Hotspot', hotspotName(d)]];
}
function toolsPanel(d) {
  const off = d.online ? '' : 'disabled';
  return `<details class="tools" data-key="tools-${d.id}"><summary>Voor probleemoplossing</summary>
    <p class="small-copy muted">Hier staat techniek die je normaal niet nodig hebt. Handig als iemand je helpt.</p>
    <dl class="facts">${deviceFacts(d).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd class="mono">${esc(v)}</dd></div>`).join('')}</dl>
    <div class="actions"><button class="button small" data-action="export-logs" data-id="${d.id}">Logboek exporteren</button><button class="button small secondary" data-action="copy-facts" data-id="${d.id}">Info kopiëren</button></div>
    <h3 class="tools-h">Testen</h3>
    <div class="actions">
      <button class="link-button" data-action="device" data-kind="identify" data-id="${d.id}" ${off}>Laat de led knipperen</button>
      <button class="link-button" data-action="device" data-kind="ping" data-id="${d.id}" ${off}>Verbinding testen</button>
      <button class="link-button" data-action="device" data-kind="get_state" data-id="${d.id}" ${off}>Status ophalen</button>
      <button class="link-button" data-action="device" data-kind="reboot" data-id="${d.id}" ${off}>Herstarten</button>
    </div>
    <h3 class="tools-h">Logboek</h3>${logList(d.logs, `dl-${d.id}`)}${state.session.admin ? `<a href="/admin/${d.id}" data-route class="link-button">Volledig logboek →</a>` : ''}
    <h3 class="tools-h">Firmware</h3>
    <p class="small-copy">Updates komen vanzelf via PostFax. Heeft iemand je een firmwarebestand gestuurd? Open de hotspot, ga naar <code>192.168.4.1</code> en kies onderaan <b>Geavanceerd → Firmware installeren</b>. Gebruik alleen een bestand voor <b>${esc(d.board || 'jouw board')}</b>.</p>
    <h3 class="tools-h">Opruimen</h3>
    <div class="actions">${d.queue.length ? `<button class="link-button" data-action="device" data-kind="discard_all" data-id="${d.id}">Alle post weggooien</button>` : ''}<button class="link-button danger" data-action="device" data-kind="remove" data-id="${d.id}">Printer ontkoppelen</button></div>
  </details>`;
}
function deviceCard(d) {
  return `<div class="device" id="device-${d.id}">${statusCard(d)}${settingsPanel(d)}${wifiPanel(d)}${toolsPanel(d)}</div>`;
}
const devicesHtml = () => state.devices.map(deviceCard).join('');
const setupSteps = () => `<ol class="setup-steps">
      <li>Zet de printer aan. De led wordt blauw en hij opent het wifi-netwerk <strong>Slip-XXXX</strong>.</li>
      <li>Verbind je telefoon met dat netwerk. Wachtwoord nodig? Druk één keer op de knop, dan print hij het.</li>
      <li>Kies je eigen wifi. ${apiFieldHtml(location.origin)}</li>
      <li>De led ademt wit en er komt een koppelbon uit. Je printer verschijnt dan hier.</li>
    </ol><p class="form-help">Later een ander wifi? Houd de knop 5 seconden vast.</p>`;
function unclaimedHtml() {
  if (!state.unclaimed.length) return `${state.devices.length ? '' : setupSteps()}<div class="searching"><span class="pulse"></span><p class="small-copy">Zoeken naar je printer…</p></div>`;
  return `<ul class="found-list">${state.unclaimed.map(d => `<li><div><strong>${esc(d.name)}</strong><div class="small-copy muted mono">${esc(d.id)} · ${esc(ago(d.state_at))}</div></div><button class="button small blue" data-action="adopt" data-id="${d.id}">Dit is mijn printer</button></li>`).join('')}</ul>
    <p class="form-help">Meerdere printers? Druk op de knop van de jouwe: hij print een bon met zijn code.</p>`;
}
function addPrinterHtml(code) {
  const has = state.devices.length > 0;
  return `<div id="printer-unclaimed">${unclaimedHtml()}</div>
    <form data-form="claim" class="claim-form"><label class="field"><span>Of typ de code van de bon</span><input name="code" class="code-input" value="${esc(code)}" maxlength="40" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" placeholder="ABCD EFGH" required></label><button class="button blue" type="submit">Koppelen</button></form>
    ${has ? `<details data-key="setup"><summary>Wifi instellen</summary>${setupSteps()}</details>` : ''}`;
}
// Mail beats waves: the printer only glows pink while it has no post waiting or printing.
const ledIdle = d => String(d.desired_led || 'off').split('|')[0] === 'off';
// The newest wave to me that still glows on my printer (3 min) and that I did not answer.
function glowingWave() {
  for (const w of state.waves) {
    if (w.direction !== 'in' || !w.delivered || Date.now() - Number(w.created_at) > 180000) continue;
    if (state.waves.some(o => o.direction === 'out' && o.friend_id === w.friend_id && Number(o.created_at) >= Number(w.created_at))) continue;
    return w;
  }
  return null;
}
// Who a long press waves to: the friend you were last in touch with (the server decides the same way).
function lastFriend() {
  const accepted = state.friends.filter(f => f.relationship === 'accepted');
  const times = new Map(accepted.map(f => [f.id, 0]));
  for (const w of state.waves) if (times.has(w.friend_id)) times.set(w.friend_id, Math.max(times.get(w.friend_id), Number(w.created_at)));
  for (const m of state.dispatch) { const f = accepted.find(f => f.username === m.recipient); if (f) times.set(f.id, Math.max(times.get(f.id), Number(m.created_at))); }
  return accepted.sort((a, b) => times.get(b.id) - times.get(a.id) || a.display_name.localeCompare(b.display_name))[0] || null;
}
function buttonGuide() {
  const friend = lastFriend(), name = friend ? esc(firstName(friend)) : 'je vriend';
  const mine = state.devices.find(d => d.designated) || state.devices[0], set = mine ? settingsOf(mine) : {};
  const wave = set.wave_to && state.friends.find(f => f.id === set.wave_to);
  // The legend follows this printer's own colour for "post waiting".
  const legend = LEDS.filter(l => l.short).map(l => ['Post wacht', 'Bezig met printen'].includes(l.label) && set.mail_color ? {...l, color:set.mail_color, effect:l.label === 'Post wacht' ? (set.mail_effect || 'solid') : l.effect} : l);
  return `<section class="panel button-guide"><h2>KNOP &amp; LED.</h2>
    <div class="guide-grid"><dl class="press-list">
      ${presses(wave ? esc(firstName(wave)) : name).map(p => `<dt>${pressChip(p)}</dt><dd>${p.text}</dd>`).join('')}
    </dl><ul class="led-legend">
      ${legend.map(l => `<li>${ledDot(l)}${l.label}</li>`).join('')}
    </ul></div></section>`;
}
// The way to the manual: big, because that is where most answers are.
const helpBanner = () => `<a class="help-banner" href="/handleiding" data-route><span class="help-q" aria-hidden="true">?</span><span><small>Hulp nodig?</small><strong>HANDLEIDING &amp; PROBLEMEN OPLOSSEN →</strong></span></a>`;
function printerPage() {
  const code = new URLSearchParams(location.search).get('code') || '', has = state.devices.length > 0;
  if (!has) return `<div class="page narrow">${pageTop('PRINTER KOPPELEN.')}<section class="panel add-printer first" id="printer-add">${addPrinterHtml(code)}</section>${helpBanner()}</div>`;
  return `<div class="page narrow">${pageTop('PRINTER.')}
    <div id="printer-next">${nextStepHtml()}</div>
    <div id="printer-devices">${devicesHtml()}</div>
    ${helpBanner()}
    <div id="printer-guide">${buttonGuide()}</div>
    <details class="add-more" data-key="add-printer" ${code ? 'open' : ''}><summary>Nog een printer koppelen</summary><section class="panel add-printer" id="printer-add">${addPrinterHtml(code)}</section></details></div>`;
}
// A new account's next step after the printer: a friend to send to.
function nextStepHtml() {
  if (state.friends.some(f => f.relationship === 'accepted')) return '';
  return `<a class="next-step" href="/friends" data-route><span>Volgende stap</span><strong>VOEG EEN VRIEND TOE →</strong></a>`;
}

function accountPage() {
  const u = state.session.user;
  return `<div class="page narrow">${pageTop(`HOI ${esc(u.display_name.split(' ')[0])}.`)}
  <section class="panel"><form data-form="profile"><div class="contact-header">${avatar(u, true)}<strong class="mono">@${esc(u.username)}</strong></div>
    <label class="field"><span>Naam</span><input name="display_name" value="${esc(u.display_name)}" required maxlength="48" autocomplete="name"></label>
    <label class="field"><span>Over jou</span><textarea name="bio" maxlength="280">${esc(u.bio)}</textarea></label>
    <label class="field"><span>Profielfoto</span><input id="avatar-upload" type="file" accept="image/*"><div class="form-help" id="avatar-info">Maximaal 25 MB.</div></label>
    <label class="check"><input type="checkbox" name="discoverable" ${u.discoverable ? 'checked' : ''}> Anderen mogen mij vinden</label>
    <button class="button blue" type="submit">Opslaan</button></form></section>
  ${installed() ? '' : `<section class="panel mint"><h2>ALS APP.</h2><p class="small-copy" id="install-copy">${installCopy()}</p>${deferredInstall ? '<button class="button small" data-action="install">Installeer PostFax</button>' : ''}</section>`}
  <section class="panel"><h2>WACHTWOORD.</h2><form data-form="password"><label class="field"><span>Huidig wachtwoord</span><input name="current" type="password" required autocomplete="current-password"></label><label class="field"><span>Nieuw wachtwoord</span><input name="password" type="password" required minlength="8" maxlength="128" autocomplete="new-password"></label><button class="button" type="submit">Wijzigen</button></form></section>
  <button class="button secondary" data-action="logout">Uitloggen</button></div>`;
}
let deferredInstall = null;
const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const installCopy = () => /iphone|ipad/i.test(navigator.userAgent) ? 'Tik in Safari op Deel en kies "Zet op beginscherm".' : deferredInstall ? 'Zet PostFax op je beginscherm.' : 'Kies in het browsermenu "App installeren" of "Toevoegen aan startscherm".';

function simulatorPage() {
  return `<div class="page">${pageTop('PROEFPRINTERS.')}<form data-form="sim-create" class="friend-search"><input class="search-input" name="name" maxlength="32" placeholder="Naam, bijv. Keukentafel"><button type="submit" class="button red">+ Proefprinter</button></form><div id="sim-content" class="sim-grid">${simCards()}</div></div>`;
}
function simCards() {
  if (!state.sims.length) return '<div class="empty">Maak een proefprinter en koppel hem via de printerpagina.</div>';
  return state.sims.map(sim => `<article class="sim-card"><span class="eyebrow">${esc(sim.id)}</span><h2>${esc(sim.name)}</h2><div class="chips"><span class="chip ${sim.online ? 'ok' : 'bad'}">${sim.online ? 'Online' : 'Offline'}</span><span class="chip">Papier: ${esc(sim.paper)}</span></div>
    <div class="sim-control-panel"><span class="sim-led ${sim.led.effect !== 'off' ? 'on' : ''} ${esc(sim.led.effect)}"></span><div class="actions">${[['short','Klik'],['double','Dubbelklik'],['long','Lang']].map(([k, l]) => `<button class="button small" data-action="sim-control" data-id="${sim.id}" data-kind="${k}">${l}</button>`).join('')}</div></div>
    <div class="actions">${[[sim.online ? 'offline' : 'online', sim.online ? 'Offline' : 'Online'], [sim.paper === 'out' ? 'paper_ok' : 'paper_out', sim.paper === 'out' ? 'Papier erin' : 'Papier op'], ['reboot','Herstart'], [sim.speed === 'fast' ? 'normal_speed' : 'fast_speed', sim.speed === 'fast' ? 'Normale snelheid' : 'Snel']].map(([k, l]) => `<button class="button small secondary" data-action="sim-control" data-id="${sim.id}" data-kind="${k}">${l}</button>`).join('')}</div>
    <div class="sim-output">${sim.printed.slice().reverse().map(item => `<div class="sim-paper"><img src="${esc(item.url)}" alt="Proefafdruk" loading="lazy">${item.claim_url ? `<a href="${esc(item.claim_url)}" data-route class="button blue small">Gebruik deze bon</a>` : ''}</div>`).join('') || '<p class="small-copy">Nog niets geprint.</p>'}</div></article>`).join('');
}

// ---------- data ----------
async function loadSnapshot() {
  const before = new Map(state.dispatch.map(m => [m.id, m.state]));
  const {admin:isAdmin, ...data} = await api('/api/snapshot');
  Object.assign(state, data);
  // Someone may have become an admin, or stopped being one, while the page was open.
  state.session.admin = isAdmin; admin.me = state.session.user.id;
  state.loaded = true;
  const printed = state.dispatch.filter(m => before.has(m.id) && before.get(m.id) !== 'printed' && m.state === 'printed');
  for (const m of printed) state.celebrate.add(m.id);
  if (printed.length) celebrate(printed);
  checkWaves();
}
async function loadThumbs() { state.thumbs = await keepsakes.all(); }

// ---------- printed: your post just came out of a friend's printer ----------
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
async function celebrate(list) {
  const m = list[0], dialog = $('#printed-dialog');
  // Never cover a text edit, a drawing or another dialog: a toast is enough then.
  const busy = () => document.body.classList.contains('composer-editing') || !!$('.composer.is-drawing') || $$('dialog').some(d => d.open);
  const quietly = () => { toast(`Geprint bij ${firstName(m)}.`, 'party'); buzz([40, 60, 40]); };
  // The rest of a group follows quietly: one celebration per post is enough.
  const again = state.dispatch.some(x => x.send_id === m.send_id && !list.includes(x) && x.state === 'printed');
  if (busy() || again) return quietly();
  if (!state.thumbs.has(m.id)) { try { await loadThumbs(); } catch { /* no keepsake on this device */ } }
  if (busy()) return quietly();
  const self = m.recipient === state.session.user.username, thumb = state.thumbs.get(m.id);
  dialog.innerHTML = `<div class="printed-stage">
    <div class="pm-drop" aria-hidden="true"><div class="pm-slot"></div><div class="pm-window"><div class="pm-paper">${thumb ? `<img src="${esc(thumb)}" alt="">` : '<div class="pm-blank"><b>POSTFAX</b><i></i><i></i><i></i><i></i></div>'}</div></div><span class="pm-stamp">GEPRINT</span></div>
    <h2 id="printed-title" class="inked">${self ? 'GEPRINT.' : `GEPRINT<br>BIJ ${esc(firstName(m).toUpperCase())}.`}</h2>
    ${list.length > 1 ? `<p>En nog ${list.length - 1} ${list.length === 2 ? 'ander' : 'andere'}.</p>` : ''}
    <button class="button big" data-action="printed-close" autofocus>Sluiten</button></div>`;
  dialog.showModal();
  buzz(reducedMotion() ? [40, 60, 40] : 30);
  if (!reducedMotion()) setTimeout(() => { if (dialog.open) buzz([60, 40, 90]); }, 1500);
}

// ---------- waves ----------
function checkWaves() {
  const dialog = $('#wave-dialog');
  if (!state.session?.user || document.hidden || dialog.open) return;
  const fresh = state.waves.find(w => w.direction === 'in' && !w.seen_at && Date.now() - Number(w.created_at) < 15 * 60000 && !state.shownWaves.has(w.id));
  if (fresh) showWave(fresh);
}
function showWave(w) {
  state.shownWaves.add(w.id);
  const friend = state.friends.find(f => f.id === w.friend_id) || w, name = esc(firstName(w));
  const mine = state.devices.find(d => d.designated), dialog = $('#wave-dialog');
  dialog.innerHTML = `<div class="wave-stage">
    <div class="wave-face"><div class="wave-rings" aria-hidden="true"><span></span><span></span><span></span></div>${avatar(friend, true)}<span class="wave-hand" aria-hidden="true">👋</span></div>
    <span class="wave-time">${esc(ago(w.created_at))}</span>
    <h2 id="wave-title">${name} zwaait<br>naar je.</h2>
    ${w.delivered && mine?.online && Date.now() - Number(w.created_at) < 180000 ? `<p>${ledIdle(mine) ? 'Je printer gloeit roze.' : 'Je printer gloeit roze zodra je post eruit is.'}</p>` : ''}
    <div class="actions"><button class="button wave-back" data-action="wave-back" data-id="${esc(w.friend_id)}" data-name="${name}"><span aria-hidden="true">👋</span> Zwaai terug</button><button class="link-button" data-action="wave-close">Later</button></div></div>`;
  dialog.showModal();
  buzz([60, 80, 60, 80, 140]);
}
async function waveTo(button, id, name, quiet = false) {
  const result = await api(`/api/friends/${id}/wave`, {});
  burst(button);
  buzz(30);
  if (!quiet) toast(result.later ? `Gezwaaid! De printer van ${name} gloeit roze zodra de post eruit is.` : result.delivered ? `Gezwaaid! De printer van ${name} gloeit roze.` : `Gezwaaid! ${name} ziet het in de app.`, 'party');
  state.waves = await api('/api/waves');
  shell();
  patch('#friends-content', friendsContent());
  patch('#printer-devices', devicesHtml());
}
// A small burst of hands and hearts from the button that was pressed.
function burst(from) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !from?.getBoundingClientRect) return;
  const r = from.getBoundingClientRect(), bits = ['👋', '💗', '✨', '💗', '👋', '✨', '💗'];
  bits.forEach((c, i) => {
    const el = document.createElement('span');
    el.className = 'burst';
    el.textContent = c;
    const angle = (i / bits.length) * Math.PI - Math.PI + (Math.random() - .5) * .5, dist = 60 + Math.random() * 50;
    el.style.cssText = `left:${r.left + r.width / 2}px;top:${r.top + r.height / 2}px;--dx:${Math.cos(angle) * dist}px;--dy:${Math.sin(angle) * dist - 30}px;--r:${(Math.random() - .5) * 70}deg`;
    document.body.append(el);
    setTimeout(() => el.remove(), 1000);
  });
}
async function loadData() {
  if (!state.session.user) return;
  const r = route();
  await loadSnapshot();
  if (r === '/friends') [state.users] = await Promise.all([api('/api/users?q=' + encodeURIComponent(state.search)), channels.search(state)]);
  if (r === '/sent') await loadThumbs();
  if (r === '/groep') state.joining = await groups.loadJoin();
  if (r === '/abonnement') state.reading = await channels.loadReading();
  if (r === '/redactie') state.desk = await channels.loadNewsroom();
  if (r === '/simulator' && state.session.simulator) state.sims = await api('/api/dev/sim');
  if (r === '/admin' && state.session.admin) await loadAdmin();
}

let mounted = null;
// refresh: the page is already on screen, only fresher data arrived. Replace what
// changed (patch keeps focus, open details and scroll) and leave the composer alone.
function paint({refresh = false} = {}) {
  if (state.session.user && location.pathname === '/') history.replaceState({}, '', '/send' + location.search);
  if (mounted && mounted !== route()) { composer.unmount(); mounted = null; }
  shell();
  const r = route(), user = state.session.user;
  let html;
  if (r === '/handleiding') { const friend = user && lastFriend(); html = guidePage({user, friendName: friend ? firstName(friend) : '', origin: location.origin}); }
  else if (!user) html = location.pathname === '/' ? frontPage() : authPage();
  else if (r === '/send') html = sendPage();
  else if (r === '/friends') html = friendsPage();
  else if (r === '/groep') html = groups.joinPage(state);
  else if (r === '/abonnement') html = channels.readingPage(state);
  else if (r === '/redactie') html = channels.newsroomPage(state);
  else if (r === '/sent') html = sentPage();
  else if (r === '/printer') html = printerPage();
  else if (r === '/account') html = accountPage();
  else if (r === '/admin' && state.session.admin) html = adminPage();
  else if (r === '/simulator' && state.session.simulator) html = simulatorPage();
  else html = '<div class="page"><h1>VERKEERD ADRES.</h1><a href="/" data-route class="button">Naar het begin</a></div>';
  if (refresh && user && r === '/send' && mounted === '/send') { composer.refreshRecipients(); return; }
  if (refresh) patch('#main', html); else $('#main').innerHTML = html;
  document.body.dataset.page = r === '/handleiding' ? 'handleiding' : user ? r.slice(1) || 'home' : 'public';
  document.title = TITLES[r] || 'PostFax';
  if (user && r === '/send') { composer.mount($('#composer-root'), composerContext); mounted = '/send'; }
  if (user && r === '/printer') autoClaim();
}
const composerContext = {
  state,
  recipients() {
    const list = state.friends.filter(f => f.relationship === 'accepted').map(f => ({id:f.id, name:f.display_name, username:f.username, avatar:f.avatar, ready:f.has_printer, online:f.printer_online}));
    // A group is one recipient. It is ready once anyone else in it has a printer.
    list.unshift(...state.groups.filter(g => g.state === 'member').map(g => {
      const others = g.members.filter(m => m.state === 'member' && m.id !== state.session.user.id && m.has_printer);
      return {id:g.id, group:true, name:g.name, members:others.map(m => m.id), ready:others.length > 0, online:others.some(m => m.printer_online)};
    }));
    list.push(...state.newsroom.filter(c => !c.suspended).map(c => ({id:c.id, channel:true, name:c.name, reach:c.reach, ready:true, online:false})));
    if (state.devices.length) list.push({id:state.session.user.id, name:'Mijzelf', username:state.session.user.username, avatar:state.session.user.avatar, ready:true, online:state.devices.some(d => d.online), self:true});
    return list;
  },
  async sent() { await Promise.all([loadSnapshot(), loadThumbs()]); shell(); },
  go,
};

async function go(url, replace = false) {
  const target = new URL(url, location.origin);
  if (target.origin !== location.origin) { location.href = url; return; }
  history[replace ? 'replaceState' : 'pushState']({}, '', target.pathname + target.search + target.hash);
  const token = ++go.token;
  // Logged in with data already loaded: show the page at once, fresh data follows.
  const instant = !!(state.session?.user && state.loaded) && !['/groep','/abonnement'].includes(route(target.pathname)) && !/^\/redactie\/./.test(target.pathname);
  if (instant) { paint(); window.scrollTo({top:0}); }
  const done = loading();
  try { await loadData(); } finally { done(); }
  if (token !== go.token) return;
  paint({refresh: instant});
  if (!instant) window.scrollTo({top:0});
  // /handleiding#hg-hulp and the like: jump to that part once it is on the page.
  if (target.hash) document.getElementById(decodeURIComponent(target.hash.slice(1)))?.scrollIntoView();
}
// A thin bar along the top while the server answers. It only shows when that takes a moment.
function loading() {
  loading.n = (loading.n || 0) + 1;
  const timer = setTimeout(() => document.body.classList.add('net-wait'), 150);
  return () => { clearTimeout(timer); if (--loading.n === 0) document.body.classList.remove('net-wait'); };
}
go.token = 0;

async function autoClaim() {
  const code = new URLSearchParams(location.search).get('code');
  if (!code || state.claimTried) return;
  state.claimTried = true;
  try { await claim(code); } catch (e) { toast(e.message, 'error'); }
}
async function claim(code) {
  const result = await api('/api/devices/claim', {code});
  history.replaceState({}, '', '/printer');
  await loadSnapshot(); paint();
  toast(result?.already ? 'Deze printer is al van jou.' : 'Gekoppeld! Je printer is nu van jou.');
}

// Keep the visible page fresh without wiping what the user is typing.
let ticks = 0;
async function tick() {
  if (document.hidden || !state.session?.user) return;
  ticks++;
  const r = route();
  try {
    if (r === '/admin' && state.session.admin) { await refreshAdmin(); if (ticks % 6) return; }
    const underway = state.dispatch.some(m => ACTIVE.includes(m.state) || (m.state === 'pending' && Date.now() - Number(m.created_at) < 3600000));
    const due = ['/printer','/sent','/redactie'].includes(r) || underway ? ticks % 2 === 0 : ticks % 6 === 0;
    if (!due) {
      // Between snapshots, only ask for waves: a wave should arrive within seconds.
      state.waves = await api('/api/waves');
      checkWaves(); shell();
      return;
    }
    await loadSnapshot();
    if (r === '/simulator' && state.session.simulator) { state.sims = await api('/api/dev/sim'); patch('#sim-content', simCards()); }
    shell();
    patch('#printer-devices', devicesHtml());
    patch('#printer-guide', buttonGuide());
    patch('#printer-next', nextStepHtml());
    patch('#printer-unclaimed', unclaimedHtml());
    patch('#sent-list', sentList());
    patch('#friends-content', friendsContent());
    patch('#groups-content', groups.section(state));
    patch('#channels-content', channels.section(state));
    if (r === '/redactie') { state.desk = await channels.loadNewsroom(); if (route() === '/redactie') patch('#main', channels.newsroomPage(state)); }
    if (r === '/send') composer.refreshRecipients();
  } catch { /* transient; try again next tick */ }
}

// ---------- actions ----------
const DEVICE_CONFIRM = {
  open_portal: ['Wifi wijzigen?', 'De printer opent zijn hotspot Slip-XXXX. Verbind daarmee om een ander wifi-netwerk te kiezen. Tot dan print hij niets.'],
  reboot: ['Printer herstarten?', 'Hij is ongeveer 20 seconden offline. Je post blijft bewaard.'],
  remove: ['Printer ontkoppelen?', 'Wachtende post wordt weggegooid. Daarna kan iedereen hem opnieuw koppelen.'],
  discard_all: ['Alle post weggooien?', 'De wachtende post wordt niet meer geprint. Dit kun je niet terugdraaien.'],
};
const DEVICE_DONE = {identify:'Kijk naar je printer: de led knippert.', get_state:'Status opgevraagd.', ping:'Ping verstuurd.', reboot:'Herstart verstuurd.', open_portal:'Hotspot gaat open.', remove:'Printer ontkoppeld.', discard_all:'Post weggegooid.', print_all:'Daar komt je post.'};
const SETTING_DONE = {led_max:'Helderheid aangepast.', mail_color:'Kleur aangepast.', mail_effect:'Aangepast.', power_save:null, quiet:null, wave_to:'Opgeslagen.'};
// Save printer settings. The page shows the new value at once; the printer confirms it in its next report.
async function saveSetting(id, changes) {
  await api(`/api/devices/${encodeURIComponent(id)}/settings`, changes);
  const mine = optimistic.get(id) || {};
  for (const [key, value] of Object.entries(changes)) mine[key] = {value, at: Date.now()};
  optimistic.set(id, mine);
  await loadSnapshot(); patch('#printer-devices', devicesHtml()); patch('#printer-guide', buttonGuide());
  const [key, value] = Object.entries(changes)[0];
  toast(key === 'power_save' ? (value ? 'Zuinig printen staat aan.' : 'Zuinig printen staat uit.') : key === 'quiet' ? (value.on ? `Nachtrust van ${hhmm(value.from)} tot ${hhmm(value.to)}.` : 'Nachtrust staat uit.') : SETTING_DONE[key] || 'Opgeslagen.');
}
const actions = {
  ...adminActions,
  ...guideActions,
  ...groups.actions({state, go, refresh: async () => { await loadSnapshot(); shell(); patch('#groups-content', groups.section(state)); }}),
  ...channels.actions({state, go, refresh: async () => { await loadData(); $('#main').__html = null; paint({refresh:true}); }}),
  'auth-tab': async b => { state.authMode = b.dataset.mode; state.authTouched = true; paint(); },
  copy: async b => copyText(b.dataset.text),
  install: async () => { if (!deferredInstall) return; deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; paint(); },
  logout: async () => {
    await api('/api/auth/logout', {});
    composer.clearDraft();
    state.session = await api('/api/session'); setCsrf(state.session.csrf);
    Object.assign(state, {friends:[], devices:[], dispatch:[], unclaimed:[], users:[], groups:[], waves:[], maker:false, channels:[], newsroom:[], channelResults:null, channelSearch:'', reading:null, desk:null});
    await go('/');
  },
  friend: async b => {
    const kind = b.dataset.kind;
    if (['remove','block'].includes(kind) && !(await confirmAction(kind === 'block' ? 'Blokkeren?' : 'Vriend verwijderen?', kind === 'block' ? 'Jullie kunnen elkaar geen post meer sturen, ook niet via een groep. Wachtende post van deze persoon wordt weggegooid.' : 'Jullie kunnen elkaar niet meer rechtstreeks post sturen.'))) return;
    await api(`/api/friends/${b.dataset.id}/${kind}`, {});
    await loadData(); paint();
    toast({request:'Verzoek verstuurd.', accept:'Jullie zijn nu vrienden!', decline:'Afgewezen.', cancel:'Ingetrokken.', remove:'Verwijderd.', block:'Geblokkeerd.', unblock:'Blokkade opgeheven.'}[kind]);
  },
  adopt: async b => {
    await api(`/api/devices/${b.dataset.id}/adopt`, {});
    await loadSnapshot(); paint();
    toast('Gekoppeld! Je printer is nu van jou.');
  },
  device: async b => {
    const kind = b.dataset.kind;
    const needsConfirm = DEVICE_CONFIRM[kind];
    if (needsConfirm && !(await confirmAction(...needsConfirm))) return;
    await api(`/api/devices/${b.dataset.id}/action`, {action:kind, confirm:!!needsConfirm});
    await loadSnapshot(); patch('#printer-devices', devicesHtml()); shell();
    if (kind === 'remove') paint();
    toast(DEVICE_DONE[kind] || 'Gedaan.');
  },
  'device-auto': async b => {
    await api(`/api/devices/${b.dataset.id}/action`, {action:'auto_print', enabled:b.checked});
    await loadSnapshot(); patch('#printer-devices', devicesHtml());
    toast(b.checked ? 'Automatisch printen staat aan.' : 'Automatisch printen staat uit: jij drukt op de knop.');
  },
  setting: async b => {
    const raw = b.dataset.value, value = raw === 'true' ? true : raw === 'false' ? false : /^\d+$/.test(raw) ? Number(raw) : raw;
    await saveSetting(b.dataset.id, {[b.dataset.key]: value});
  },
  'setting-switch': async b => saveSetting(b.dataset.id, {[b.dataset.key]: b.checked}),
  'quiet-toggle': async b => {
    const d = state.devices.find(x => x.id === b.dataset.id), q = settingsOf(d).quiet || {from:1380, to:420};
    await saveSetting(b.dataset.id, {quiet: {on: b.checked, from: q.from ?? 1380, to: q.to ?? 420}});
  },
  'export-logs': async b => {
    const d = state.devices.find(x => x.id === b.dataset.id);
    const rows = await api(`/api/devices/${encodeURIComponent(d.id)}/logs?limit=1000`);
    const iso = t => new Date(Number(t)).toLocaleString('sv-SE').replace('T', ' ');
    const text = ['PostFax-logboek', ...deviceFacts(d).map(([k, v]) => `${k}: ${v}`), `Geëxporteerd: ${iso(Date.now())}`, '',
      ...rows.slice().reverse().map(l => `${iso(l.at)}  ${l.source === 'device' ? 'printer' : 'cloud  '}  ${({info:'i', warn:'w', error:'e'})[l.level] || l.level}  ${l.message}`)].join('\n');
    const url = URL.createObjectURL(new Blob([text + '\n'], {type:'text/plain;charset=utf-8'}));
    const a = Object.assign(document.createElement('a'), {href:url, download:`postfax-logboek-${d.id}-${new Date().toISOString().slice(0, 10)}.txt`});
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast(`${rows.length} regels geëxporteerd.`);
  },
  'copy-facts': async b => {
    const d = state.devices.find(x => x.id === b.dataset.id);
    await copyText(deviceFacts(d).map(([k, v]) => `${k}: ${v}`).join('\n'));
  },
  resolve: async b => {
    const kind = b.dataset.kind;
    if (kind === 'discard' && !(await confirmAction('Weggooien?', 'Deze post wordt niet meer geprint.', 'Weggooien'))) return;
    await api(`/api/messages/${b.dataset.id}/resolve`, {action:kind, accept_risk:true});
    await loadSnapshot(); patch('#printer-devices', devicesHtml()); shell();
    toast(kind === 'print' ? 'Daar komt het.' : 'Weggegooid.');
  },
  withdraw: async b => {
    if (!(await confirmAction('Intrekken?', 'Je post wordt niet meer geprint en de inhoud wordt gewist.', 'Intrekken'))) return;
    await api(`/api/messages/${b.dataset.id}/withdraw`, {});
    await loadSnapshot(); patch('#sent-list', sentList());
    toast('Ingetrokken.');
  },
  wave: async b => waveTo(b, b.dataset.id, b.dataset.name),
  'wave-back': async b => {
    await waveTo(b, b.dataset.id, b.dataset.name, true);
    const stage = $('#wave-dialog .wave-stage');
    stage?.classList.add('answered');
    if (stage) { $('#wave-title').innerHTML = 'Terug<br>gezwaaid!'; $('p', stage)?.remove(); }
    setTimeout(() => { if ($('#wave-dialog').open) $('#wave-dialog').close(); }, 1600);
  },
  'wave-close': async () => $('#wave-dialog').close(),
  'printed-close': async () => $('#printed-dialog').close(),
  'view-slip': async b => { const m = state.dispatch.find(x => x.id === b.dataset.id); if (m) showSlip(m); },
  'slip-close': async () => $('#slip-dialog').close(),
  'sim-control': async b => {
    await api(`/api/dev/sim/${b.dataset.id}/control`, {action:b.dataset.kind});
    state.sims = await api('/api/dev/sim'); patch('#sim-content', simCards());
  },
};

const forms = {
  ...adminForms,
  auth: async data => {
    const result = await api(`/api/auth/${state.authMode}`, data);
    setCsrf(result.csrf);
    state.session = await api('/api/session'); setCsrf(state.session.csrf);
    localStorage.setItem('postfax.known', '1');
    await loadSnapshot();
    if (location.pathname === '/claim' || ['/groep','/abonnement','/redactie'].includes(route())) await go(location.pathname + location.search, true);
    else await go(state.devices.length ? '/send' : '/printer', true);
    toast(`Welkom, ${state.session.user.display_name}.`);
  },
  claim: async data => claim(data.code),
  search: async () => {
    state.search = $('#user-search').value;
    state.users = await api('/api/users?q=' + encodeURIComponent(state.search));
    patch('#search-results', searchResults());
  },
  'channel-search': async () => {
    state.channelSearch = $('#channel-search').value;
    await channels.search(state); patch('#channel-results', channels.results(state));
  },
  rename: async (data, form) => {
    await api(`/api/devices/${form.dataset.id}/action`, {action:'rename', name:data.name});
    await loadSnapshot(); patch('#printer-devices', devicesHtml());
    toast('Naam opgeslagen.');
  },
  profile: async (data, form) => {
    const updated = await api('/api/me', {display_name:data.display_name, bio:data.bio, discoverable:form.elements.discoverable.checked, ...(state.avatar ? {avatar:state.avatar} : {})}, 'PATCH');
    state.session.user = updated; state.avatar = undefined; paint();
    toast('Opgeslagen.');
  },
  password: async (data, form) => {
    await api('/api/me/password', data); form.reset();
    toast('Nieuw wachtwoord opgeslagen.');
  },
  'sim-create': async data => {
    await api('/api/dev/sim', {name:data.name || 'Proefprinter'});
    state.sims = await api('/api/dev/sim'); paint();
  },
};

document.addEventListener('click', async event => {
  const link = event.target.closest('a[data-route]');
  if (link && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.button === 0) {
    event.preventDefault();
    try { await go(link.href); } catch (e) { toast(e.message, 'error'); }
    return;
  }
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled) return;
  const handler = actions[button.dataset.action];
  if (!handler) return;
  const isToggle = button.type === 'checkbox';
  button.disabled = true;
  // A button that waits on the server shows it is working instead of only greying out.
  const done = loading(), slow = setTimeout(() => button.classList.add('busy'), 150);
  try { await handler(button, event); }
  catch (e) { toast(e.message, 'error'); if (isToggle) button.checked = !button.checked; }
  finally { clearTimeout(slow); done(); button.classList.remove('busy'); if (button.isConnected) button.disabled = false; }
});
document.addEventListener('input', event => {
  const el = event.target;
  if (el.dataset.ledMax !== undefined) {
    const v = Number(el.value), id = CSS.escape(el.dataset.id);
    el.style.setProperty('--fill', `${(v - 8) / 247 * 100}%`); el.setAttribute('aria-valuetext', percent(v));
    const out = $(`#bright-out-${id}`), dot = $(`#bright-dot-${id}`);
    if (out) out.textContent = percent(v);
    if (dot) dot.style.opacity = Math.max(.2, v / 255);
    return;
  }
  if (el.dataset.mailColor !== undefined) {
    // Preview while the picker is open; the change event saves it.
    const hex = el.value.toUpperCase(), label = el.closest('.swatch');
    label.style.setProperty('--sw', hex); label.classList.add('on');
    const warn = $(`#color-warn-${CSS.escape(el.dataset.id)}`);
    if (warn) warn.textContent = colorWarning(hex)?.text || '';
    return;
  }
  if (el.id === 'channel-search') {
    state.channelSearch = el.value;
    clearTimeout(state.channelTimer);
    state.channelTimer = setTimeout(async () => {
      try { await channels.search(state); patch('#channel-results', channels.results(state)); } catch {}
    }, 300);
    return;
  }
  if (el.id !== 'user-search') return;
  state.search = event.target.value;
  clearTimeout(state.searchTimer);
  state.searchTimer = setTimeout(async () => {
    try { state.users = await api('/api/users?q=' + encodeURIComponent(state.search)); patch('#search-results', searchResults()); } catch {}
  }, 300);
});
document.addEventListener('change', async event => {
  const el = event.target;
  try {
    if (el.dataset.actionChange) await adminChanges[el.dataset.actionChange]?.(el);
    if (el.dataset.quiet) {
      const d = state.devices.find(x => x.id === el.dataset.id), q = {...(settingsOf(d).quiet || {}), on:true};
      q[el.dataset.quiet] = Number(el.value);
      if (q.from === q.to) throw new Error('Kies een begin- en eindtijd die verschillen.');
      el.blur(); await saveSetting(d.id, {quiet:{on:true, from:q.from ?? 1380, to:q.to ?? 420}});
    }
    if (el.dataset.ledMax !== undefined) {
      // Arrow keys fire a change per step: send only the value it settles on.
      clearTimeout(brightTimer);
      brightTimer = setTimeout(async () => {
        try { el.blur(); await saveSetting(el.dataset.id, {led_max: Number(el.value)}); }
        catch (e) { toast(e.message, 'error'); patch('#printer-devices', devicesHtml()); }
      }, 500);
    }
    if (el.dataset.mailColor !== undefined) {
      const hex = el.value.toUpperCase(), warn = colorWarning(hex);
      el.blur();
      if (warn?.block) { patch('#printer-devices', devicesHtml()); throw new Error(warn.text); }
      await saveSetting(el.dataset.id, {mail_color: hex});
    }
    if (el.dataset.waveTo !== undefined) { el.blur(); await saveSetting(el.dataset.id, {wave_to: el.value || null}); }
    if (el.id === 'avatar-upload') { state.avatar = await imageFile(el.files[0], 400); $('#avatar-info').textContent = 'Nieuwe foto gekozen. Klik op Opslaan.'; }
  } catch (e) { toast(e.message, 'error'); }
});
document.addEventListener('submit', async event => {
  const form = event.target;
  if (form.closest('dialog') || form.closest('#composer-root')) return;
  event.preventDefault();
  const handler = forms[form.dataset.form];
  if (!handler) return;
  const button = form.querySelector('button[type=submit]');
  if (button?.disabled) return;
  if (button) button.disabled = true;
  const done = loading(), slow = setTimeout(() => button?.classList.add('busy'), 150);
  try { await handler(Object.fromEntries(new FormData(form)), form); }
  catch (e) { if (form.dataset.form === 'auth') $('#auth-error').textContent = e.message; else toast(e.message, 'error'); }
  finally { clearTimeout(slow); done(); button?.classList.remove('busy'); if (button?.isConnected) button.disabled = false; }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) { ticks = -1; tick(); } });
$('#wave-dialog').addEventListener('close', async () => {
  try { await api('/api/waves/seen', {}); } catch { return; }
  for (const w of state.waves) if (w.direction === 'in' && !w.seen_at) w.seen_at = Date.now();
  shell(); patch('#friends-content', friendsContent());
});
$('#wave-dialog').addEventListener('click', event => { if (event.target.id === 'wave-dialog') event.target.close(); });
$('#slip-dialog').addEventListener('click', event => { if (event.target.id === 'slip-dialog') event.target.close(); });
$('#group-dialog').addEventListener('click', event => { if (event.target.id === 'group-dialog') event.target.close(); });
$('#printed-dialog').addEventListener('click', event => { if (event.target.id === 'printed-dialog') event.target.close(); });
window.addEventListener('popstate', async () => { try { await go(location.href, true); } catch (e) { toast(e.message, 'error'); } });
window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); deferredInstall = event; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

try {
  state.session = await api('/api/session');
  setCsrf(state.session.csrf);
  await loadData();
  paint();
  if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
  setInterval(tick, 5000);
} catch (e) {
  $('#main').innerHTML = `<div class="page"><h1>ER GING IETS MIS.</h1><p>${esc(e.message)}</p><a class="button" href="${esc(location.href)}">Opnieuw</a></div>`;
}
