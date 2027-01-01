import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import jsQR from 'jsqr';
import {openDatabase} from '../src/db.js';
import {RasterStorage,unpackRaster} from '../src/raster.js';
import {WAVE_GLOW_MS} from '../src/service.js';
import {createServerlessRuntime} from '../src/serverless.js';
import {DeviceHttpService} from '../src/device-http.js';
import {HttpsSlipSimulator} from '../src/https-simulator.js';
import {hash} from '../src/security.js';
import {maintain} from '../src/maintenance.js';
import {inspectFirmware} from '../src/api.js';

function client(base){let cookie='',csrf='';return {async request(url,body,expected=200,method){const response=await fetch(base+url,{method:method||(body?'POST':'GET'),headers:{'content-type':'application/json',...(cookie?{cookie}:{}),...(csrf?{'x-csrf-token':csrf}:{})},body:body?JSON.stringify(body):undefined});if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];const data=await response.json();if(data.csrf)csrf=data.csrf;assert.equal(response.status,expected,JSON.stringify(data));return data;}};}
async function setup(t){
  const dir=await mkdtemp(path.join(os.tmpdir(),'postfax-https-')),db=await openDatabase({memory:true});
  const storage=new RasterStorage(dir);await storage.init();
  const options={db,storage,production:false,serverless:true,transport:'https-poll',pilotMode:true,inviteRequired:true,enrollmentAllowlist:[],allowEnrollment:true,everyoneAdmin:true,adminUsernames:[],sessionSecret:'session-'.repeat(8),downloadSecret:'download-'.repeat(8),workerSecret:'worker-'.repeat(8),supabaseUrl:'https://example.supabase.co',supabaseSecretKey:'test-only'};
  const runtime=await createServerlessRuntime(options),server=http.createServer(runtime.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;runtime.config.publicUrl=base;
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await db.close();await rm(dir,{recursive:true,force:true});});
  return {...runtime,base,options};
}
const registration=name=>({username:name,display_name:name,password:'test password'});
// A small client-rendered raster: 96 rows with a few black bars.
function bitmap(rows=96){const bytes=Buffer.alloc(rows*48);for(let y=0;y<rows;y+=8)bytes.fill(0xff,y*48,y*48+48);return {bitmap:bytes.toString('base64'),height:rows};}
const claimCodeFrom=sim=>{
  const slip=sim.printed.at(-1),pixels=unpackRaster(slip.bytes,384,slip.height),rgba=new Uint8ClampedArray(384*slip.height*4);
  for(let i=0;i<pixels.length;i++){rgba[i*4]=rgba[i*4+1]=rgba[i*4+2]=pixels[i];rgba[i*4+3]=255;}
  const qr=jsQR(rgba,384,slip.height);assert.ok(qr,'QR-code moet leesbaar zijn');
  return new URL(qr.data).searchParams.get('code');
};
async function friends(r){
  const {db,base}=r,alice=client(base),bob=client(base);
  await alice.request('/api/session');await bob.request('/api/session');
  await db.query('INSERT INTO pilot_invites(token_hash,expires,created_at) VALUES($1,$2,$3)',[hash('first-invite'),Date.now()+60000,Date.now()]);
  const a=(await alice.request('/api/auth/register',{...registration('alice'),invite_code:'first-invite'},201)).user;
  const invite=await alice.request('/api/admin/invites',{},201);
  const b=(await bob.request('/api/auth/register',{...registration('bob'),invite_code:invite.code.toLowerCase()},201)).user;
  await alice.request(`/api/friends/${b.id}/request`,{});await bob.request(`/api/friends/${a.id}/accept`,{});
  return {alice,bob,a,b};
}

test('Onboarding: any printer enrolls, claim slip has a readable 8-letter code, website adopt works',async t=>{
  const r=await setup(t),{db}=r,{alice,bob,a,b}=await friends(r);
  const one=new HttpsSlipSimulator(r.base,{id:'slip-0a0b0c0d0e0f',secret:'a'.repeat(32)}),two=new HttpsSlipSimulator(r.base,{id:'slip-112233445566',secret:'b'.repeat(32)});
  await one.session();await one.settle();await two.session();await two.settle();
  assert.equal(one.printed.length,1,'claimbon automatisch geprint');assert.equal(one.led,'breathe');assert.equal(one.ledColor,'#FFFFFF');
  const code=claimCodeFrom(one);assert.match(code,/^[A-Z2-9]{8}$/);
  await alice.request('/api/devices/claim',{code:`${code.slice(0,4).toLowerCase()}-${code.slice(4)}`});
  await one.settle();assert.equal(one.led,'off');
  // Second printer: no code needed, it is listed as online without an owner.
  const unclaimed=await bob.request('/api/devices/unclaimed');assert.deepEqual(unclaimed.map(d=>d.id),[two.id]);
  await bob.request(`/api/devices/${two.id}/adopt`,{});
  await alice.request(`/api/devices/${two.id}/adopt`,{},409);
  const snapshot=await alice.request('/api/snapshot');
  assert.equal(snapshot.devices[0].id,one.id);assert.equal(snapshot.unclaimed.length,0);assert.ok(snapshot.devices[0].logs.length>0);
  assert.equal(snapshot.friends[0].has_printer,true);
  // Client-rendered bitmap â†’ queue â†’ LED â†’ button prints â†’ content deleted.
  const before=two.printed.length;
  const sent=await alice.request('/api/messages',{recipient_id:b.id,...bitmap()},201);
  await two.settle();assert.equal(two.printed.length,before);assert.equal(two.led,'solid');
  await two.press();assert.equal(two.printed.length,before+1);
  assert.equal((await db.one('SELECT state FROM messages WHERE id=$1',[sent.id])).state,'printed');
  assert.deepEqual(two.printed.at(-1).bytes,Buffer.from(bitmap().bitmap,'base64'));
  await two.settle();assert.equal(two.led,'off');
  const dispatch=await alice.request('/api/dispatch');assert.equal(dispatch[0].state,'printed');
  assert.equal(a.username,'alice');
});

test('A failed or interrupted claim slip never blocks: button and reboot reprint it, without loops',async t=>{
  const r=await setup(t),{db}=r,sim=new HttpsSlipSimulator(r.base,{id:'slip-aabbccddeeff',secret:'a'.repeat(32)});
  sim.faults=['fail'];await sim.session();await sim.settle();
  assert.equal(sim.printed.length,0);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM jobs WHERE device_id=$1 AND state IN ('authorized','dispatched','accepted','printing','uncertain')",[sim.id])).n,0);
  // A press within the cooldown does nothing; after it, a new slip prints.
  await sim.press();assert.equal(sim.printed.length,0);
  await db.query('UPDATE devices SET claim_issued_at=$2 WHERE id=$1',[sim.id,Date.now()-60000]);
  await sim.press();assert.equal(sim.printed.length,1);
  // A slip that never reports back times out without blocking the next one.
  sim.faults=['lose'];await db.query('UPDATE devices SET claim_issued_at=$2 WHERE id=$1',[sim.id,Date.now()-60000]);
  await sim.press();assert.equal(sim.printed.length,2);
  await db.query("UPDATE jobs SET deadline=1 WHERE device_id=$1 AND state IN ('dispatched','accepted','printing')",[sim.id]);
  await maintain(r.service);
  await db.query('UPDATE devices SET claim_issued_at=$2 WHERE id=$1',[sim.id,Date.now()-60000]);
  await sim.press();assert.equal(sim.printed.length,3);
  // Power cycle prints a new slip automatically, at most twice per 30 minutes.
  await db.query("DELETE FROM audit WHERE action='claim_issued'");
  sim.reboot();await sim.session();await sim.settle();assert.equal(sim.printed.length,4);
  sim.reboot();await sim.session();await sim.settle();assert.equal(sim.printed.length,5);
  sim.reboot();await sim.session();await sim.settle();assert.equal(sim.printed.length,5,'geen eindeloze lus');
  const logs=await db.rows('SELECT message FROM device_logs WHERE device_id=$1',[sim.id]);
  assert.ok(logs.some(l=>/mislukt/.test(l.message)));assert.ok(logs.some(l=>/niet automatisch herhaald/.test(l.message)));
  // Old 32-hex codes stay valid.
  const {alice}=await friends(r);
  await db.query('INSERT INTO claims(token_hash,device_id,expires) VALUES($1,$2,$3)',[hash('f'.repeat(32)),sim.id,Date.now()+60000]);
  await alice.request('/api/devices/claim',{code:'F'.repeat(32)});
});

test('Failed personal mail returns to the queue; retries reuse the job id so a lost receipt never double-prints',async t=>{
  const r=await setup(t),{db}=r,{alice,bob,b}=await friends(r),sim=new HttpsSlipSimulator(r.base,{id:'slip-aabbccddeeff',secret:'a'.repeat(32)});
  await sim.session();await sim.settle();await bob.request(`/api/devices/${sim.id}/adopt`,{});await sim.settle();
  const base=sim.printed.length;
  const sent=await alice.request('/api/messages',{recipient_id:b.id,...bitmap()},201);
  sim.faults=['fail'];await sim.press();
  let message=await db.one('SELECT * FROM messages WHERE id=$1',[sent.id]);
  assert.equal(message.state,'pending');assert.equal(message.error,'printer_busy');assert.equal(sim.led,'solid');
  const job=await db.one('SELECT * FROM jobs WHERE message_id=$1',[sent.id]);
  await sim.press();assert.equal(sim.printed.length,base+1);
  assert.equal((await db.one('SELECT state FROM messages WHERE id=$1',[sent.id])).state,'printed');
  assert.equal((await db.one('SELECT count(*)::int AS n FROM jobs WHERE message_id=$1',[sent.id])).n,1);
  assert.equal((await db.one('SELECT id FROM jobs WHERE message_id=$1',[sent.id])).id,job.id);
  // Printed but the receipt is lost: timeout â†’ back in queue â†’ next press is answered from firmware memory.
  const second=await alice.request('/api/messages',{recipient_id:b.id,...bitmap(48)},201);
  sim.faults=['lose'];await sim.press();assert.equal(sim.printed.length,base+2);
  await db.query("UPDATE jobs SET deadline=1 WHERE message_id=$1",[second.id]);await maintain(r.service);
  assert.equal((await db.one('SELECT state FROM messages WHERE id=$1',[second.id])).state,'pending');
  await sim.press();assert.equal(sim.printed.length,base+2,'niet opnieuw geprint');
  assert.equal((await db.one('SELECT state FROM messages WHERE id=$1',[second.id])).state,'printed');
  // Sender can withdraw mail that has not printed; recipient can print from the website.
  const third=await alice.request('/api/messages',{recipient_id:b.id,...bitmap(24)},201);
  await alice.request(`/api/messages/${third.id}/withdraw`,{});
  assert.equal((await db.one('SELECT state FROM messages WHERE id=$1',[third.id])).state,'discarded');
  const fourth=await alice.request('/api/messages',{recipient_id:b.id,...bitmap(24)},201);
  await bob.request(`/api/messages/${fourth.id}/resolve`,{action:'print'});await sim.settle();
  assert.equal((await db.one('SELECT state FROM messages WHERE id=$1',[fourth.id])).state,'printed');
  message=null;
});

test('Auto-print prints on arrival and when the printer comes back online',async t=>{
  const r=await setup(t),{db}=r,{alice,bob,b}=await friends(r),sim=new HttpsSlipSimulator(r.base,{id:'slip-aabbccddeeff',secret:'a'.repeat(32)});
  await sim.session();await sim.settle();await bob.request(`/api/devices/${sim.id}/adopt`,{});
  await bob.request(`/api/devices/${sim.id}/action`,{action:'auto_print',enabled:true});await sim.settle();
  const base=sim.printed.length;
  const sent=await alice.request('/api/messages',{recipient_id:b.id,...bitmap()},201);assert.equal(sent.auto_print,true);
  await sim.settle();assert.equal(sim.printed.length,base+1);
  await db.query("UPDATE devices SET online=FALSE,state_at=0 WHERE id=$1",[sim.id]);
  const offline=await alice.request('/api/messages',{recipient_id:b.id,...bitmap()},201);assert.equal(offline.state,'pending');
  await sim.settle();assert.equal(sim.printed.length,base+2);
  // Three automatic attempts at most; then it waits for a press.
  sim.faults=['fail','fail','fail'];
  const failing=await alice.request('/api/messages',{recipient_id:b.id,...bitmap()},201);
  for(let i=0;i<3;i++){await sim.settle();await db.query('UPDATE messages SET last_attempt_at=0 WHERE id=$1',[failing.id]);}
  await sim.settle();assert.equal((await db.one('SELECT attempts,state FROM messages WHERE id=$1',[failing.id])).state,'pending');
  assert.equal(sim.printed.length,base+2);
  await sim.press();assert.equal(sim.printed.length,base+3);
});

test('Mail to yourself queues and prints (no friendship needed), mail to a stranger is refused',async t=>{
  const r=await setup(t),{db}=r,{alice,bob,a,b}=await friends(r),sim=new HttpsSlipSimulator(r.base,{id:'slip-aabbccddeeff',secret:'a'.repeat(32)});
  await alice.request('/api/messages',{recipient_id:a.id,...bitmap()},409);
  await sim.session();await sim.settle();await bob.request(`/api/devices/${sim.id}/adopt`,{});await sim.settle();
  const base=sim.printed.length;
  const mine=await bob.request('/api/messages',{recipient_id:b.id,...bitmap()},201);
  await sim.settle();assert.equal(sim.led,'solid');
  await sim.press();assert.equal(sim.printed.length,base+1);
  assert.equal((await db.one('SELECT state FROM messages WHERE id=$1',[mine.id])).state,'printed');
  // After unfriending, Alice can no longer reach Bob's printer.
  await db.query('DELETE FROM relationships');
  await alice.request('/api/messages',{recipient_id:b.id,...bitmap()},403);
});

test('Admin portal: all devices, logs from device and server, invites, actions, firmware releases and OTA',async t=>{
  const r=await setup(t),{db}=r,{alice,bob,b}=await friends(r),sim=new HttpsSlipSimulator(r.base,{id:'slip-aabbccddeeff',secret:'a'.repeat(32)});
  await sim.session();sim.logs.push('[boot] Slip 0.3.0',{m:'[printer] CTS busy',l:'w',t:Date.now()});await sim.settle();
  const overview=await bob.request('/api/admin');
  assert.equal(overview.devices.length,1);assert.equal(overview.devices[0].owner,null);assert.equal(overview.users.length,2);
  const logs=await bob.request(`/api/admin/devices/${sim.id}/logs`);
  assert.ok(logs.some(l=>l.source==='device'&&l.message==='[printer] CTS busy'&&l.level==='warn'));
  assert.ok(logs.some(l=>l.source==='server'&&/Online: firmware/.test(l.message)));
  await bob.request(`/api/admin/devices/${sim.id}/action`,{action:'assign',user_id:b.id});
  await sim.settle();
  await bob.request(`/api/admin/devices/${sim.id}/action`,{action:'identify'});
  await sim.settle();
  assert.ok((await db.one("SELECT state FROM commands WHERE device_id=$1 AND type='identify'",[sim.id])).state==='acked');
  // Stuck jobs can always be cleared.
  await alice.request('/api/messages',{recipient_id:b.id,...bitmap()},201);
  sim.faults=['lose'];await sim.press();
  const cleared=await bob.request(`/api/admin/devices/${sim.id}/action`,{action:'clear_jobs'});assert.equal(cleared.count,1);
  // Firmware: version and board are read from the binary; OTA is dispatched to the printer.
  const binary=Buffer.alloc(4096);binary[0]=0xe9;binary.writeUInt16LE(5,12);binary.write('POSTFAX-FW|0.3.0|lolin_c3_mini|',1000,'latin1');
  assert.deepEqual(inspectFirmware(binary),{version:'0.3.0',board:'lolin_c3_mini',chip:5});
  const release=await bob.request('/api/admin/releases',{binary:binary.toString('base64')},201);
  assert.equal(release.version,'0.3.0');assert.equal(release.board,'lolin_c3_mini');
  await bob.request('/api/admin/ota',{device_id:sim.id,release_id:release.id});
  const response=await sim.exchange();const ota=response.commands.find(c=>c.type==='ota');
  assert.ok(ota);assert.equal(ota.version,'0.3.0');
  const firmware=await fetch(ota.url);assert.equal(firmware.status,200);assert.equal(Number(firmware.headers.get('content-length')),4096);
  sim.event({type:'ota',status:'success',version:'0.3.0',board:'lolin_c3_mini'});await sim.settle();
  assert.equal((await db.one('SELECT state FROM ota_deployments WHERE device_id=$1',[sim.id])).state,'success');
  await bob.request(`/api/admin/releases/${release.id}`,undefined,200,'DELETE');
  // Unknown fields from newer firmware are tolerated, never answered with 400.
  const tolerant=await fetch(r.base+'/api/device/v1/exchange',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${sim.token}`},body:JSON.stringify({v:1,boot_id:sim.boot,request_id:'c'.repeat(32),state:{...sim.state(),future:1},events:[],future_field:{x:1}})});
  assert.equal(tolerant.status,200);
});

test('Range downloads, factory-reset keys, reboot recovery, maintenance boundary',async t=>{
  const r=await setup(t),{db}=r,{alice,bob,b}=await friends(r),sim=new HttpsSlipSimulator(r.base,{id:'slip-aabbccddeeff',secret:'a'.repeat(32)});
  await sim.session();await sim.settle();await bob.request(`/api/devices/${sim.id}/adopt`,{});await sim.settle();
  await alice.request('/api/messages',{recipient_id:b.id,...bitmap(96)},201);
  sim.event({type:'button',press:'short',queued:false,age_ms:0});
  const response=await sim.exchange({dropResponse:true});const print=response.commands.find(c=>c.type==='print');assert.ok(print);
  const part=await fetch(print.bitmap.url,{headers:{range:'bytes=0-1151'}});
  assert.equal(part.status,206);assert.equal(part.headers.get('content-range'),`bytes 0-1151/${96*48}`);assert.equal((await part.arrayBuffer()).byteLength,1152);
  const tail=await fetch(print.bitmap.url,{headers:{range:`bytes=4000-`}});assert.equal((await tail.arrayBuffer()).byteLength,96*48-4000);
  // Reboot during a print: the mail goes back into the queue and the printer is free.
  sim.reboot();await sim.session();await sim.settle();
  assert.equal((await db.one("SELECT state FROM messages WHERE kind='personal'")).state,'pending');
  await sim.press();assert.equal((await db.one("SELECT state FROM messages WHERE kind='personal'")).state,'printed');
  // A factory-reset printer (new secret) is accepted again and keeps its owner.
  sim.secret='c'.repeat(32);sim.reboot();await sim.session();await sim.settle();
  assert.ok((await db.one('SELECT owner_id FROM devices WHERE id=$1',[sim.id])).owner_id);
  const devices=new DeviceHttpService(r.service);
  await assert.rejects(devices.exchange(sim.token,{v:1,boot_id:sim.boot,request_id:'d'.repeat(32),state:{...sim.state(),device_id:'slip-112233445566'},events:[]}),error=>error.status===403);
  assert.equal((await fetch(r.base+'/api/internal/maintenance',{method:'POST'})).status,401);
  assert.equal((await fetch(r.base+'/api/device/v1/exchange',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,400);
  const maintenance=await fetch(r.base+'/api/internal/maintenance',{method:'POST',headers:{authorization:`Bearer ${r.config.workerSecret}`}});assert.equal(maintenance.status,200);
  await r.db.query("INSERT INTO maintenance_leases(name,owner,expires) VALUES('main','other',$1)",[Date.now()+60000]);
  assert.equal((await maintain(r.service)).skipped,true);
  const health=await(await fetch(r.base+'/health')).json();assert.equal(health.ok,true);assert.equal(health.migration,'011-admins.sql');
  // A cold start on the same database does not disturb anything.
  const cold=await createServerlessRuntime({...r.options});assert.ok(cold.app);
});

test('Wire fixtures from the v1 contract are still accepted',async t=>{
  const r=await setup(t),fixtures=JSON.parse(await readFile(new URL('./fixtures/device-https-v1.json',import.meta.url)));
  const sim=new HttpsSlipSimulator(r.base,{id:fixtures.session.device_id,secret:fixtures.session.secret});
  await sim.session();await sim.settle();
  assert.ok(sim.printed.length>=1);
  const batch=randomUUID();assert.ok(batch);
});

test('Upkeep rides on polls: one printer\'s poll marks a silent printer offline, clean() is throttled',async t=>{
  const r=await setup(t),{db}=r;
  const quiet=new HttpsSlipSimulator(r.base,{id:'slip-0000000000a1',secret:'a1'.repeat(16)}),busy=new HttpsSlipSimulator(r.base,{id:'slip-0000000000a2',secret:'a2'.repeat(16)});
  await quiet.session();await quiet.settle();await busy.session();await busy.settle();
  await db.query('UPDATE devices SET state_at=$2 WHERE id=$1',[quiet.id,Date.now()-200000]);
  assert.equal((await db.one('SELECT online FROM devices WHERE id=$1',[quiet.id])).online,true);
  r.service.upkeepAt=0;await busy.exchange();
  assert.equal((await db.one('SELECT online FROM devices WHERE id=$1',[quiet.id])).online,false);
  assert.equal((await db.one('SELECT online FROM devices WHERE id=$1',[busy.id])).online,true);
  const cleaned=Number((await db.one("SELECT ran_at FROM maintenance_state WHERE name='clean'")).ran_at);
  // Within ten minutes the next sweep skips clean(); the sweep itself still runs.
  r.service.upkeepAt=0;await busy.exchange();
  assert.equal(Number((await db.one("SELECT ran_at FROM maintenance_state WHERE name='clean'")).ran_at),cleaned);
  assert.ok(Number((await db.one("SELECT ran_at FROM maintenance_state WHERE name='main'")).ran_at)>=cleaned);
  // Throttled per instance: a poll right after does not sweep again.
  await db.query('UPDATE devices SET state_at=$2 WHERE id=$1',[busy.id,Date.now()-200000]);
  await quiet.exchange();
  assert.equal((await db.one('SELECT online FROM devices WHERE id=$1',[busy.id])).online,true);
});

test('Moving a printer to another server needs firmware that can, and a confirmation',async t=>{
  const r=await setup(t),{alice}=await friends(r);
  const old=new HttpsSlipSimulator(r.base,{id:'slip-0000000000c1',secret:'c1'.repeat(16)}),next=new HttpsSlipSimulator(r.base,{id:'slip-0000000000c2',secret:'c2'.repeat(16),declared:true,caps:['led_state','server_url','print_tuning']});
  for(const sim of [old,next]){await sim.session();await sim.settle();}
  const move={server_url:'https://postfax.example.org',confirm:true};
  await alice.request(`/api/admin/devices/${old.id}/config`,move,409);
  await alice.request(`/api/admin/devices/${old.id}/config`,{print_prefetch:true,confirm:true},409);
  await alice.request(`/api/admin/devices/${old.id}/config`,{led_max:90,confirm:true});
  await alice.request(`/api/admin/devices/${next.id}/config`,{server_url:'https://postfax.example.org'},400);
  await alice.request(`/api/admin/devices/${next.id}/config`,{server_url:'http://postfax.example.org',confirm:true},400);
  await alice.request(`/api/admin/devices/${next.id}/config`,{server_url:'https://evil@postfax.example.org',confirm:true},400);
  await alice.request(`/api/admin/devices/${next.id}/config`,move);
  await alice.request(`/api/admin/devices/${next.id}/config`,{print_prefetch:true,print_low_priority:false,confirm:true});
  const sent=await r.db.rows("SELECT payload FROM commands WHERE device_id=$1 AND type='config' ORDER BY created_at",[next.id]);
  assert.equal(sent[0].payload.server_url,'https://postfax.example.org');assert.equal(sent[0].payload.confirm,undefined);
  assert.equal(sent[1].payload.print_prefetch,true);
});

test('An event type from newer firmware is acknowledged and logged once, not refused',async t=>{
  const r=await setup(t),sim=new HttpsSlipSimulator(r.base,{id:'slip-0000000000f1',secret:'f1'.repeat(16)});
  await sim.session();await sim.settle();
  const event=sim.event({type:'future_thing',detail:1});
  await sim.settle();
  assert.equal(sim.pending.length,0,'acknowledged');
  sim.pending.push({...event});// a retransmission after a lost reply
  await sim.settle();
  const logs=await r.db.rows("SELECT message FROM device_logs WHERE device_id=$1 AND message LIKE '%future_thing%'",['slip-0000000000f1']);
  assert.equal(logs.length,1);
});

for(const declared of [false,true])test(`Waves give way to mail, come back after the print, and survive LED reconciliation (${declared?'declared LED':'LED commands'})`,async t=>{
  const r=await setup(t),{db}=r,{alice,bob,b}=await friends(r);
  const pb=new HttpsSlipSimulator(r.base,{id:'slip-112233445566',secret:'b'.repeat(32),declared});
  await pb.session();await pb.settle();await bob.request(`/api/devices/${pb.id}/adopt`,{});await pb.settle();
  // Send a slip, then wave right away (the button next to Stuur): the printer shows the
  // mail first and the app says so, instead of claiming a glow that never comes.
  await alice.request('/api/messages',{recipient_id:b.id,...bitmap()},201);
  assert.deepEqual(await alice.request(`/api/friends/${b.id}/wave`,{}),{delivered:true,later:true,printer:true});
  await pb.settle();
  assert.equal(pb.led,'solid');assert.notEqual(pb.glow?.color,'#FF2E88');
  // The press prints the mail (it does not wave back); with the queue empty the glow
  // returns for the rest of its three minutes.
  const printed=pb.printed.length;await pb.press('short');await pb.settle();
  assert.equal(pb.printed.length,printed+1);assert.equal(pb.led,'off');
  assert.equal(pb.glow?.color,'#FF2E88');assert.ok(pb.glow.duration_ms>5000 && pb.glow.duration_ms<=WAVE_GLOW_MS);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM waves WHERE from_user=$1",[b.id])).n,0,'printing did not wave back');
  // New mail while it glows: green wins again.
  await alice.request('/api/messages',{recipient_id:b.id,...bitmap()},201);await pb.settle();
  assert.equal(pb.led,'solid');assert.notEqual(pb.glow?.color,'#FF2E88');
  if(declared){
    // A short pulse starts when the printer hears of it, not when it was made: a printer
    // polling every 15 s still shows the new-mail pulse.
    await alice.request('/api/messages',{recipient_id:b.id,...bitmap()},201);
    // As if all of it happened 10 s ago and the printer only polls now.
    await db.query("UPDATE commands SET created_at=created_at-10000,sent_at=sent_at-10000 WHERE type='led' AND device_id=$1",[pb.id]);
    await db.query('UPDATE devices SET desired_led_at=desired_led_at-10000 WHERE id=$1',[pb.id]);
    const glowsBefore=pb.glows.length;await pb.exchange();
    assert.ok(pb.glows.length>glowsBefore,'pulse shown');assert.equal(pb.glows.at(-1).effect,'pulse');
    // Declared: no LED command ever goes out, and a printer that drifted is corrected by
    // the next reply without any reconciliation bookkeeping.
    assert.equal(pb.ledCommands,0);
    pb.led='off';await pb.exchange();assert.equal(pb.led,'solid');
    return;
  }
  // A stale LED report while a command is in flight is not "fixed" by resending the base
  // (that would end a glow on the real printer); with nothing in flight it still is.
  await db.query("UPDATE commands SET sent_at=$1 WHERE type='led'",[Date.now()]);
  pb.led='off';await pb.settle();assert.equal(pb.led,'off','in flight: left alone');
  await db.query("UPDATE commands SET sent_at=sent_at-60000 WHERE type='led'");
  await pb.settle();await pb.settle();assert.equal(pb.led,'solid','reconciled once nothing is in flight');
});
for(const declared of [false,true])test(`Waves: app wave lights a friend's printer, a short press waves back, a long press waves from the printer (${declared?'declared LED':'LED commands'})`,async t=>{
  const r=await setup(t),{db}=r,{alice,bob,a,b}=await friends(r);
  const pa=new HttpsSlipSimulator(r.base,{id:'slip-0a0b0c0d0e0f',secret:'a'.repeat(32),declared}),pb=new HttpsSlipSimulator(r.base,{id:'slip-112233445566',secret:'b'.repeat(32),declared});
  await pa.session();await pa.settle();await alice.request(`/api/devices/${pa.id}/adopt`,{});await pa.settle();
  await pb.session();await pb.settle();await bob.request(`/api/devices/${pb.id}/adopt`,{});await pb.settle();
  pa.glows.length=0;pb.glows.length=0;
  // Alice waves from the app: Bob's printer glows pink for minutes; Bob sees it in the app.
  assert.deepEqual(await alice.request(`/api/friends/${b.id}/wave`,{}),{delivered:true,later:false,printer:true});
  await alice.request(`/api/friends/${b.id}/wave`,{},429);
  await pb.settle();
  assert.equal(pb.glows.length,1);assert.equal(pb.glows[0].color,'#FF2E88');assert.ok(pb.glows[0].duration_ms>=60000);
  const inbox=(await bob.request('/api/snapshot')).waves;
  assert.equal(inbox.length,1);assert.equal(inbox[0].direction,'in');assert.equal(inbox[0].username,'alice');assert.equal(inbox[0].seen_at,null);
  // A short press with no mail waiting answers the wave: Alice's printer glows, Bob's glow ends with a pulse.
  await pb.press('short');await pa.settle();
  assert.equal(pa.glows.at(-1).color,'#FF2E88');assert.ok(pa.glows.at(-1).duration_ms>=60000);
  assert.equal(pb.glows.at(-1).effect,'pulse');
  const after=(await bob.request('/api/waves'));assert.equal(after[0].direction,'out');assert.equal(after[0].via,'button_reply');assert.ok(after[1].seen_at,'answering marks the wave as seen');
  // A second short press does nothing: that wave is answered, and there is no mail.
  const before=pa.glows.length;await pb.press('short');await pa.settle();assert.equal(pa.glows.length,before);
  // Mail beats waves: with mail waiting, a short press prints instead of waving back.
  await db.query('UPDATE waves SET created_at=created_at-10000');
  await alice.request(`/api/friends/${b.id}/wave`,{});await pb.settle();
  await alice.request('/api/messages',{recipient_id:b.id,...bitmap()},201);await pb.settle();
  const printed=pb.printed.length;await pb.press('short');assert.equal(pb.printed.length,printed+1);
  // A long press on Alice's printer waves to the friend she was last in touch with.
  await db.query('UPDATE waves SET created_at=created_at-10000');
  const glowsBefore=pb.glows.length;await pa.press('long');await pb.settle();
  assert.equal(pb.glows.length,glowsBefore+1);assert.equal(pb.glows.at(-1).color,'#FF2E88');
  assert.equal(pa.glows.at(-1).effect,'pulse','sender gets a confirmation pulse');
  assert.equal((await db.one("SELECT via FROM waves ORDER BY created_at DESC LIMIT 1")).via,'button');
  // Seen, strangers, and an offline friend.
  await bob.request('/api/waves/seen',{});assert.ok((await bob.request('/api/waves')).filter(w=>w.direction==='in').every(w=>w.seen_at));
  await db.query('DELETE FROM relationships');
  await alice.request(`/api/friends/${b.id}/wave`,{},403);
  if(declared)assert.equal(pa.ledCommands+pb.ledCommands,0,'declared printers never get LED commands');
});

test('Power saving that is still on is switched off once; other heat settings stay',async t=>{
  const r=await setup(t),sim=new HttpsSlipSimulator(r.base,{id:'slip-0000000000d1',secret:'d1'.repeat(16)}),base=sim.state.bind(sim);
  const configs=()=>r.db.rows("SELECT payload FROM commands WHERE device_id=$1 AND type='config'",[sim.id]);
  let heat={enabled:true,dots:11,time:120,interval:40},printer='idle';
  sim.state=()=>({...base(),printer,settings:{...base().settings,heat}});
  await sim.session();await sim.settle();assert.equal((await configs()).length,0);
  heat={enabled:true,dots:3,time:100,interval:120};printer='busy';await sim.exchange();assert.equal((await configs()).length,0);
  printer='idle';await sim.exchange();await sim.exchange();
  const sent=await configs();assert.equal(sent.length,1);assert.deepEqual(sent[0].payload.heat,{enabled:false,dots:11,time:120,interval:40});
});
