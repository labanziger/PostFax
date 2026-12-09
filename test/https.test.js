import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {openDatabase} from '../src/db.js';
import {RasterStorage,previewFromRaw} from '../src/raster.js';
import {createServerlessRuntime} from '../src/serverless.js';
import {DeviceHttpService} from '../src/device-http.js';
import {HttpsSlipSimulator} from '../src/https-simulator.js';
import {hash} from '../src/security.js';
import {maintain} from '../src/maintenance.js';

function client(base){let cookie='',csrf='';return {async request(url,body,expected=200){const response=await fetch(base+url,{method:body?'POST':'GET',headers:{'content-type':'application/json',...(cookie?{cookie}:{}),...(csrf?{'x-csrf-token':csrf}:{})},body:body?JSON.stringify(body):undefined});if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];const data=await response.json();if(data.csrf)csrf=data.csrf;assert.equal(response.status,expected,JSON.stringify(data));return data;}};}
async function setup(t){
  const dir=await mkdtemp(path.join(os.tmpdir(),'postfax-https-')),db=await openDatabase({memory:true});
  const storage=new RasterStorage(dir);await storage.init();
  const options={db,storage,production:false,serverless:true,transport:'https-poll',pilotMode:true,inviteRequired:true,enrollmentAllowlist:['slip-aabbccddeeff','slip-112233445566'],allowEnrollment:true,sessionSecret:'session-'.repeat(8),downloadSecret:'download-'.repeat(8),workerSecret:'worker-'.repeat(8),supabaseUrl:'https://example.supabase.co',supabaseSecretKey:'test-only'};
  const runtime=await createServerlessRuntime(options),server=http.createServer(runtime.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;runtime.config.publicUrl=base;
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await db.close();await rm(dir,{recursive:true,force:true});});
  return {...runtime,base,options};
}

test('HTTPS pilot: uitnodigingen, echte rasterdownloads, FIFO, deduplicatie en cold starts',async t=>{
  const r=await setup(t),{db,base}=r;
  const fixtures=JSON.parse(await readFile(new URL('./fixtures/device-https-v1.json',import.meta.url)));
  const alice=client(base),bob=client(base),outsider=client(base);
  await alice.request('/api/session');await bob.request('/api/session');await outsider.request('/api/session');
  const registration=name=>({username:name,display_name:name,password:'A strong test password!'});
  await outsider.request('/api/auth/register',registration('outsider'),403);
  for(const code of ['alice-invite','bob-invite'])await db.query('INSERT INTO pilot_invites(token_hash,expires,created_at) VALUES($1,$2,$3)',[hash(code),Date.now()+60000,Date.now()]);
  const a=(await alice.request('/api/auth/register',{...registration('alice'),invite_code:'alice-invite'},201)).user;
  await outsider.request('/api/auth/register',{...registration('outside'),invite_code:'alice-invite'},403);
  const b=(await bob.request('/api/auth/register',{...registration('bob'),invite_code:'bob-invite'},201)).user;
  const one=new HttpsSlipSimulator(base,{id:fixtures.session.device_id,secret:fixtures.session.secret}),two=new HttpsSlipSimulator(base,{id:'slip-112233445566',secret:'b'.repeat(32)});
  await one.session();await two.session();await one.settle();await two.settle();
  const link=async(sim,user)=>{await db.query('UPDATE devices SET owner_id=$2 WHERE id=$1',[sim.id,user.id]);};
  await link(one,a);await link(two,b);
  await alice.request(`/api/friends/${b.id}/request`,{});await bob.request(`/api/friends/${a.id}/accept`,{});
  const send=async text=>{const render=await alice.request('/api/renders',{blocks:[{type:'text',text,size:24}]},201);const message=await alice.request('/api/messages',{recipient_id:b.id,render_id:render.id},201);return {...message,render};};
  const before=two.printed.length,first=await send('Papier via HTTPS.');
  await two.settle();assert.equal(two.printed.length,before);assert.equal(two.led,'solid');
  const stale=two.event({type:'button',press:'short',queued:false,age_ms:0,ts:Date.now()-20000});
  await two.settle();assert.equal(two.printed.length,before);
  await two.press();assert.equal(two.printed.length,before+1);
  assert.equal((await db.one('SELECT state FROM messages WHERE id=$1',[first.id])).state,'printed');
  await assert.rejects(r.storage.get(first.render.id));
  const next=await send('Nog een brief.');
  const deviceService=new DeviceHttpService(r.service);
  const event=two.event({type:'button',press:'short',queued:false,age_ms:0});
  const body={v:1,boot_id:two.boot,request_id:'a'.repeat(32),state:two.state(),events:[event]};
  const [x,y]=await Promise.all([deviceService.exchange(two.token,body),deviceService.exchange(two.token,{...body,request_id:'b'.repeat(32)})]);
  assert.equal([...x.commands,...y.commands].filter(command=>command.type==='print').length,1);
  const job=await db.one('SELECT * FROM jobs WHERE message_id=$1',[next.id]);assert.equal(job.state,'dispatched');
  const cold=await createServerlessRuntime({...r.options});
  assert.equal((await db.one('SELECT state FROM jobs WHERE id=$1',[job.id])).state,'dispatched');
  two.pending=[];await two.session();assert.equal((await db.one('SELECT state FROM jobs WHERE id=$1',[job.id])).state,'dispatched');
  await db.query('UPDATE jobs SET deadline=$2 WHERE id=$1',[job.id,Date.now()-1]);
  await maintain(cold.service);assert.equal((await db.one('SELECT state FROM jobs WHERE id=$1',[job.id])).state,'uncertain');
  await two.settle();assert.equal(two.printed.length,before+1);
  await bob.request(`/api/messages/${next.id}/resolve`,{action:'retry',accept_risk:true});
  await two.press();assert.equal(two.printed.length,before+2);
  const oldBoot=two.boot,oldToken=two.token;two.reboot();await two.session();
  await assert.rejects(deviceService.authenticate(oldToken,oldBoot),error=>error.status===401);
  await db.query('UPDATE device_http_sessions SET expires=0 WHERE token_hash=$1',[hash(two.token)]);
  await assert.rejects(deviceService.authenticate(two.token,two.boot),error=>error.status===401);
  const health=await(await fetch(base+'/health')).json();assert.equal(health.ok,true);assert.equal(health.launch_ready,false);assert.equal(health.transport,'https-poll');
  const snapshot=await alice.request('/api/snapshot');assert.equal(snapshot.friends.length,1);
  assert.ok(stale.seq>0);
});

test('HTTPS auth, reboot, invalid identity and internal maintenance boundary',async t=>{
  const r=await setup(t),devices=new DeviceHttpService(r.service),sim=new HttpsSlipSimulator(r.base,{id:'slip-aabbccddeeff',secret:'a'.repeat(32)});
  await assert.rejects(devices.session({v:1,device_id:'slip-000000000000',secret:'a'.repeat(32),boot_id:'b'.repeat(32)}),error=>error.status===403);
  await sim.session();await sim.settle();
  await assert.rejects(devices.session({v:1,device_id:sim.id,secret:'c'.repeat(32),boot_id:sim.boot}),error=>error.status===403);
  await assert.rejects(devices.exchange(sim.token,{v:1,boot_id:sim.boot,request_id:'d'.repeat(32),state:{...sim.state(),device_id:'slip-112233445566'},events:[]}),error=>error.status===403);
  assert.equal((await fetch(r.base+'/api/internal/maintenance',{method:'POST'})).status,401);
  assert.equal((await fetch(r.base+'/api/device/v1/exchange',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,400);
  const maintenance=await fetch(r.base+'/api/internal/maintenance',{method:'POST',headers:{authorization:`Bearer ${r.config.workerSecret}`}});assert.equal(maintenance.status,200);
  await r.db.query("INSERT INTO maintenance_leases(name,owner,expires) VALUES('main','other',$1)",[Date.now()+60000]);
  assert.equal((await maintain(r.service)).skipped,true);
});

async function seedJob(r,id,batch=randomUUID()){
  const message=randomUUID();
  await r.db.tx(async tx=>{
    await tx.query("INSERT INTO batches(id,device_id,kind,created_at) VALUES($1,$2,'test',$3) ON CONFLICT DO NOTHING",[batch,id,Date.now()]);
    await tx.query("INSERT INTO messages(id,device_id,kind,state,height,created_at) VALUES($1,$2,'calibration','authorized',96,$3)",[message,id,Date.now()]);
    await r.service.makeJob(tx,{id:message,device_id:id},batch);
  });
  // An immutable valid raster is required for dispatch.
  const render=await r.service.storage.put({height:96,bytes:Buffer.alloc(96*48)});
  await r.db.query("INSERT INTO renders(id,device_id,height,digest,created_at,expires,purpose) VALUES($1,$2,96,$3,$4,0,'calibration')",[render.id,id,render.digest,Date.now()]);
  await r.db.query('UPDATE messages SET render_id=$2 WHERE id=$1',[message,render.id]);
  return r.db.one('SELECT * FROM jobs WHERE message_id=$1',[message]);
}
test('Stopped queued prints cannot escape after reboot; print is selected ahead of control backlog',async t=>{
  const r=await setup(t),sim=new HttpsSlipSimulator(r.base,{id:'slip-aabbccddeeff',secret:'a'.repeat(32)});
  await sim.session();await sim.settle();
  await r.db.tx(async tx=>{for(let i=0;i<8;i++)await r.service.addCommand(tx,sim.id,'ping');});
  const job=await seedJob(r,sim.id),selected=await r.service.dispatchCandidates(sim.id,sim.boot);
  assert.equal(selected[0].payload.type,'print');assert.ok(selected.length<=4);
  // Reproduce an older deployment's queued print behind >4 control commands.
  await r.db.query("UPDATE commands SET state='queued' WHERE job_id=$1",[job.id]);
  const old=sim.boot;sim.reboot();await sim.session();
  assert.equal((await r.db.one('SELECT state FROM jobs WHERE id=$1',[job.id])).state,'uncertain');
  assert.equal((await r.db.one('SELECT state FROM commands WHERE job_id=$1',[job.id])).state,'cancelled');
  const response=await sim.exchange();assert.ok(response.commands.every(command=>command.type!=='print'));
  const deviceService=new DeviceHttpService(r.service);
  await assert.rejects(deviceService.session({v:1,device_id:sim.id,secret:sim.secret,boot_id:old}),error=>error.status===403);
});
test('Same-boot out-of-order state does not reset a job; between-job snapshot is revoked on reboot',async t=>{
  const r=await setup(t),sim=new HttpsSlipSimulator(r.base,{id:'slip-aabbccddeeff',secret:'a'.repeat(32)});
  await sim.session();await sim.settle();const context={httpBootId:sim.boot};
  const job=await seedJob(r,sim.id);await r.service.dispatchCandidates(sim.id,sim.boot);
  await r.service.receive(sim.id,'state',{...sim.state(),uptime_ms:10000},false,context);
  await r.service.receive(sim.id,'state',{...sim.state(),uptime_ms:100,paper:'out'},false,context);
  assert.equal((await r.db.one('SELECT state FROM jobs WHERE id=$1',[job.id])).state,'dispatched');
  assert.equal((await r.db.one('SELECT state FROM devices WHERE id=$1',[sim.id])).state.paper,'ok');
  await r.db.query("UPDATE jobs SET state='printed' WHERE id=$1",[job.id]);
  const batch=randomUUID(),left=await seedJob(r,sim.id,batch),right=await seedJob(r,sim.id,batch);
  sim.reboot();await sim.session();
  for(const entry of [left,right]){
    assert.equal((await r.db.one('SELECT state FROM jobs WHERE id=$1',[entry.id])).state,'cancelled');
    assert.equal((await r.db.one('SELECT state FROM messages WHERE id=$1',[entry.message_id])).state,'pending');
  }
});
test('Lost LED-only responses reconcile without reprinting; credential reset cannot revive old tokens',async t=>{
  const r=await setup(t),sim=new HttpsSlipSimulator(r.base,{id:'slip-aabbccddeeff',secret:'a'.repeat(32)});
  await sim.session();await sim.settle();const before=sim.printed.length;
  await r.db.query("INSERT INTO messages(id,device_id,kind,state,height,created_at) VALUES($1,$2,'personal','pending',96,$3)",[randomUUID(),sim.id,Date.now()]);
  const dropped=await sim.exchange({dropResponse:true});assert.ok(dropped.commands.some(command=>command.type==='led'&&command.effect==='solid'));
  assert.notEqual(sim.led,'solid');await sim.settle();assert.equal(sim.led,'solid');assert.equal(sim.printed.length,before);
  const oldToken=sim.token;
  await r.db.query('UPDATE devices SET credential_hash=NULL,credential_reset_until=$2 WHERE id=$1',[sim.id,Date.now()+60000]);
  sim.secret='b'.repeat(32);await sim.session();
  await assert.rejects(new DeviceHttpService(r.service).authenticate(oldToken,sim.boot),error=>error.status===401);
});
