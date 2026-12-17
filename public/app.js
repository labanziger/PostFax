import {$, $$, esc, api, setCsrf, toast, confirmAction, copyText, patch, logList, ago, stamp, cm, ledInfo, imageFile, icons} from './ui.js';
import {admin, adminPage, loadAdmin, refreshAdmin, adminActions, adminForms, adminChanges} from './admin.js';
import * as composer from './composer.js';
import * as keepsakes from './keepsakes.js';
import {guidePage, guideActions, LEDS, ledDot, presses, pressChip, apiFieldHtml} from './guide.js';

const state = {
  session:null, friends:[], devices:[], dispatch:[], unclaimed:[], users:[], sims:[], waves:[], search:'',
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
const route = (path = location.pathname) => path.startsWith('/admin') ? '/admin' : ALIASES[path] || path;
const TITLES = {'/':'PostFax','/send':'Stuur iets — PostFax', '/friends':'Vrienden — PostFax', '/sent':'Verzonden — PostFax', '/printer':'Printer — PostFax', '/account':'Account — PostFax', '/admin':'Beheer — PostFax', '/simulator':'Proefprinters — PostFax', '/handleiding':'Handleiding — PostFax'};

const firstName = u => String(u?.display_name || u?.username || '?').split(' ')[0];
const buzz = pattern => { try { navigator.vibrate?.(pattern); } catch { /* not supported */ } };
function avatar(user, large = false) {
  return user.avatar
    ? `<img class="avatar ${large ? 'large' : ''}" src="${esc(user.avatar)}" alt="">`
    : `<span class="avatar ${large ? 'large' : ''}" aria-hidden="true">${esc((user.display_name || user.username || '?')[0].toUpperCase())}</span>`;
}

function shell() {
  const user = state.session?.user, current = route();
  const incoming = state.friends.filter(f => f.relationship === 'pending' && f.requester !== user?.id).length;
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
  patch('#site-footer', `<a href="/" data-route class="brand">POSTFAX</a><nav class="footer-links" aria-label="Meer"><a href="/handleiding" data-route>Handleiding</a>${user && state.session.simulator ? '<a href="/simulator" data-route>Proefprinters</a>' : ''}</nav>`);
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
    </ol><p class="how-more"><a class="button secondary" href="/handleiding" data-route>Handleiding</a></p></section>`;
}

function authPage() {
  const params = new URLSearchParams(location.search), invite = params.get('invite') || '';
  if (!state.authTouched && (invite || params.has('nieuw'))) state.authMode = 'register';
  if (!state.authTouched && params.has('inloggen')) state.authMode = 'login';
  const register = state.authMode === 'register', claiming = location.pathname === '/claim';
  return `<div class="page"><div class="auth-grid"><div class="auth-intro"><h1 class="inked">${claiming ? 'BIJNA<br>GEKOPPELD.' : register ? 'ACCOUNT<br>MAKEN.' : 'INLOGGEN.'}</h1>${claiming ? '<p>Log in of maak een account. Daarna is de printer van jou.</p>' : ''}</div>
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
  <h2 class="section-title">VRIEND ZOEKEN</h2><form data-form="search" class="friend-search"><label class="visually-hidden" for="user-search">Zoek</label><input id="user-search" class="search-input" value="${esc(state.search)}" type="search" maxlength="48" placeholder="Naam of @gebruikersnaam" autocapitalize="none"><button class="button" type="submit">Zoek</button></form><div id="search-results" class="friends-grid">${searchResults()}</div></div>`;
}

const ACTIVE = ['authorized','dispatched','accepted','printing'];
function progress(m) {
  if (m.state === 'discarded') return '';
  const printing = ACTIVE.includes(m.state), printed = m.state === 'printed', waiting = m.state === 'pending';
  const step = (label, cls) => `<li class="${cls}"><span class="step-dot"></span><span>${label}</span></li>`;
  return `<ol class="track" aria-label="Voortgang">${step('Verstuurd', 'done')}${step(waiting ? 'Wacht op knop' : 'Bij printer', waiting ? 'now' : 'done')}${step(printing ? 'Printen…' : 'Geprint', printing ? 'now' : printed ? 'done' : '')}</ol>`;
}
function sentList() {
  if (!state.dispatch.length) return '<div class="empty"><p>Je hebt nog niets verstuurd.</p><a class="button red" href="/send" data-route>Maak iets</a></div>';
  return `<ul class="sent-list">${state.dispatch.map(m => {
    const canWithdraw = ['pending','authorized','failed','uncertain'].includes(m.state), thumb = state.thumbs.get(m.id);
    const party = state.celebrate.has(m.id);
    return `<li class="sent-item ${esc(m.state)} ${party ? 'just-printed' : ''}">
      <div class="sent-thumb">${thumb ? `<img src="${esc(thumb)}" alt="Wat je ${esc(firstName(m))} stuurde">` : '<span class="sent-thumb-empty" aria-hidden="true">✉</span>'}${m.state === 'printed' ? '<span class="printed-stamp" aria-hidden="true">Geprint</span>' : ''}</div>
      <div class="sent-body"><div class="sent-main"><strong>Aan ${esc(m.display_name)}</strong>${badge(sentStatus(m))}</div>
      <div class="small-copy muted">${esc(stamp(m.created_at))} · ~${esc(cm(paperMm(m.height)))}${m.printed_at && m.state === 'printed' ? ` · geprint ${esc(ago(m.printed_at))}` : ''}</div>
      ${progress(m)}
      ${m.error && m.state !== 'printed' && m.state !== 'discarded' ? `<div class="small-copy warn-text">Vorige poging: ${esc(errorText(m.error))} Het staat weer klaar.</div>` : ''}
      ${canWithdraw ? `<button class="link-button" data-action="withdraw" data-id="${m.id}">Intrekken</button>` : ''}</div></li>`;
  }).join('')}</ul>`;
}
function sentPage() {
  return `<div class="page narrow">${pageTop('VERZONDEN.')}<div id="sent-list">${sentList()}</div></div>`;
}

const paperLabel = p => ({ok:'Ja', near_end:'Bijna op', out:'Op', unknown:'Onbekend'})[p] || 'Onbekend';
function queueItem(m) {
  const active = ['authorized','dispatched','accepted','printing'].includes(m.state);
  return `<li class="queue-item"><div><strong>Van ${esc(m.sender_name || m.sender || '?')}</strong><div class="small-copy muted">${esc(ago(m.created_at))} · ~${esc(cm(paperMm(m.height)))}</div>${m.error && !active ? `<div class="small-copy warn-text">${esc(errorText(m.error))}</div>` : ''}</div>
    <div class="actions">${active ? badge(['blue','Wordt geprint']) : `<button class="button small" data-action="resolve" data-kind="print" data-id="${m.id}">Print nu</button><button class="link-button" data-action="resolve" data-kind="discard" data-id="${m.id}">Weggooien</button>`}</div></li>`;
}
function deviceCard(d) {
  const pending = d.queue.filter(m => m.state === 'pending').length, glow = d.designated && d.online && ledIdle(d) ? glowingWave() : null;
  const led = glow ? {effect:'breathe', color:'#FF2E88', label:'Roze: er wordt naar je gezwaaid'} : ledInfo(d.desired_led), off = d.online ? '' : 'disabled';
  return `<article class="device-card">${glow ? `<div class="glow-note"><span class="led-dot breathe" style="--led:#FF2E88"></span><span><strong>${esc(firstName(glow))} zwaait.</strong> Druk kort op de knop om terug te zwaaien.</span></div>` : ''}
    <div class="device-head"><span class="led-dot big ${esc(led.effect)}" style="--led:${esc(led.color)}" title="${esc(led.label)}"></span>
      <div><h2>${esc(d.name)}</h2><span class="chip ${d.online ? 'ok' : 'bad'}">${d.online ? 'Online' : 'Offline'} · ${esc(ago(d.state_at))}</span>${d.printer === 'busy' ? ' <span class="chip warn">Bezig</span>' : ''}</div></div>
    <div class="device-stats"><div><small>POST WACHT</small><strong>${d.queue.length}</strong></div><div><small>PAPIER</small><strong>${paperLabel(d.paper)}</strong></div><div><small>WIFI</small><strong>${d.rssi == null ? '—' : d.rssi > -67 ? 'Goed' : d.rssi > -80 ? 'Matig' : 'Zwak'}</strong></div></div>
    <label class="switch-row"><span><strong>Automatisch printen</strong><br><span class="small-copy">${d.auto_print ? 'Nieuwe post komt meteen uit de printer.' : 'De led wordt groen en jij drukt op de knop.'}</span></span><input type="checkbox" class="switch" data-action="device-auto" data-id="${d.id}" ${d.auto_print ? 'checked' : ''}></label>
    ${d.queue.length ? `<h3 class="section-title">POST VOOR JOU</h3><ul class="queue">${d.queue.map(queueItem).join('')}</ul>${pending > 1 ? `<button class="button small red" data-action="device" data-kind="print_all" data-id="${d.id}" ${off}>Print alles (${pending})</button>` : ''}` : ''}
    <details data-key="logs-${d.id}"><summary>Logboek</summary>${logList(d.logs, `dl-${d.id}`)}${state.session.admin ? `<a href="/admin/${d.id}" data-route class="link-button">Volledig logboek →</a>` : ''}</details>
    <details data-key="more-${d.id}"><summary>Instellingen</summary>
      <form data-form="rename" data-id="${d.id}" class="inline-form"><label class="field"><span>Naam</span><input name="name" value="${esc(d.name)}" maxlength="32" required></label><button class="button small" type="submit">Opslaan</button></form>
      <div class="actions">
        <button class="link-button" data-action="device" data-kind="identify" data-id="${d.id}" ${off}>Laat knipperen</button>
        <button class="link-button" data-action="device" data-kind="get_state" data-id="${d.id}" ${off}>Status ophalen</button>
        <button class="link-button" data-action="device" data-kind="ping" data-id="${d.id}" ${off}>Verbinding testen</button>
        <button class="link-button" data-action="device" data-kind="reboot" data-id="${d.id}" ${off}>Herstarten</button>
        <button class="link-button" data-action="device" data-kind="open_portal" data-id="${d.id}" ${off}>Wifi wijzigen (hotspot)</button>
        ${d.queue.length ? `<button class="link-button" data-action="device" data-kind="discard_all" data-id="${d.id}">Alle post weggooien</button>` : ''}
        <button class="link-button danger" data-action="device" data-kind="remove" data-id="${d.id}">Ontkoppelen</button>
      </div>
      <p class="small-copy mono muted">${esc(d.id)} · firmware ${esc(d.fw || '?')} · ${esc(d.board || '?')}</p>
    </details>
  </article>`;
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
  return `<section class="panel button-guide"><h2>KNOP &amp; LED.</h2>
    <div class="guide-grid"><dl class="press-list">
      ${presses(name).map(p => `<dt>${pressChip(p)}</dt><dd>${p.text}</dd>`).join('')}
    </dl><ul class="led-legend">
      ${LEDS.filter(l => l.short).map(l => `<li>${ledDot(l)}${l.label}</li>`).join('')}
    </ul></div>
    <p class="guide-more"><a href="/handleiding" data-route>Hele handleiding</a></p></section>`;
}
function printerPage() {
  const code = new URLSearchParams(location.search).get('code') || '', has = state.devices.length > 0;
  if (!has) return `<div class="page narrow">${pageTop('PRINTER KOPPELEN.')}<section class="panel add-printer first" id="printer-add">${addPrinterHtml(code)}</section></div>`;
  return `<div class="page narrow">${pageTop('PRINTER.')}
    <div id="printer-next">${nextStepHtml()}</div>
    <div id="printer-devices">${devicesHtml()}</div>
    ${buttonGuide()}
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
  Object.assign(state, await api('/api/snapshot'));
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
  if (busy()) return quietly();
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
  if (r === '/friends') state.users = await api('/api/users?q=' + encodeURIComponent(state.search));
  if (r === '/sent') await loadThumbs();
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
  const instant = !!(state.session?.user && state.loaded);
  if (instant) { paint(); window.scrollTo({top:0}); }
  const done = loading();
  try { await loadData(); } finally { done(); }
  if (token !== go.token) return;
  paint({refresh: instant});
  if (!instant) window.scrollTo({top:0});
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
    if (r === '/admin') { await refreshAdmin(); if (ticks % 6) return; }
    const underway = state.dispatch.some(m => ACTIVE.includes(m.state) || (m.state === 'pending' && Date.now() - Number(m.created_at) < 3600000));
    const due = ['/printer','/sent'].includes(r) || underway ? ticks % 2 === 0 : ticks % 6 === 0;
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
    patch('#printer-next', nextStepHtml());
    patch('#printer-unclaimed', unclaimedHtml());
    patch('#sent-list', sentList());
    patch('#friends-content', friendsContent());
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
const actions = {
  ...adminActions,
  ...guideActions,
  'auth-tab': async b => { state.authMode = b.dataset.mode; state.authTouched = true; paint(); },
  copy: async b => copyText(b.dataset.text),
  install: async () => { if (!deferredInstall) return; deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; paint(); },
  logout: async () => {
    await api('/api/auth/logout', {});
    composer.clearDraft();
    state.session = await api('/api/session'); setCsrf(state.session.csrf);
    Object.assign(state, {friends:[], devices:[], dispatch:[], unclaimed:[], users:[]});
    await go('/');
  },
  friend: async b => {
    const kind = b.dataset.kind;
    if (['remove','block'].includes(kind) && !(await confirmAction(kind === 'block' ? 'Blokkeren?' : 'Vriend verwijderen?', kind === 'block' ? 'Jullie kunnen elkaar geen post meer sturen. Wachtende post van deze persoon wordt weggegooid.' : 'Jullie kunnen elkaar geen post meer sturen.'))) return;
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
    if (location.pathname === '/claim') await go(location.pathname + location.search, true);
    else await go(state.devices.length ? '/send' : '/printer', true);
    toast(`Welkom, ${state.session.user.display_name}.`);
  },
  claim: async data => claim(data.code),
  search: async () => {
    state.search = $('#user-search').value;
    state.users = await api('/api/users?q=' + encodeURIComponent(state.search));
    patch('#search-results', searchResults());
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
  if (event.target.id !== 'user-search') return;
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
$('#printed-dialog').addEventListener('click', event => { if (event.target.id === 'printed-dialog') event.target.close(); });
window.addEventListener('popstate', async () => { try { await go(location.href, true); } catch (e) { toast(e.message, 'error'); } });
window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); deferredInstall = event; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

try {
  state.session = await api('/api/session');
  setCsrf(state.session.csrf);
  await loadData();
  paint();
  setInterval(tick, 5000);
} catch (e) {
  $('#main').innerHTML = `<div class="page"><h1>ER GING IETS MIS.</h1><p>${esc(e.message)}</p><a class="button" href="${esc(location.href)}">Opnieuw</a></div>`;
}
