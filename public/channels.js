// Abonnementen: find one, look at it, subscribe (Vrienden and /abonnement/<code>), and run your own
// in the Redactie (/redactie). "Channel" in the code is "abonnement" on the site.
import {$, esc, api, toast, confirmAction, copyText, ago, stamp, cm} from './ui.js';
import {openDialog, closeDialog, shareLink, face} from './groups.js';

const link = c => `${location.origin}/abonnement/${c.code}`;
const button = (kind, id, label, cls, more = '') => `<button class="${cls}" data-action="channel-${kind}" data-id="${esc(id)}" ${more}>${label}</button>`;
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const meters = mm => mm < 1000 ? `${Math.max(1, Math.round(mm / 10))} cm` : `${(mm / 1000).toFixed(1).replace('.', ',')} m`;

// What a subscription means in paper, from the last 30 days.
export function rhythm({count:n, avg_height, first_at, last_at}) {
  if (!n) return {often:'De laatste 30 dagen niets geplaatst', paper:''};
  const days = Math.min(30, Math.max(7, (Date.now() - first_at) / 86400000)), week = n / days * 7;
  const length = avg_height / 8 + 12.5;
  const often = n === 1 ? 'Eén bon in de laatste 30 dagen' : week >= 10 ? `Ongeveer ${Math.round(week / 7)} per dag` : week >= 1 ? `Ongeveer ${Math.round(week)} per week` : `Ongeveer ${Math.max(1, Math.round(week * 30 / 7))} per maand`;
  return {often, each:meters(length), paper:`zo'n ${meters(n / days * 30 * length)} per maand`, last:`laatste ${ago(last_at)}`};
}
const rhythmLine = c => { const r = rhythm(c.rhythm); return `<p class="channel-rhythm">${[r.often, r.each && `±${r.each} per bon`].filter(Boolean).join(' · ')}</p>`; };

// ---------- Vrienden ----------
function subscription(c) {
  return `<article class="contact channel ${c.paused ? 'is-paused' : ''}"><h3><a href="/abonnement/${esc(c.code)}" data-route>${esc(c.name)}</a></h3>
    ${c.suspended ? '<p class="warn-text">Stilgezet door de beheerder.</p>' : c.description ? `<p class="channel-about">${esc(c.description)}</p>` : ''}${rhythmLine(c)}
    <div class="actions">${c.paused ? `<span class="badge yellow">Gepauzeerd</span>${button('pause', c.id, 'Hervatten', 'button small blue', 'data-paused="false"')}` : button('pause', c.id, 'Pauzeren', 'button small secondary', 'data-paused="true"')}${button('unsubscribe', c.id, 'Opzeggen', 'link-button', `data-name="${esc(c.name)}"`)}</div></article>`;
}
const found = c => `<a class="channel-found" href="/abonnement/${esc(c.code)}" data-route><strong>${esc(c.name)}</strong>${c.description ? `<span>${esc(c.description)}</span>` : ''}<small>${esc([rhythm(c.rhythm).often, count(c.subscribers, 'abonnee', 'abonnees')].join(' · '))}</small></a>`;
export function section({channels}) {
  return `<h2 class="section-title">ABONNEMENTEN${channels.length ? ` / ${channels.length}` : ''}</h2>
    ${channels.length ? `<div class="friends-grid">${channels.map(subscription).join('')}</div>` : '<p>Elke nieuwe bon van een abonnement komt vanzelf naar je printer.</p>'}`;
}
export function results({channelResults, channelSearch}) {
  if (!channelResults) return '';
  if (channelResults.length) return channelResults.map(found).join('');
  return `<p class="empty small-copy">${channelSearch ? 'Geen abonnement gevonden. Een besloten abonnement vind je alleen met de link.' : 'Er zijn nog geen andere openbare abonnementen.'}</p>`;
}
export const searchBlock = state => `<h3 class="channel-sub">Zoek een abonnement</h3>
  <form data-form="channel-search" class="friend-search"><label class="visually-hidden" for="channel-search">Zoek een abonnement</label><input id="channel-search" class="search-input" value="${esc(state.channelSearch)}" type="search" maxlength="48" placeholder="Naam of onderwerp"><button class="button" type="submit">Zoek</button></form>
  <div id="channel-results" class="channel-results">${results(state)}</div>${state.maker ? `
  <a class="newsroom-link" href="/redactie" data-route><strong>${state.newsroom.length ? 'Naar de redactie' : 'Zelf een abonnement maken?'}</strong><span>${state.newsroom.length ? esc(state.newsroom.map(c => c.name).join(', ')) : 'In de redactie begin je er een.'}</span><b aria-hidden="true">→</b></a>` : ''}`;
export const search = async state => { state.channelResults = await api('/api/channels/search?q=' + encodeURIComponent(state.channelSearch)); };

// ---------- /abonnement/<code> ----------
const code = () => encodeURIComponent(location.pathname.split('/')[2] || '');
export const loadReading = async () => {
  try { return await api(`/api/channels/by-code/${code()}`); } catch (e) { return {error:e.message}; }
};
const preview = (c, i) => `/api/channels/${c.id}/issues/${i.id}/preview.png`;
const paper = (c, i) => `<button type="button" class="issue-paper" data-action="channel-view" data-channel="${esc(c.id)}" data-id="${esc(i.id)}" data-title="${esc(i.title || c.name)}" data-meta="${esc(`${stamp(i.created_at)} · ~${cm(i.length_mm)}`)}" aria-label="Bekijk ${esc(i.title || `de bon van ${stamp(i.created_at)}`)}"><img src="${preview(c, i)}" alt="" loading="lazy"></button>`;
export function readingPage({reading, devices}) {
  const c = reading || {};
  if (!c.id) return `<div class="page narrow"><div class="page-top"><h1 class="inked">ABONNEMENT.</h1></div><p>${esc(c.error || 'Laden…')}</p><a href="/friends" data-route class="button">Naar je abonnementen</a></div>`;
  const r = rhythm(c.rhythm), many = c.issues.length;
  return `<div class="page narrow"><div class="page-top"><h1 class="inked channel-name">${esc(c.name)}</h1></div>
    <p class="channel-by">Van ${esc(c.owner_name)} · ${c.public ? count(c.subscribers, 'abonnee', 'abonnees') : 'besloten'}</p>
    ${c.description ? `<p class="channel-lead">${esc(c.description)}</p>` : ''}
    <dl class="channel-cost"><div><dt>Hoe vaak</dt><dd>${esc(r.often)}</dd></div>${r.each ? `<div><dt>Per bon</dt><dd>±${esc(r.each)}</dd></div><div><dt>Papier</dt><dd>${esc(r.paper)}</dd></div>` : ''}</dl>
    ${c.subscribed ? `<div class="actions channel-main"><span class="badge ${c.paused ? 'yellow' : 'green'}">${c.paused ? 'Gepauzeerd' : 'Geabonneerd'}</span>${c.paused ? button('pause', c.id, 'Hervatten', 'button blue', 'data-paused="false"') : button('pause', c.id, 'Pauzeren', 'button secondary', 'data-paused="true"')}${button('unsubscribe', c.id, 'Opzeggen', 'link-button', `data-name="${esc(c.name)}"`)}</div>`
      : `<div class="actions channel-main"><button class="button red big" data-action="channel-subscribe">Abonneren</button></div>
      <p class="small-copy muted">Je krijgt vanaf nu elke nieuwe bon. ${c.public ? 'De redactie ziet hoeveel abonnees er zijn, niet wie.' : 'De redactie ziet dat jij abonnee bent.'} Pauzeren of opzeggen kan altijd.</p>`}
    ${devices.length ? '' : '<p class="notice">Je hebt nog geen printer. <a href="/printer" data-route>Koppel er een</a>, anders komt er niets uit.</p>'}
    ${many ? `<h2 class="section-title">LAATSTE BONNEN</h2><ul class="issue-strip">${c.issues.map(i => `<li>${paper(c, i)}<strong>${esc(i.title || 'Bon')}</strong><span class="small-copy muted">${esc(ago(i.created_at))}</span></li>`).join('')}</ul>` : ''}
    <div class="actions channel-foot">${c.editor ? `<a href="/redactie/${esc(c.id)}" data-route class="link-button">Naar de redactie</a>` : button('report', c.id, 'Iets mis met dit abonnement?', 'link-button')}</div></div>`;
}

// ---------- /redactie ----------
export const newsroomId = () => location.pathname.split('/')[2] || null;
export const loadNewsroom = async () => {
  const id = newsroomId();
  if (!id) return null;
  try { return await api(`/api/channels/${encodeURIComponent(id)}`); } catch (e) { return {error:e.message}; }
};
export function newsroomPage(state) {
  if (!state.maker) return '<div class="page narrow"><div class="page-top"><h1 class="inked">REDACTIE.</h1></div><p>De redactie is alleen voor makers. Wil je ook abonnementen maken? Vraag het de beheerder van PostFax.</p><a href="/friends" data-route class="button">Naar je abonnementen</a></div>';
  return `<div class="page ${newsroomId() ? '' : 'narrow'}" id="newsroom">${newsroomId() ? desk(state) : overview(state)}</div>`;
}
function overview({newsroom}) {
  return `<div class="page-top"><h1 class="inked">REDACTIE.</h1></div>
    ${newsroom.length ? `<ul class="desk-list">${newsroom.map(c => `<li><a href="/redactie/${esc(c.id)}" data-route><strong>${esc(c.name)}</strong><span>${[c.suspended ? 'stilgezet' : c.public ? 'openbaar' : 'besloten', count(c.subscribers, 'abonnee', 'abonnees'), c.rhythm.last_at && `laatste bon ${ago(c.rhythm.last_at)}`].filter(Boolean).map(esc).join(' · ')}</span><b aria-hidden="true">→</b></a></li>`).join('')}</ul>`
      : '<p class="channel-lead">Maak een abonnement: voor de buurt, je vereniging of alleen voor jezelf. Wat jij plaatst, komt bij elke abonnee uit de printer.</p>'}
    <p class="group-new"><button class="button ${newsroom.length ? 'yellow' : 'red big'}" data-action="channel-new">Nieuw abonnement</button></p>`;
}
function issueRow(c, i) {
  const p = i.printers, gone = i.state === 'withdrawn';
  const status = gone ? ['', 'Ingetrokken'] : i.state === 'sending' ? ['yellow', `Bezorgen… (${p.total})`] : !p.total ? ['', 'Geen printers'] : p.printed === p.total ? ['green', p.total === 1 ? 'Geprint' : `Alle ${p.total} geprint`] : [p.printed ? 'green' : '', `${p.printed} van ${p.total} geprint`];
  return `<li class="sent-item issue-row ${gone ? 'discarded' : ''}">${gone ? '<div class="sent-thumb"><span class="sent-thumb-empty" aria-hidden="true">✕</span></div>' : paper(c, i).replace('issue-paper', 'issue-paper sent-thumb')}
    <div class="sent-body"><div class="sent-main"><strong>${esc(i.title || 'Bon')}</strong><span class="badge ${status[0]}">${esc(status[1])}</span></div>
    <div class="small-copy muted">${esc(stamp(i.created_at))} · ~${esc(cm(i.length_mm))} · door ${esc(i.author)}${p.waiting ? ` · ${p.waiting} ${p.waiting === 1 ? 'wacht' : 'wachten'} nog` : ''}</div>
    ${!gone && (p.waiting || i.state === 'sending') ? button('withdraw', i.id, 'Intrekken', 'link-button') : ''}</div></li>`;
}
function desk({desk:c, session}) {
  if (!c?.id || c.id !== newsroomId()) return `<div class="page-top"><h1 class="inked">REDACTIE.</h1></div><p>${esc(c?.error || 'Laden…')}</p><a href="/redactie" data-route class="button">Alle abonnementen</a>`;
  const me = session.user.id, mine = c.owner_id === me, r = rhythm(c.rhythm);
  const member = (u, note, acts) => `<li>${face(u)}<span class="group-person"><strong>${esc(u.id === me ? 'Jij' : u.display_name)}</strong><span class="small-copy muted">${esc(note)}</span></span>${acts ? `<span class="desk-acts">${acts}</span>` : ''}</li>`;
  const act = (kind, u, label) => button(kind, c.id, label, 'link-button', `data-user="${esc(u.id)}" data-name="${esc(u.display_name)}"`);
  return `<a class="link-button desk-back" href="/redactie" data-route>← Redactie</a>
    <div class="page-top"><h1 class="inked channel-name">${esc(c.name)}</h1></div>
    ${c.suspended ? '<p class="notice warning"><strong>Dit abonnement is stilgezet</strong> door de beheerder van PostFax. Je kunt nu niets plaatsen.</p>' : ''}
    <div class="desk-grid"><section class="desk-main">
      <div class="desk-stats"><div><strong>${c.subscribers}</strong><span>${c.subscribers === 1 ? 'abonnee' : 'abonnees'}</span></div><div><strong>${c.reach}</strong><span>${c.reach === 1 ? 'printer krijgt' : 'printers krijgen'} de volgende bon</span></div></div>
      <div class="actions">${c.suspended ? '' : `<a href="/send?to=${esc(c.id)}" data-route class="button red big">Maak een bon</a>`}<a href="/abonnement/${esc(c.code)}" data-route class="button secondary">Bekijk als lezer</a></div>
      <h2 class="section-title">GEPLAATST</h2>
      ${c.issues.length ? `<ul class="sent-list">${c.issues.map(i => issueRow(c, i)).join('')}</ul>` : '<p class="empty">Nog niets geplaatst.</p>'}
    </section><aside class="desk-side">
      <section class="panel"><h2>LEZERS.</h2><div class="group-link"><input readonly value="${esc(link(c))}" aria-label="Link naar het abonnement">${button('share', c.id, navigator.share ? 'Delen' : 'Kopieer', 'button small blue')}</div>
        <p class="form-help">${c.public ? 'Openbaar: iedereen kan dit vinden en zich abonneren. Je ziet alleen hoeveel abonnees er zijn.' : 'Besloten: alleen wie de link heeft, kan zich abonneren.'}</p>
        ${c.people.length ? `<ul class="group-people">${c.people.map(u => member(u, [u.paused && 'gepauzeerd', !u.has_printer && 'nog geen printer'].filter(Boolean).join(' · ') || 'abonnee', mine ? act('reader-remove', u, 'Verwijderen') : '')).join('')}</ul>` : ''}
        ${mine ? button('relink', c.id, 'Nieuwe link maken', 'link-button') : ''}</section>
      <section class="panel"><h2>INSTELLINGEN.</h2><dl class="desk-facts"><div><dt>Te vinden</dt><dd>${c.public ? 'Openbaar' : 'Besloten'}</dd></div><div><dt>Niet geprint</dt><dd>${c.keep_days ? `weg na ${count(c.keep_days, 'dag', 'dagen')}` : 'blijft wachten'}</dd></div><div><dt>Ritme</dt><dd>${esc(r.often)}</dd></div></dl>
        ${mine ? button('settings', c.id, 'Wijzigen', 'button small secondary') : ''}</section>
      <section class="panel"><h2>MAKERS.</h2><ul class="group-people">${c.editors.map(u => member(u, u.id === c.owner_id ? 'eigenaar' : 'maakt mee', mine && u.id !== me ? act('owner', u, 'Eigenaar maken') + act('editor-remove', u, 'Verwijderen') : '')).join('')}</ul>
        <div class="actions">${mine ? button('editor', c.id, 'Vriend toevoegen', 'button small secondary') : button('leave', c.id, 'Redactie verlaten', 'link-button')}</div></section>
      <section class="panel"><h2>AUTOMATISCH.</h2><p class="small-copy">Laat een programma bonnen plaatsen. Een sleutel werkt alleen voor dit abonnement.</p>
        ${c.keys.length ? `<ul class="plain-list">${c.keys.map(k => `<li><span><strong>${esc(k.label)}</strong><br><span class="small-copy muted">${k.last_used_at ? `gebruikt ${esc(ago(k.last_used_at))}` : 'nog niet gebruikt'} · van ${esc(k.made_by)}</span></span>${button('key-revoke', c.id, 'Intrekken', 'link-button', `data-key="${esc(k.id)}" data-name="${esc(k.label)}"`)}</li>`).join('')}</ul>` : ''}
        <div class="actions">${button('key', c.id, 'Nieuwe sleutel', 'button small secondary')}</div></section>
      ${mine ? button('delete', c.id, 'Abonnement opheffen', 'link-button danger') : ''}
    </aside></div>`;
}

// ---------- dialogs and actions ----------
const settingsForm = c => `<label class="field"><span>Naam</span><input name="name" maxlength="40" required autocomplete="off" value="${esc(c.name || '')}" placeholder="bijvoorbeeld Buurtkrant"></label>
  <label class="field"><span>Waar gaat het over?</span><textarea name="description" maxlength="280" rows="3">${esc(c.description || '')}</textarea></label>
  <fieldset class="group-pick"><legend>Wie kan het vinden?</legend>
    <label class="check"><input type="radio" name="public" value="no" ${c.public ? '' : 'checked'}><span>Besloten<small>Alleen met de link</small></span></label>
    <label class="check"><input type="radio" name="public" value="yes" ${c.public ? 'checked' : ''}><span>Openbaar<small>Iedereen op PostFax vindt het en ziet de bonnen</small></span></label></fieldset>
  <fieldset class="group-pick"><legend>Als een bon niet geprint wordt</legend>
    <label class="check"><input type="radio" name="keep" value="days" ${c.keep_days === null ? '' : 'checked'}><span class="keep-days">Weggooien na <input type="number" name="keep_days" min="1" max="365" value="${c.keep_days || 7}" aria-label="Aantal dagen"> dagen</span></label>
    <label class="check"><input type="radio" name="keep" value="always" ${c.keep_days === null ? 'checked' : ''}><span>Blijven wachten</span></label></fieldset>`;
const readSettings = form => {
  const f = form.elements;
  return {name:f.name.value, description:f.description.value, public:f.public.value === 'yes', keep_days:f.keep.value === 'always' ? null : Number(f.keep_days.value)};
};
const example = token => `curl -X POST "${location.origin}/api/post?id=bon-1&title=Hallo" \\
  -H "Authorization: Bearer ${token}" \\
  -H "Content-Type: image/png" \\
  --data-binary @bon.png`;

export function actions({state, go, refresh}) {
  const post = (b, path, body = {}) => api(`/api/channels/${b.dataset.id}/${path}`, body);
  const ask = async (b, path, [title, copy, ok], body, done) => {
    if (!(await confirmAction(title, copy, ok))) return;
    await post(b, path, body); await refresh(); toast(done);
  };
  return {
    'channel-subscribe': async () => {
      const {name} = await api(`/api/channels/by-code/${code()}/subscribe`, {});
      await refresh(); toast(`Je bent geabonneerd op ${name}.`, 'party');
    },
    'channel-pause': async b => {
      const paused = b.dataset.paused === 'true';
      await post(b, 'pause', {paused}); await refresh();
      toast(paused ? 'Gepauzeerd. Je krijgt geen nieuwe bonnen.' : 'Je krijgt weer elke nieuwe bon.');
    },
    'channel-unsubscribe': b => ask(b, 'unsubscribe', [`${b.dataset.name} opzeggen?`, 'Je krijgt geen nieuwe bonnen meer. Bonnen die nog wachten, worden weggegooid.', 'Opzeggen'], {}, 'Opgezegd.'),
    'channel-report': async () => openDialog('MELDEN.', '<label class="field"><span>Wat is er mis?</span><textarea name="reason" maxlength="500" rows="4" required></textarea><div class="form-help">De beheerder van PostFax leest dit, met jouw naam erbij.</div></label>', async ({form}) => {
      await api(`/api/channels/by-code/${code()}/report`, {reason:form.elements.reason.value});
      closeDialog(); toast('Bedankt, je melding is verstuurd.');
    }, 'Versturen'),
    'channel-view': async b => {
      const dialog = $('#slip-dialog');
      dialog.innerHTML = `<div class="slip-view"><div class="slip-view-head"><div><h2 id="slip-title">${esc(b.dataset.title)}</h2><p class="small-copy">${esc(b.dataset.meta)}</p></div><button class="slip-close" data-action="slip-close" aria-label="Sluiten">✕</button></div>
        <div class="slip-scroll" tabindex="0"><div class="slip-paper"><img src="/api/channels/${esc(b.dataset.channel)}/issues/${esc(b.dataset.id)}/preview.png" alt="${esc(b.dataset.title)}"></div></div></div>`;
      dialog.showModal();
    },
    'channel-new': async () => openDialog('NIEUW ABONNEMENT.', settingsForm({public:false, keep_days:7}), async ({form}) => {
      const {id} = await api('/api/channels', readSettings(form));
      closeDialog(); await go(`/redactie/${id}`); toast('Je abonnement staat klaar.', 'party');
    }, 'Maak abonnement'),
    'channel-settings': async b => openDialog('INSTELLINGEN.', settingsForm(state.desk), async ({form}) => {
      await post(b, 'settings', readSettings(form)); closeDialog(); await refresh(); toast('Opgeslagen.');
    }, 'Opslaan'),
    'channel-share': async () => shareLink(link(state.desk), state.desk.name, `Neem een abonnement op ${state.desk.name} op PostFax`),
    'channel-relink': b => ask(b, 'link', ['Nieuwe link maken?', 'De oude link werkt daarna niet meer. Wie al abonnee is, blijft dat.', 'Nieuwe link'], {}, 'De link is vernieuwd.'),
    'channel-withdraw': async b => {
      if (!(await confirmAction('Bon intrekken?', 'Printers waar hij nog wacht, printen hem niet meer. Wat al geprint is, blijft geprint.', 'Intrekken'))) return;
      const {stopped} = await api(`/api/channels/${state.desk.id}/issues/${b.dataset.id}/withdraw`, {});
      await refresh(); toast(`Ingetrokken bij ${count(stopped, 'printer', 'printers')}.`);
    },
    'channel-reader-remove': b => ask(b, 'subscribers/remove', [`${b.dataset.name} verwijderen?`, 'Bonnen die nog wachten, worden weggegooid. De link wordt ook vernieuwd.', 'Verwijderen'], {user_id:b.dataset.user}, 'Verwijderd.'),
    'channel-editor': async b => {
      const people = state.desk.candidates;
      openDialog('WIE MAAKT MEE?', people.length ? `<fieldset class="group-pick"><legend class="visually-hidden">Kies een vriend</legend>${people.map(f => `<label class="check"><input type="checkbox" value="${esc(f.id)}">${face(f)}<span>${esc(f.display_name)}</span></label>`).join('')}</fieldset><p class="form-help">Wie meemaakt, kan bonnen plaatsen, bonnen intrekken en sleutels maken.</p>` : '<p>Alleen vrienden die maker zijn, kunnen meemaken. Een beheerder zet iemand op maker in Beheer.</p>', async ({ids}) => {
        if (!ids.length) throw new Error('Kies wie er meemaakt.');
        for (const user_id of ids) await post(b, 'editors', {user_id});
        closeDialog(); await refresh(); toast('Toegevoegd.');
      }, people.length ? 'Toevoegen' : '');
    },
    'channel-editor-remove': b => ask(b, 'editors/remove', [`${b.dataset.name} verwijderen?`, 'Sleutels van deze persoon werken meteen niet meer.', 'Verwijderen'], {user_id:b.dataset.user}, 'Verwijderd uit de redactie.'),
    'channel-owner': b => ask(b, 'owner', [`${b.dataset.name} eigenaar maken?`, 'Alleen de eigenaar wijzigt instellingen, makers en lezers. Jij blijft meemaken.', 'Overdragen'], {user_id:b.dataset.user}, 'Overgedragen.'),
    'channel-leave': async b => {
      if (!(await confirmAction('Redactie verlaten?', 'Je kunt dan niets meer plaatsen. Jouw sleutels werken niet meer.', 'Verlaten'))) return;
      await post(b, 'leave'); await go('/redactie', true); toast('Je bent uit de redactie.');
    },
    'channel-key': async b => openDialog('NIEUWE SLEUTEL.', '<label class="field"><span>Waarvoor is hij?</span><input name="label" maxlength="40" required autocomplete="off" placeholder="bijvoorbeeld Weerbericht"></label>', async ({form}) => {
      const {token} = await post(b, 'keys', {label:form.elements.label.value});
      await refresh();
      openDialog('JE SLEUTEL.', `<p>Bewaar hem nu: je ziet hem maar één keer.</p><div class="group-link"><input readonly value="${esc(token)}" aria-label="Sleutel"><button type="button" class="button small blue" data-action="copy" data-text="${esc(token)}">Kopieer</button></div>
        <p class="key-how">Plaats zo een PNG van 384 pixels breed, in zwart-wit:</p><pre class="key-example">${esc(example('pfk_…'))}</pre><button type="button" class="link-button" data-action="copy" data-text="${esc(example(token))}">Kopieer met sleutel</button>
        <p class="form-help">Gebruik voor elke bon een eigen <code>id</code>. Stuur je hetzelfde id nog eens, dan wordt er niets dubbel geprint.</p>`, async () => {}, '');
    }, 'Maak sleutel'),
    'channel-key-revoke': b => ask(b, `keys/${b.dataset.key}/revoke`, [`Sleutel ${b.dataset.name} intrekken?`, 'Het programma dat hem gebruikt, kan dan niets meer plaatsen.', 'Intrekken'], {}, 'Ingetrokken.'),
    'channel-delete': async b => {
      if (!(await confirmAction('Abonnement opheffen?', 'Alle abonnees, bonnen en sleutels verdwijnen. Wat nog wacht, wordt niet geprint. Dit kun je niet terugdraaien.', 'Opheffen'))) return;
      await post(b, 'delete'); await go('/redactie', true); toast('Abonnement opgeheven.');
    },
  };
}
