// Groups on the Vrienden page: make one, invite people, join by link, manage it.
import {$, esc, api, toast, confirmAction, copyText} from './ui.js';

const firstName = u => String(u?.display_name || u?.username || '?').split(' ')[0];
const link = g => `${location.origin}/groep/${g.code}`;
export const face = u => u.avatar ? `<img class="avatar tiny" src="${esc(u.avatar)}" alt="">` : `<span class="avatar tiny" aria-hidden="true">${esc((u.display_name || u.username || '?')[0].toUpperCase())}</span>`;
const button = (kind, id, label, cls, more = '') => `<button class="${cls}" data-action="group-${kind}" data-id="${esc(id)}" ${more}>${label}</button>`;

function invitation(g) {
  const inside = g.members.filter(m => m.state === 'member');
  return `<article class="contact group"><h3>${esc(g.name)}</h3><p>${esc(g.invited_by || 'Iemand')} nodigt je uit. In de groep: ${esc(inside.map(firstName).join(', '))}.</p>
    <div class="actions">${button('accept', g.id, 'Meedoen', 'button small blue')}${button('decline', g.id, 'Afwijzen', 'button small secondary')}</div></article>`;
}
function card(g, me) {
  const inside = g.members.filter(m => m.state === 'member'), invited = g.members.filter(m => m.state === 'invited'), mine = g.owner_id === me;
  const canSend = inside.some(m => m.id !== me && m.has_printer);
  const person = m => `<li>${face(m)}<span class="group-person"><strong>${esc(m.id === me ? 'Jij' : m.display_name)}</strong><span class="small-copy muted">${[m.id === g.owner_id && 'beheert de groep', m.state === 'invited' ? 'uitgenodigd' : !m.has_printer && 'nog geen printer'].filter(Boolean).join(' · ')}</span></span>${mine && m.id !== me ? button('remove', g.id, m.state === 'invited' ? 'Intrekken' : 'Verwijderen', 'link-button', `data-user="${esc(m.id)}" data-name="${esc(firstName(m))}"`) : ''}</li>`;
  return `<article class="contact group"><h3>${esc(g.name)}</h3>
    <ul class="group-people">${[...inside, ...invited].map(person).join('')}</ul>
    <div class="actions">${canSend ? `<a href="/send?to=${esc(g.id)}" data-route class="button small red">Stuur post</a>` : ''}${button('invite', g.id, 'Uitnodigen', `button small ${canSend ? 'secondary' : 'blue'}`)}</div>
    <details data-key="g-${esc(g.id)}"><summary class="small-copy">Meer</summary><div class="actions">${mine ? button('rename', g.id, 'Naam wijzigen', 'link-button') + button('relink', g.id, 'Nieuwe link', 'link-button') : ''}${inside.length > 1 ? button('leave', g.id, 'Groep verlaten', 'link-button') : ''}${mine ? button('delete', g.id, 'Groep opheffen', 'link-button') : ''}</div></details></article>`;
}
export function section(state) {
  const me = state.session.user.id, invites = state.groups.filter(g => g.state === 'invited'), groups = state.groups.filter(g => g.state === 'member');
  return `<h2 class="section-title">GROEPEN${groups.length ? ` / ${groups.length}` : ''}</h2>
    ${invites.length + groups.length ? `<div class="friends-grid">${invites.map(invitation).join('')}${groups.map(g => card(g, me)).join('')}</div>` : '<p>Eén bon sturen naar iedereen tegelijk. Maak een groep en nodig mensen uit.</p>'}
    <p class="group-new"><button class="button yellow" data-action="group-new">Nieuwe groep</button></p>`;
}

export const loadJoin = async () => {
  try { return await api(`/api/groups/join/${encodeURIComponent(location.pathname.split('/')[2] || '')}`); }
  catch (e) { return {error:e.message}; }
};
export function joinPage({joining}) {
  const g = joining || {};
  if (!g.id) return `<div class="page narrow"><div class="page-top"><h1 class="inked">GROEP.</h1></div><p>${esc(g.error || 'Laden…')}</p><a href="/friends" data-route class="button">Naar je groepen</a></div>`;
  return `<div class="page narrow"><div class="page-top"><h1 class="inked">${esc(g.name.toUpperCase())}.</h1></div>
    <p>${g.joined ? 'Je zit al in deze groep.' : 'Doe mee, dan kun je iedereen in de groep tegelijk post sturen. Hun post komt uit jouw printer.'}</p>
    <ul class="group-people">${g.members.map(m => `<li>${face(m)}<span class="group-person"><strong>${esc(m.display_name)}</strong><span class="small-copy muted">@${esc(m.username)}</span></span></li>`).join('')}</ul>
    <div class="actions">${g.joined ? `<a href="/send?to=${esc(g.id)}" data-route class="button red">Stuur post</a>` : '<button class="button red big" data-action="group-join">Meedoen</button>'}<a href="/friends" data-route class="button secondary">${g.joined ? 'Naar je groepen' : 'Niet nu'}</a></div></div>`;
}

const nameField = (value = '') => `<label class="field"><span>Naam</span><input id="group-name" maxlength="24" autocomplete="off" value="${esc(value)}" placeholder="bijvoorbeeld Huisgenoten"><div class="form-help">Komt op de bon te staan.</div></label>`;
function picker(people) {
  return people.length ? `<fieldset class="group-pick"><legend>Wie nodig je uit?</legend>${people.map(f => `<label class="check"><input type="checkbox" value="${esc(f.id)}">${face(f)}<span>${esc(f.display_name)}</span></label>`).join('')}</fieldset>` : '';
}
export function openDialog(title, body, save, label) {
  const dialog = $('#group-dialog');
  if (dialog.open) dialog.close();
  dialog.innerHTML = `<div class="slip-view"><div class="slip-view-head"><h2 id="group-title">${title}</h2><button class="slip-close" data-action="group-close" aria-label="Sluiten">✕</button></div>
    <form id="group-form">${body}<p class="form-error" id="group-error" role="alert"></p>${label ? `<button class="button red wide" type="submit">${label}</button>` : ''}</form></div>`;
  const form = $('#group-form', dialog);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('[type=submit]');
    if (!submit || submit.disabled) return;
    submit.disabled = true;
    try { await save({name:$('#group-name')?.value.trim(), ids:[...form.querySelectorAll('input[type=checkbox]:checked')].map(x => x.value), form}); }
    catch (e) { $('#group-error').textContent = e.message; }
    finally { submit.disabled = false; }
  });
  dialog.showModal();
}
export const closeDialog = () => $('#group-dialog').close();
export async function shareLink(url, title, text) {
  if (!navigator.share) return copyText(url);
  try { await navigator.share({title, text, url}); }
  catch (e) { if (e.name !== 'AbortError') await copyText(url); }
}
const open = openDialog, close = closeDialog;

export function actions({state, go, refresh}) {
  const find = b => state.groups.find(g => g.id === b.dataset.id);
  const friends = () => state.friends.filter(f => f.relationship === 'accepted');
  const post = (b, path, body = {}) => api(`/api/groups/${b.dataset.id}/${path}`, body);
  function invite(g) {
    const people = friends().filter(f => !g.members.some(m => m.id === f.id));
    open('UITNODIGEN.', `<div class="field"><span>Deel de link</span><div class="group-link"><input readonly value="${esc(link(g))}" aria-label="Groepslink"><button type="button" class="button small blue" data-action="group-share" data-id="${esc(g.id)}">${navigator.share ? 'Delen' : 'Kopieer'}</button></div><div class="form-help">Iedereen met deze link en een PostFax-account kan meedoen.</div></div>${picker(people)}`,
      async ({ids}) => {
        if (!ids.length) throw new Error('Kies wie je uitnodigt.');
        await api(`/api/groups/${g.id}/invite`, {user_ids:ids});
        close(); await refresh(); toast('Uitgenodigd.');
      }, people.length ? 'Nodig uit' : '');
  }
  return {
    'group-close': async () => close(),
    'group-new': async () => open('NIEUWE GROEP.', nameField() + picker(friends()), async ({name, ids}) => {
      if (!name) throw new Error('Geef de groep een naam.');
      const {id} = await api('/api/groups', {name, user_ids:ids});
      close(); await refresh();
      const g = state.groups.find(x => x.id === id);
      if (g) invite(g);
      toast('Groep gemaakt.');
    }, 'Maak groep'),
    'group-invite': async b => { const g = find(b); if (g) invite(g); },
    'group-share': async b => {
      const g = find(b);
      return shareLink(link(g), `PostFax-groep ${g.name}`, `Doe mee met ${g.name} op PostFax`);
    },
    'group-rename': async b => {
      const g = find(b);
      open('NAAM.', nameField(g.name), async ({name}) => { await api(`/api/groups/${g.id}/rename`, {name}); close(); await refresh(); }, 'Opslaan');
    },
    'group-relink': async b => {
      if (!(await confirmAction('Nieuwe link maken?', 'De oude link werkt daarna niet meer. Wie al in de groep zit, blijft erin.', 'Nieuwe link'))) return;
      await post(b, 'link'); await refresh(); const g = find(b); if (g) invite(g);
    },
    'group-accept': async b => { await post(b, 'accept'); await refresh(); toast('Je zit in de groep!', 'party'); },
    'group-decline': async b => { await post(b, 'leave'); await refresh(); toast('Afgewezen.'); },
    'group-leave': async b => {
      if (!(await confirmAction('Groep verlaten?', 'Je krijgt geen nieuwe post van deze groep meer. Post die al wacht, blijft staan.', 'Verlaten'))) return;
      await post(b, 'leave'); await refresh(); toast('Je bent uit de groep.');
    },
    'group-remove': async b => {
      if (!(await confirmAction(`${b.dataset.name} verwijderen?`, 'De groepslink wordt ook vernieuwd, zodat de oude niet meer werkt.', 'Verwijderen'))) return;
      await post(b, 'remove', {user_id:b.dataset.user}); await refresh(); toast('Verwijderd uit de groep.');
    },
    'group-delete': async b => {
      if (!(await confirmAction('Groep opheffen?', 'De groep verdwijnt voor iedereen. Post die al wacht, wordt nog wel geprint.', 'Opheffen'))) return;
      await post(b, 'delete'); await refresh(); toast('Groep opgeheven.');
    },
    'group-join': async () => {
      const {name} = await api(`/api/groups/join/${encodeURIComponent(location.pathname.split('/')[2])}`, {});
      await go('/friends', true);
      toast(`Je zit in ${name}!`, 'party');
    },
  };
}
