// Admin portal: every printer, its logs, remote actions, firmware and invites.
import {$, esc, api, toast, confirmAction, copyText, patch, logList, ago, stamp, ledInfo} from './ui.js';

export const admin = {data:null, logs:[], device:null, level:'all', older:true, invite:null, firmware:null, token:null, channels:[], me:null};
const BAD_RESETS = new Set([4,5,6,7,9,14,15]);
const BOARDS = {5:'lolin_c3_mini', 9:'lolin_s3_mini'};
const boardLabel = b => ({lolin_c3_mini:'ESP32-C3', lolin_s3_mini:'ESP32-S3'})[b] || b || 'onbekend board';
const kb = n => n == null ? '—' : `${Math.round(n / 1024)} kB`;
const uptime = ms => {
  if (ms == null) return '—';
  const m = Math.floor(ms / 60000);
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} u ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor(m % 1440 / 60)} u`;
};
const clock = ms => new Date(ms).toLocaleTimeString('nl-NL', {hour:'2-digit', minute:'2-digit'});
const rssiLabel = r => r == null ? '—' : `${r} dBm${r < -80 ? ' (zwak)' : r < -67 ? ' (matig)' : ''}`;

export function adminDeviceIdFromPath(path = location.pathname) {
  const m = /^\/admin\/(slip-[a-f0-9]{12})$/.exec(path);
  return m ? m[1] : null;
}

export async function loadAdmin() {
  [admin.data, admin.channels] = await Promise.all([api('/api/admin'), api('/api/admin/channels')]);
  const id = adminDeviceIdFromPath();
  if (id !== admin.device) { admin.device = id; admin.logs = []; admin.older = true; }
  if (id) await loadLogs();
}

async function loadLogs() {
  const latest = await api(`/api/admin/devices/${admin.device}/logs?limit=200`);
  // Keep older pages that were loaded with "Ouder laden".
  const oldest = latest.at(-1)?.id;
  const kept = admin.logs.filter(l => oldest != null && l.id < oldest);
  admin.logs = [...latest, ...kept];
  if (latest.length < 200 && !kept.length) admin.older = false;
}

const deviceOf = id => admin.data?.devices.find(d => d.id === id);

function statusChips(d) {
  const led = ledInfo(d.desired_led);
  return `<div class="chips">
    <span class="chip ${d.online ? 'ok' : 'bad'}">${d.online ? 'Online' : 'Offline'} · ${esc(ago(d.state_at))}</span>
    <span class="chip">${esc(d.fw ? `fw ${d.fw}` : 'fw ?')} · ${esc(boardLabel(d.board))}</span>
    ${d.paper === 'out' ? '<span class="chip bad">Papier op</span>' : d.paper === 'near_end' ? '<span class="chip warn">Papier bijna op</span>' : ''}
    ${d.printer === 'busy' ? '<span class="chip warn">Printer bezig</span>' : ''}
    ${d.reset_reason != null && BAD_RESETS.has(d.reset_reason) ? `<span class="chip bad">Herstart: ${esc(d.reset_label)}</span>` : ''}
    ${d.auto_print ? '<span class="chip">Auto-print</span>' : ''}
    <span class="chip"><span class="led-dot ${esc(led.effect)}" style="--led:${esc(led.color)}"></span>${esc(led.label)}</span>
  </div>`;
}

function deviceTile(d) {
  return `<article class="admin-device ${d.online ? '' : 'offline'}">
    <div class="admin-device-head">
      <div><h3>${esc(d.name)}</h3><span class="mono small-copy">${esc(d.id)}</span></div>
      <a class="button small" href="/admin/${esc(d.id)}" data-route>Open</a>
    </div>
    ${statusChips(d)}
    <dl class="kv">
      <dt>Eigenaar</dt><dd>${d.owner ? `@${esc(d.owner.username)}` : '<strong>niemand</strong>'}</dd>
      <dt>Post wacht</dt><dd>${d.waiting}</dd>
      <dt>Opdracht</dt><dd>${d.active_job ? `${esc(d.active_job.kind)} · ${esc(d.active_job.state)}` : '—'}</dd>
      <dt>Wifi</dt><dd>${esc(rssiLabel(d.rssi))}</dd>
    </dl>
    ${d.last_log ? `<p class="last-log log ${esc(d.last_log.level)}"><span class="mono">${esc(ago(d.last_log.at))}</span> ${esc(d.last_log.message)}</p>` : ''}
  </article>`;
}

function actionButton(d, action, label, extra = '', cls = 'secondary') {
  return `<button class="button small ${cls}" data-action="admin-device" data-id="${esc(d.id)}" data-kind="${action}" ${extra}>${label}</button>`;
}

function deviceDetail(d) {
  const users = admin.data.users;
  const releases = admin.data.releases.filter(r => !d.board || r.board === d.board);
  const off = d.online ? '' : 'disabled title="Printer is offline"';
  return `<section class="admin-detail">
    <div class="admin-device-head">
      <div><h2>${esc(d.name)}</h2><span class="mono small-copy">${esc(d.id)}</span></div>
      <a class="link-button" href="/admin" data-route>← Alle printers</a>
    </div>
    ${statusChips(d)}
    <dl class="kv wide">
      <dt>Eigenaar</dt><dd>${d.owner ? `${esc(d.owner.display_name)} (@${esc(d.owner.username)})` : 'niemand — wacht op koppeling'}</dd>
      <dt>Laatst gehoord</dt><dd>${esc(stamp(d.state_at))} (${esc(ago(d.state_at))})</dd>
      <dt>Verbonden sinds</dt><dd>${esc(stamp(d.connected_at))}</dd>
      <dt>Firmware</dt><dd>${esc(d.fw || '?')} · ${esc(boardLabel(d.board))}</dd>
      <dt>Laatste herstart</dt><dd>${esc(d.reset_label || '—')}</dd>
      <dt>Uptime</dt><dd>${esc(uptime(d.uptime_ms))}</dd>
      <dt>Vrij geheugen</dt><dd>${esc(kb(d.free_heap))}${d.max_alloc != null ? ` <span class="muted">(grootste blok ${esc(kb(d.max_alloc))}${d.max_alloc < 45000 ? ', krap voor TLS' : ''})</span>` : ''}</dd>
      <dt>Wifi</dt><dd>${esc(d.ssid || '?')} · ${esc(rssiLabel(d.rssi))}</dd>
      <dt>IP / MAC</dt><dd class="mono">${esc(d.ip || '—')} · ${esc(d.mac || '—')}</dd>
      <dt>Papier / CTS</dt><dd>${esc(d.paper)} · ${esc(d.printer_cts || '—')}</dd>
      <dt>Post wacht</dt><dd>${d.waiting} (deze week ${d.printed_week} geprint)</dd>
      <dt>Opdracht</dt><dd>${d.active_job ? `${esc(d.active_job.kind)} · ${esc(d.active_job.state)}${d.active_job.error ? ` · ${esc(d.active_job.error)}` : ''}` : '—'}</dd>
      <dt>Update</dt><dd>${d.ota ? `${esc(d.ota.version)} · ${esc(d.ota.state)}${d.ota.error ? ` · ${esc(d.ota.error)}` : ''} · ${esc(ago(d.ota.created_at))}` : '—'}</dd>
    </dl>
    <h3 class="section-title">BEDIENING</h3>
    <div class="actions">
      ${actionButton(d, 'identify', 'Laat knipperen', off, '')}
      ${actionButton(d, 'get_state', 'Status opvragen', off)}
      ${actionButton(d, 'ping', 'Ping', off)}
      ${d.watch_until > Date.now() ? actionButton(d, 'watch', `Live tot ${esc(clock(d.watch_until))} · stop`, 'data-minutes="0"', '') : actionButton(d, 'watch', 'Live volgen (10 min)', 'data-minutes="10"')}
      ${actionButton(d, 'test_print', 'Testbon', off)}
      ${d.owner ? '' : actionButton(d, 'print_claim', 'Claimbon printen', off, 'blue')}
      ${actionButton(d, 'clear_jobs', 'Wachtrij vrijmaken')}
      ${actionButton(d, 'auto_print', d.auto_print ? 'Auto-print uit' : 'Auto-print aan', `data-enabled="${!d.auto_print}"`)}
      ${actionButton(d, 'power_save', 'Zuinig printen aan', `data-enabled="true" ${off}`)}
      ${actionButton(d, 'power_save', 'Zuinig printen uit', `data-enabled="false" ${off}`)}
      ${actionButton(d, 'reboot', 'Herstarten', off)}
      ${actionButton(d, 'open_portal', 'Wifi-portal openen', off)}
      ${actionButton(d, 'reset_credentials', 'Device-sleutel wissen')}
      ${d.owner ? actionButton(d, 'unclaim', 'Ontkoppelen', '', 'red') : ''}
      ${!d.owner && !d.online ? actionButton(d, 'forget', 'Vergeten', '', 'red') : ''}
    </div>
    <form class="inline-form" data-form="admin-assign" data-id="${esc(d.id)}">
      <label class="field"><span>Koppel aan gebruiker</span><select name="user_id" required>${users.map(u => `<option value="${esc(u.id)}" ${d.owner?.id === u.id ? 'selected' : ''}>${esc(u.display_name)} (@${esc(u.username)})</option>`).join('')}</select></label>
      <button class="button small" type="submit" ${d.owner ? 'disabled title="Ontkoppel eerst"' : ''}>Koppelen</button>
    </form>
    <form class="inline-form" data-form="admin-ota" data-id="${esc(d.id)}">
      <label class="field"><span>Firmware installeren</span><select name="release_id" required>${releases.length ? releases.map(r => `<option value="${esc(r.id)}">${esc(r.version)} · ${esc(boardLabel(r.board))} · ${esc(stamp(r.created_at))}</option>`).join('') : '<option value="">Nog geen firmware geüpload</option>'}</select></label>
      <label class="check"><input type="checkbox" name="force"> ook als deze versie al draait</label>
      <button class="button small red" type="submit" ${releases.length && d.online ? '' : 'disabled'}>Installeren</button>
    </form>
    <details data-key="expert-${esc(d.id)}"><summary>Expertinstellingen (JSON)</summary>
      <form data-form="admin-config" data-id="${esc(d.id)}">
        <label class="field"><span>Velden: name, led_max, printer_baud, heat {enabled,dots,time,interval}, button_normally_closed, low_tx_power. Firmware 0.4+: server_url, print_low_priority, print_prefetch</span><textarea name="settings" required placeholder='{"led_max":96}'></textarea></label>
        <button class="button small secondary" type="submit" ${off}>Versturen</button>
      </form>
      ${d.settings ? `<pre class="admin-data">${esc(JSON.stringify(d.settings, null, 2))}</pre>` : ''}
    </details>
  </section>`;
}

function logsPanel() {
  const levels = [['all','Alles'],['warn','Waarschuwingen'],['error','Fouten'],['device','Alleen printer']];
  const shown = admin.logs.filter(l => admin.level === 'all' || (admin.level === 'device' ? l.source === 'device' : admin.level === 'warn' ? l.level !== 'info' : l.level === 'error'));
  return `<section class="admin-logs">
    <div class="logs-head"><h3 class="section-title">LOGBOEK</h3>
      <div class="segmented">${levels.map(([k, label]) => `<button data-action="admin-log-level" data-level="${k}" class="${admin.level === k ? 'active' : ''}">${label}</button>`).join('')}</div>
      <button class="button small secondary" data-action="admin-copy-logs">Kopieer</button>
    </div>
    <p class="form-help">Ververst elke paar seconden. Nieuwste bovenaan.</p>
    ${logList(shown, `admin-${admin.device}`)}
    ${admin.older ? '<button class="button small secondary" data-action="admin-older-logs">Ouder laden</button>' : ''}
  </section>`;
}

function firmwareSection(data) {
  const f = admin.firmware;
  return `<section class="panel mint">
    <h2>FIRMWARE.</h2>
    <form data-form="admin-release">
      <label class="field"><span>firmware.bin uit PlatformIO (.pio/build/&lt;env&gt;/firmware.bin)</span><input type="file" name="binary" accept=".bin,application/octet-stream" required data-action-change="admin-firmware-file"></label>
      <p class="form-help" id="firmware-found">${f ? (f.error ? esc(f.error) : `Gevonden: ${esc(f.version || 'versie onbekend')} voor ${esc(boardLabel(f.board))}, ${Math.round(f.size / 1024)} kB.`) : 'Versie en board worden uit het bestand gelezen.'}</p>
      <div class="form-row">
        <label class="field"><span>Versie</span><input name="version" maxlength="32" value="${esc(f?.version || '')}" placeholder="0.3.0"></label>
        <label class="field"><span>Board</span><select name="board">${['lolin_c3_mini','lolin_s3_mini'].map(b => `<option value="${b}" ${f?.board === b ? 'selected' : ''}>${boardLabel(b)}</option>`).join('')}</select></label>
      </div>
      <label class="field"><span>Notitie (optioneel)</span><input name="notes" maxlength="500" placeholder="Wat is er veranderd?"></label>
      <button class="button" type="submit">Uploaden</button>
    </form>
    <h3 class="section-title">RELEASES</h3>
    ${data.releases.length ? `<ul class="plain-list">${data.releases.map(r => `<li><div><strong>${esc(r.version)}</strong> · ${esc(boardLabel(r.board))} · ${Math.round(r.size / 1024)} kB<br><span class="small-copy muted">${esc(stamp(r.created_at))} · sha ${esc(r.sha256.slice(0, 10))}${r.notes ? ` · ${esc(r.notes)}` : ''}</span></div><button class="link-button" data-action="admin-delete-release" data-id="${esc(r.id)}">Verwijder</button></li>`).join('')}</ul>` : '<p class="small-copy">Nog geen firmware geüpload.</p>'}
    <p class="form-help">Installeren doe je per printer: open de printer hierboven.</p>
  </section>`;
}

function otaSection(data) {
  if (!data.ota.length) return '';
  const name = id => deviceOf(id)?.name || id;
  return `<h3 class="section-title">UPDATES</h3><div class="table-wrap"><table><thead><tr><th>Printer</th><th>Versie</th><th>Status</th><th>Wanneer</th></tr></thead><tbody>${data.ota.map(o => `<tr><td>${esc(name(o.device_id))}</td><td>${esc(o.version || '?')}</td><td><span class="badge ${o.state === 'success' ? 'green' : ['failed','rolled_back','uncertain'].includes(o.state) ? 'red' : 'yellow'}">${esc(o.state)}</span>${o.error ? `<br><span class="small-copy">${esc(o.error)}</span>` : ''}</td><td class="small-copy">${esc(ago(o.created_at))}</td></tr>`).join('')}</tbody></table></div>`;
}

function jobsSection(data) {
  if (!data.jobs.length) return '';
  const name = id => deviceOf(id)?.name || id;
  return `<details data-key="admin-jobs"><summary class="section-title">LAATSTE PRINTOPDRACHTEN</summary><div class="table-wrap"><table><thead><tr><th>Printer</th><th>Soort</th><th>Status</th><th>Wanneer</th></tr></thead><tbody>${data.jobs.map(j => `<tr><td>${esc(name(j.device_id))}</td><td>${esc(j.kind)} · ${j.height} rijen</td><td><span class="badge ${j.state === 'printed' ? 'green' : ['failed','uncertain'].includes(j.state) ? 'red' : ''}">${esc(j.state)}</span>${j.error ? `<br><span class="small-copy">${esc(j.error)}</span>` : ''}${j.attempts > 1 ? `<br><span class="small-copy">poging ${j.attempts}</span>` : ''}</td><td class="small-copy">${esc(ago(j.created_at))}</td></tr>`).join('')}</tbody></table></div></details>`;
}

function roleSwitches(u) {
  const boss = u.is_admin || u.named_admin, me = u.id === admin.me;
  const box = (action, label, on, fixed) => `<label class="role-switch"><span>${label}</span><input type="checkbox" class="switch" data-action="${action}" data-id="${esc(u.id)}" data-name="${esc(u.display_name)}" ${on ? 'checked' : ''} ${fixed ? `disabled title="${esc(fixed)}"` : ''} aria-label="${esc(u.display_name)}: ${label}"></label>`;
  return `<div class="role-switches">${box('admin-boss', 'Beheerder', boss, u.named_admin ? 'Vast ingesteld op de server' : boss && me ? 'Jezelf kun je niet uitzetten' : '')}${box('admin-maker', 'Maker', boss || u.channel_maker, boss ? 'Een beheerder is altijd maker' : '')}</div>`;
}
function peopleSection(data) {
  const owned = id => data.devices.filter(d => d.owner?.id === id).length;
  return `<section class="panel">
    <h2>MENSEN.</h2>
    <ul class="plain-list">${data.users.map(u => `<li><div><strong>${esc(u.display_name)}</strong> <span class="mono small-copy">@${esc(u.username)}</span><br><span class="small-copy muted">sinds ${esc(stamp(u.created_at))} · ${owned(u.id)} printer${owned(u.id) === 1 ? '' : 's'}</span></div>${roleSwitches(u)}</li>`).join('')}</ul>
    <p class="small-copy muted">Beheerders zien Beheer en kunnen bij ieders printer. Makers zien de Redactie en kunnen abonnementen maken. Een beheerder is altijd ook maker.</p>
    <h3 class="section-title">UITNODIGEN</h3>
    <p class="small-copy">${data.invites.open} open uitnodiging${data.invites.open === 1 ? '' : 'en'}. Een code is 30 dagen geldig en werkt één keer.</p>
    ${admin.invite ? `<div class="invite-box"><span class="code-display">${esc(admin.invite.code)}</span><button class="button small" data-action="copy" data-text="${esc(`${location.origin}/account?invite=${admin.invite.code}`)}">Kopieer uitnodigingslink</button></div>` : ''}
    <div><button class="button small blue" data-action="admin-invite">Maak uitnodiging</button></div>
    <h3 class="section-title">SLEUTELS</h3>
    <p class="small-copy">Voor <span class="mono">npm run pfx</span>: printers en logs vanaf de command line. Zet de sleutel in <span class="mono">.env</span> als <span class="mono">POSTFAX_TOKEN</span>. Je ziet hem maar één keer.</p>
    ${admin.token ? `<div class="invite-box"><span class="code-display mono token">${esc(admin.token.token)}</span><button class="button small" data-action="copy" data-text="${esc(`POSTFAX_TOKEN=${admin.token.token}`)}">Kopieer</button></div>` : ''}
    ${data.tokens?.length ? `<ul class="plain-list">${data.tokens.map(t => `<li><div><strong>${esc(t.label)}</strong> <span class="mono small-copy">@${esc(t.username)}</span><br><span class="small-copy muted">gemaakt ${esc(stamp(t.created_at))} · ${t.last_used_at ? `laatst gebruikt ${esc(ago(t.last_used_at))}` : 'nog niet gebruikt'}</span></div><button class="link-button" data-action="admin-revoke-token" data-id="${esc(t.id)}">Intrekken</button></li>`).join('')}</ul>` : ''}
    <form class="inline-form" data-form="admin-token">
      <label class="field"><span>Naam</span><input name="label" maxlength="40" value="claude" required></label>
      <button class="button small" type="submit">Maak sleutel</button>
    </form>
  </section>`;
}

export function adminPage() {
  const data = admin.data;
  if (!data) return '<div class="page"><p class="loading">Beheer laden…</p></div>';
  const d = admin.device && deviceOf(admin.device);
  if (admin.device) {
    return `<div class="page admin">${d ? `<div class="admin-detail-grid"><div id="admin-detail">${deviceDetail(d)}</div><div id="admin-logs">${logsPanel()}</div></div>` : '<h1>ONBEKENDE PRINTER.</h1><a href="/admin" data-route class="button">Terug</a>'}</div>`;
  }
  return `<div class="page admin">
    <div class="page-top"><h1 class="inked">BEHEER.</h1>${data.commit ? `<p class="mono small-copy">versie ${esc(data.commit)}</p>` : ''}</div>
    ${data.checks?.length ? `<div class="notice warning"><strong>Configuratie:</strong> ${data.checks.map(esc).join(' · ')}</div>` : ''}
    <h2 class="section-title">PRINTERS / ${data.devices.length}</h2>
    <div id="admin-devices" class="admin-devices">${adminDevicesHtml()}</div>
    <div class="admin-grid">${firmwareSection(data)}<div id="admin-people">${peopleSection(data)}</div></div>
    <div id="admin-channels">${channelsSection()}</div>
    <div id="admin-tables">${otaSection(data)}${jobsSection(data)}</div>
  </div>`;
}
// Public channels, and private ones somebody reported.
function channelsSection() {
  if (!admin.channels.length) return '';
  const list = admin.channels.slice().sort((a, b) => b.reports.length - a.reports.length);
  return `<h2 class="section-title">ABONNEMENTEN / ${list.length}</h2><ul class="plain-list admin-channels">${list.map(c => `<li><div><strong>${esc(c.name)}</strong> <span class="small-copy muted">@${esc(c.owner)} · ${c.public ? 'openbaar' : 'besloten'} · ${c.subscribers} ${c.subscribers === 1 ? 'abonnee' : 'abonnees'}</span>${c.description ? `<br><span class="small-copy">${esc(c.description)}</span>` : ''}${c.reports.map(r => `<p class="small-copy warn-text">Melding van @${esc(r.username)}, ${esc(ago(r.created_at))}: ${esc(r.reason)}</p>`).join('')}</div>
    <div class="actions">${c.suspended_at ? '<span class="badge red">Stilgezet</span>' : `<a class="link-button" href="/abonnement/${esc(c.code)}" data-route>Bekijk</a>`}<button class="button small secondary" data-action="admin-channel" data-id="${esc(c.id)}" data-kind="${c.suspended_at ? 'restore' : 'suspend'}" data-name="${esc(c.name)}">${c.suspended_at ? 'Weer toestaan' : 'Stilzetten'}</button></div></li>`).join('')}</ul>`;
}
const adminDevicesHtml = () => admin.data.devices.length ? admin.data.devices.map(deviceTile).join('') : '<div class="empty">Nog geen printer heeft zich gemeld.</div>';

// Refresh only data regions; forms keep their input.
export async function refreshAdmin() {
  await loadAdmin();
  if (admin.device) {
    const d = deviceOf(admin.device);
    if (d) { patch('#admin-detail', deviceDetail(d)); patch('#admin-logs', logsPanel()); }
  } else {
    patch('#admin-devices', adminDevicesHtml());
    patch('#admin-people', peopleSection(admin.data));
    patch('#admin-channels', channelsSection());
    patch('#admin-tables', otaSection(admin.data) + jobsSection(admin.data));
  }
}

const CONFIRM = {
  reboot: ['Printer herstarten?', 'Hij is ongeveer 20 seconden offline. Wachtende post blijft bewaard.'],
  open_portal: ['Wifi-portal openen?', 'De printer opent zijn hotspot (Slip-XXXX) om wifi in te stellen. Tot dan print hij geen post.'],
  clear_jobs: ['Wachtrij vrijmaken?', 'Lopende opdrachten worden gestopt. Persoonlijke post gaat terug in de wachtrij; claim- en testbonnen vervallen.'],
  unclaim: ['Printer ontkoppelen?', 'Wachtende post voor deze printer wordt weggegooid. Daarna print hij weer een claimbon.'],
  reset_credentials: ['Device-sleutel wissen?', 'De volgende aanmelding van de printer zet een nieuwe sleutel. Alleen nodig na een factory reset.'],
  forget: ['Printer vergeten?', 'Alle gegevens van deze printer worden gewist. Meldt hij zich opnieuw, dan verschijnt hij als nieuwe printer.'],
};
const DONE = {watch:'Live volgen aangepast.', identify:'De led knippert zo.', get_state:'Status opgevraagd.', ping:'Ping verstuurd.', test_print:'Testbon onderweg.', print_claim:'Claimbon onderweg.', clear_jobs:'Wachtrij vrijgemaakt.', unclaim:'Ontkoppeld.', assign:'Gekoppeld.', auto_print:'Opgeslagen.', power_save:'Instelling verstuurd.', reboot:'Herstart verstuurd.', open_portal:'Portal-opdracht verstuurd.', reset_credentials:'Sleutel gewist.', forget:'Printer vergeten.'};

async function deviceAction(id, action, extra = {}) {
  if (CONFIRM[action] && !(await confirmAction(...CONFIRM[action]))) return false;
  const result = await api(`/api/admin/devices/${id}/action`, {action, ...extra});
  toast(DONE[action] + (result?.count != null && action === 'clear_jobs' ? ` (${result.count})` : ''));
  return true;
}

function inspectFirmware(bytes) {
  const marker = [...'POSTFAX-FW|'].map(c => c.charCodeAt(0));
  let version = null, board = null;
  outer: for (let i = 0; i < bytes.length - 80; i++) {
    if (bytes[i] !== marker[0]) continue;
    for (let j = 1; j < marker.length; j++) if (bytes[i + j] !== marker[j]) continue outer;
    const [v, b] = String.fromCharCode(...bytes.subarray(i + marker.length, i + marker.length + 64)).split('|');
    if (/^[a-zA-Z0-9.+_-]{1,32}$/.test(v || '')) version = v;
    if (/^lolin_(c3|s3)_mini$/.test(b || '')) board = b;
    break;
  }
  const chip = bytes.length > 14 ? bytes[12] | bytes[13] << 8 : -1;
  return {version, board: board || BOARDS[chip] || null, chip, size: bytes.length, valid: bytes[0] === 0xe9};
}
const readBase64 = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
  reader.onerror = () => reject(new Error('Bestand lezen mislukt.'));
  reader.readAsDataURL(file);
});

export const adminActions = {
  'admin-device': async button => {
    const extra = button.dataset.enabled != null ? {enabled: button.dataset.enabled === 'true'} : button.dataset.minutes != null ? {minutes: Number(button.dataset.minutes)} : {};
    const done = await deviceAction(button.dataset.id, button.dataset.kind, extra);
    if (done && button.dataset.kind === 'forget') { history.replaceState({}, '', '/admin'); }
    if (done) await refreshAdmin();
  },
  'admin-boss': async box => {
    const {id, name} = box.dataset, on = box.checked;
    const sure = await confirmAction(on ? `${name} beheerder maken?` : `${name} geen beheerder meer?`, on ? 'Deze persoon kan dan bij alle printers, kan mensen uitnodigen en kan anderen beheerder maken.' : 'Deze persoon ziet Beheer niet meer. Sleutels voor pfx van deze persoon werken ook niet meer.', on ? 'Beheerder maken' : 'Uitzetten');
    if (!sure) { box.checked = !on; return; }
    await api(`/api/admin/users/${id}/admin`, {enabled: on});
    toast(on ? `${name} is nu beheerder.` : `${name} is geen beheerder meer.`);
    box.blur(); await refreshAdmin();
  },
  'admin-maker': async box => {
    await api(`/api/admin/users/${box.dataset.id}/maker`, {enabled: box.checked});
    toast(box.checked ? 'Deze persoon ziet nu de Redactie.' : 'Deze persoon kan niets meer plaatsen.');
    box.blur(); await refreshAdmin();
  },
  'admin-channel': async button => {
    const stop = button.dataset.kind === 'suspend';
    if (stop && !(await confirmAction(`${button.dataset.name} stilzetten?`, 'Niemand kan er nog iets in plaatsen of zich abonneren. Bonnen die wachten, worden weggegooid.', 'Stilzetten'))) return;
    await api(`/api/admin/channels/${button.dataset.id}/${button.dataset.kind}`, {});
    await refreshAdmin();
    toast(stop ? 'Stilgezet.' : 'Het abonnement mag weer. De meldingen zijn gewist.');
  },
  'admin-log-level': async button => { admin.level = button.dataset.level; patch('#admin-logs', logsPanel()); },
  'admin-copy-logs': async () => {
    const d = deviceOf(admin.device);
    const text = admin.logs.slice().reverse().map(l => `${new Date(Number(l.at)).toISOString()} [${l.source}/${l.level}] ${l.message}`).join('\n');
    await copyText(`${d?.name || ''} ${admin.device} fw ${d?.fw || '?'}\n${text}`);
  },
  'admin-older-logs': async () => {
    const before = admin.logs.at(-1)?.id;
    const older = await api(`/api/admin/devices/${admin.device}/logs?limit=200&before=${before}`);
    admin.logs.push(...older);
    if (older.length < 200) admin.older = false;
    patch('#admin-logs', logsPanel());
  },
  'admin-invite': async () => {
    admin.invite = await api('/api/admin/invites', {});
    await refreshAdmin();
    toast('Uitnodiging gemaakt.');
  },
  'admin-revoke-token': async button => {
    if (!(await confirmAction('Sleutel intrekken?', 'Scripts die hem gebruiken, krijgen daarna geen toegang meer.', 'Intrekken'))) return;
    await api(`/api/admin/tokens/${button.dataset.id}`, undefined, 'DELETE');
    admin.token = null;
    await refreshAdmin();
    toast('Sleutel ingetrokken.');
  },
  'admin-delete-release': async button => {
    if (!(await confirmAction('Release verwijderen?', 'Het bestand wordt gewist. Printers houden hun huidige firmware.'))) return;
    await api(`/api/admin/releases/${button.dataset.id}`, undefined, 'DELETE');
    await refreshAdmin();
    location.pathname === '/admin' && (document.querySelector('.admin .panel.mint').outerHTML = firmwareSection(admin.data));
    toast('Release verwijderd.');
  },
};

export const adminChanges = {
  'admin-firmware-file': async input => {
    const file = input.files[0];
    admin.firmware = null;
    if (file) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const found = inspectFirmware(bytes);
      admin.firmware = found.valid ? found : {error: 'Dit is geen ESP32-firmwarebestand. Kies firmware.bin (niet bootloader.bin of firmware.elf).'};
    }
    const form = input.form, f = admin.firmware;
    $('#firmware-found').textContent = !f ? '' : f.error || `Gevonden: ${f.version || 'versie onbekend (vul hieronder in)'} voor ${boardLabel(f.board)}, ${Math.round(f.size / 1024)} kB.`;
    if (f?.version) form.elements.version.value = f.version;
    if (f?.board) form.elements.board.value = f.board;
  },
};

export const adminForms = {
  'admin-token': async data => {
    admin.token = await api('/api/admin/tokens', {label: data.label});
    await refreshAdmin();
    toast('Sleutel gemaakt. Kopieer hem nu.');
  },
  'admin-assign': async (data, form) => { await deviceAction(form.dataset.id, 'assign', {user_id: data.user_id}); await refreshAdmin(); },
  'admin-ota': async (data, form) => {
    const d = deviceOf(form.dataset.id), r = admin.data.releases.find(x => x.id === data.release_id);
    if (!(await confirmAction('Firmware installeren?', `${d?.name} krijgt ${r?.version}. De printer downloadt de update, herstart en is ongeveer een minuut offline.`, 'Installeren'))) return;
    await api('/api/admin/ota', {device_id: form.dataset.id, release_id: data.release_id, force: form.elements.force.checked});
    toast('Update klaargezet. Volg de voortgang in het logboek.');
    await refreshAdmin();
  },
  'admin-config': async (data, form) => {
    let settings;
    try { settings = JSON.parse(data.settings); } catch { throw new Error('Dat is geen geldige JSON.'); }
    const moving = typeof settings.server_url === 'string';
    if (!(await confirmAction(moving ? 'Printer naar andere server verhuizen?' : 'Instellingen versturen?', moving
      ? `De printer meldt zich eerst bij ${settings.server_url} aan en wisselt alleen als dat lukt. Daarna verschijnt hij hier niet meer, tenzij die server dezelfde database gebruikt.`
      : 'Een verkeerde baudrate of warmte-instelling kan het printen verstoren.', moving ? 'Verhuizen' : undefined))) return;
    await api(`/api/admin/devices/${form.dataset.id}/config`, {...settings, confirm: true});
    toast('Instellingen verstuurd.');
  },
  'admin-release': async (data, form) => {
    const file = form.elements.binary.files[0];
    if (!file) throw new Error('Kies firmware.bin.');
    if (admin.firmware?.error) throw new Error(admin.firmware.error);
    if (file.size > 1966080) throw new Error('Dit bestand past niet in het OTA-slot (max 1,9 MB).');
    const binary = await readBase64(file);
    const release = await api('/api/admin/releases', {binary, version: data.version || undefined, board: data.board || undefined, notes: data.notes || undefined});
    admin.firmware = null;
    toast(`Firmware ${release.version} geüpload. Open een printer om te installeren.`);
    await loadAdmin();
    document.querySelector('.admin .panel.mint').outerHTML = firmwareSection(admin.data);
  },
};
