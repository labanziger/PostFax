// Command-line access for debugging printers: keys, the log cursor, watch mode,
// over-the-air updates against the simulated printer, and scripts/pfx.js itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {spawn} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {startPostFax} from '../src/server.js';
import {HttpsSlipSimulator} from '../src/https-simulator.js';
import {secret} from '../src/security.js';

const PORT=3123,BASE=`http://127.0.0.1:${PORT}`;
const cli=fileURLToPath(new URL('../scripts/pfx.js',import.meta.url));
async function until(fn,label,timeout=20000){const start=Date.now();while(Date.now()-start<timeout){const result=await fn();if(result)return result;await delay(100);}throw new Error(`Timeout: ${label}`);}
function browser(){
  let cookie='',csrf='';
  return async(url,body,method=body?'POST':'GET',expected=200,headers={})=>{
    const res=await fetch(BASE+url,{method,headers:{'content-type':'application/json',...(cookie?{cookie}:{}),...(csrf?{'x-csrf-token':csrf}:{}),...headers},body:body?JSON.stringify(body):undefined});
    const set=res.headers.get('set-cookie');if(set)cookie=set.split(';')[0];
    const data=await res.json();if(data.csrf)csrf=data.csrf;
    assert.equal(res.status,expected,`${method} ${url}: ${JSON.stringify(data)}`);return data;
  };
}
async function bearer(token,url,body,method=body?'POST':'GET',expected=200){
  const res=await fetch(BASE+url,{method,headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  const data=await res.json();assert.equal(res.status,expected,`${method} ${url}: ${JSON.stringify(data)}`);return data;
}
function pfx(token,args){
  return new Promise(resolve=>{
    const child=spawn(process.execPath,[cli,...args],{env:{...process.env,POSTFAX_URL:BASE,POSTFAX_TOKEN:token}});
    let stdout='',stderr='';child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);
    child.on('close',code=>resolve({code,stdout,stderr}));
  });
}
// A minimal app image: ESP magic byte, C3 chip id and the version marker the server reads.
function image(version,fill=0x11){const b=Buffer.alloc(120000,fill);b[0]=0xe9;b.writeUInt16LE(5,12);b.write(`POSTFAX-FW|${version}|lolin_c3_mini|`,4000,'latin1');return b;}

test('Command-line access: keys, logs, watch and over-the-air updates',{timeout:180000},async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'postfax-agent-'));
  const runtime=await startPostFax({dataDir:dir,port:PORT,publicUrl:BASE,everyoneAdmin:false,adminUsernames:['ops'],devPrinters:1,devPollMs:300});
  t.after(async()=>{await runtime.close();await rm(dir,{recursive:true,force:true});});
  const ops=browser(),guest=browser();let token,tokenId,raw=null;
  const sim=[...runtime.simulators.values()][0];
  // An unclaimed printer prints a claim slip after every start; updates wait for it.
  const idle=()=>until(async()=>!(await runtime.db.one("SELECT id FROM jobs WHERE device_id=$1 AND state IN ('authorized','dispatched','accepted','printing')",[sim.id])),'printer idle');
  await until(async()=>(await runtime.db.one('SELECT state_at FROM devices WHERE id=$1',[sim.id]))?.state_at>0,'dev printer online');
  await until(async()=>!(await runtime.db.one("SELECT id FROM jobs WHERE state IN ('authorized','dispatched','accepted','printing')")),'claim slip printed');

  await t.test('Only an admin makes a key, in the browser; it is shown once',async()=>{
    await ops('/api/session');await guest('/api/session');
    await ops('/api/auth/register',{username:'ops',display_name:'Ops',password:'Een lang testwachtwoord'},'POST',201);
    await guest('/api/auth/register',{username:'guest',display_name:'Gast',password:'Een ander testwachtwoord'},'POST',201);
    await guest('/api/admin/tokens',{label:'nope'},'POST',403);
    const made=await ops('/api/admin/tokens',{label:'claude'},'POST',201);
    assert.match(made.token,/^pfx_[a-f0-9]{48}$/);token=made.token;tokenId=made.id;
    const listed=await ops('/api/admin/tokens');
    assert.equal(listed.length,1);assert.equal(JSON.stringify(listed).includes(token),false);
    const stored=await runtime.db.one('SELECT token_hash FROM api_tokens WHERE id=$1',[tokenId]);
    assert.notEqual(stored.token_hash,token);
  });

  await t.test('A key opens /api/admin without CSRF, and nothing else',async()=>{
    const data=await bearer(token,'/api/admin');assert.ok(data.devices.some(d=>d.id===sim.id));
    const ping=await bearer(token,`/api/admin/devices/${sim.id}/action`,{action:'ping'});
    assert.match(ping.command_id,/^[0-9a-f-]{36}$/);
    await bearer(token,'/api/friends',undefined,'GET',403);
    await bearer(token,'/api/me',{display_name:'x'},'PATCH',403);
    await bearer(token,'/api/admin/tokens',{label:'more'},'POST',403);
    for(const action of ['unclaim','reset_credentials','forget'])await bearer(token,`/api/admin/devices/${sim.id}/action`,{action},'POST',403);
    await bearer(`pfx_${secret(24)}`,'/api/admin',undefined,'GET',401);
    // A browser session still needs its CSRF token.
    const res=await fetch(`${BASE}/api/admin/devices/${sim.id}/action`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'ping'})});
    assert.equal(res.status,403);
    await until(async()=>(await bearer(token,`/api/admin/devices/${sim.id}`)).commands.find(c=>c.id===ping.command_id)?.state==='acked','ping acked');
  });

  await t.test('Logs: ?after= returns newer lines oldest first',async()=>{
    const newest=await bearer(token,`/api/admin/devices/${sim.id}/logs?limit=5`);
    assert.ok(newest.length>=3);assert.ok(newest[0].id>newest[1].id);
    const pivot=newest[2].id,after=await bearer(token,`/api/admin/devices/${sim.id}/logs?after=${pivot}`);
    assert.deepEqual(after.slice(0,2).map(l=>l.id),newest.slice(0,2).map(l=>l.id).reverse());
    assert.ok(after.every(l=>typeof l.at==='number'&&typeof l.message==='string'));
    assert.equal((await bearer(token,`/api/admin/devices/${sim.id}/logs?after=${newest[0].id}`)).length,0);
  });

  await t.test('Watch makes a printer poll every 2 s until it ends',async()=>{
    raw=new HttpsSlipSimulator(BASE,{id:'slip-0000000000aa',secret:secret(16)});
    await raw.session();
    for(let i=0;i<10;i++){const r=await raw.exchange();if(!r.commands.length&&!raw.pending.length&&!(await runtime.db.one("SELECT id FROM jobs WHERE device_id=$1 AND state NOT IN ('printed','failed','cancelled','uncertain')",[raw.id])))break;}
    assert.equal((await raw.exchange()).next_poll_ms,15000);
    const on=await bearer(token,`/api/admin/devices/${raw.id}/action`,{action:'watch',minutes:5});
    assert.ok(on.watch_until>Date.now()+4*60000);
    assert.equal((await raw.exchange()).next_poll_ms,2000);
    await bearer(token,`/api/admin/devices/${raw.id}/action`,{action:'watch',minutes:31},'POST',400);
    await bearer(token,`/api/admin/devices/${raw.id}/action`,{action:'watch',minutes:0});
    assert.equal((await raw.exchange()).next_poll_ms,15000);
  });

  await t.test('A refused update ends at once instead of blocking the next one',async()=>{
    const release=await bearer(token,'/api/admin/releases',{binary:image('0.8.0-test').toString('base64')},'POST',201);
    const plain=raw.command.bind(raw);
    raw.command=async command=>command.type==='ota'?raw.event({type:'ack',cmd_id:command.id,ok:false,error:'busy'}):plain(command);
    const started=await bearer(token,'/api/admin/ota',{device_id:raw.id,release_id:release.id});
    await raw.exchange();await raw.exchange();
    const deployment=(await bearer(token,`/api/admin/devices/${raw.id}`)).ota_history.find(o=>o.id===started.deployment_id);
    assert.equal(deployment.state,'failed');assert.equal(deployment.error,'busy');
  });

  await t.test('Over the air on the simulated printer: success, then a rollback',async()=>{
    const file=image('0.9.0-test');
    const first=await bearer(token,'/api/admin/releases',{binary:file.toString('base64')},'POST',201);
    const again=await bearer(token,'/api/admin/releases',{binary:file.toString('base64')});
    assert.equal(again.id,first.id);assert.equal(again.existing,true);
    const started=await bearer(token,'/api/admin/ota',{device_id:sim.id,release_id:first.id});
    await until(async()=>(await bearer(token,`/api/admin/devices/${sim.id}`)).ota_history.find(o=>o.id===started.deployment_id)?.state==='success','update success');
    await until(async()=>(await bearer(token,`/api/admin/devices/${sim.id}`)).fw==='0.9.0-test','new firmware reported');
    const second=await bearer(token,'/api/admin/releases',{binary:image('0.9.1-test',0x22).toString('base64')},'POST',201);
    await idle();await sim.control('ota_rollback');
    const failing=await bearer(token,'/api/admin/ota',{device_id:sim.id,release_id:second.id});
    await until(async()=>(await bearer(token,`/api/admin/devices/${sim.id}`)).ota_history.find(o=>o.id===failing.deployment_id)?.state==='rolled_back','rolled back');
    assert.equal((await bearer(token,`/api/admin/devices/${sim.id}`)).fw,'0.9.0-test');
    // Reinstalling the running version: the printer comes back on that version, but it
    // reported a rollback in the same poll, so the update did not pass.
    await idle();await sim.control('ota_rollback');
    const same=await bearer(token,'/api/admin/ota',{device_id:sim.id,release_id:first.id,force:true});
    await until(async()=>['rolled_back','success'].includes((await bearer(token,`/api/admin/devices/${sim.id}`)).ota_history.find(o=>o.id===same.deployment_id)?.state),'forced reinstall ended');
    assert.equal((await bearer(token,`/api/admin/devices/${sim.id}`)).ota_history.find(o=>o.id===same.deployment_id).state,'rolled_back');
  });

  await t.test('A crash: lines from before the restart arrive, and pfx crash reads the report',async()=>{
    await idle();
    sim.say('i','Laatste regel voor de crash.');await sim.control('crash');
    const rows=await until(async()=>{const rows=await bearer(token,`/api/admin/devices/${sim.id}/logs?limit=20`);return rows.some(l=>l.message.startsWith('Crash-adressen'))&&rows;},'crash reported');
    assert.ok(rows.some(l=>l.message==='(voor herstart) Laatste regel voor de crash.'));
    const report=await pfx(token,['crash',sim.id,'--json']);
    assert.equal(report.code,1,'no ELF exists for a simulated version');
    const {crash,problem}=JSON.parse(report.stdout);
    assert.equal(crash.reason,'Load access fault, taak loopTask, oorzaak 5, waarde 0x0.');
    assert.deepEqual(crash.addresses,['0x42001234','0x42005678']);assert.match(problem,/No ELF/);
    const doctor=await pfx(token,['doctor',sim.id]);
    assert.equal(doctor.code,1);assert.match(doctor.stdout,/crashed .*pfx crash/);
    // With a C3 build and its toolchain on this machine, the addresses decode to functions.
    const elf=fileURLToPath(new URL('../firmware/.pio/build/c3/firmware.elf',import.meta.url));
    if(existsSync(elf)){
      const decoded=await pfx(token,['crash',sim.id,'--json','--elf',elf]),out=JSON.parse(decoded.stdout);
      if(!/addr2line/.test(out.problem||'')){assert.equal(decoded.code,0,decoded.stderr);assert.equal(out.crash.frames.length,2);assert.match(out.crash.frames[0],/^0x42001234: \S/);}
    }
  });

  await t.test('scripts/pfx.js: devices, ping --wait, ota follow and a revoked key',async()=>{
    const list=await pfx(token,['devices','--json']);
    assert.equal(list.code,0,list.stderr);assert.ok(JSON.parse(list.stdout).some(d=>d.id===sim.id));
    const ping=await pfx(token,['do',sim.id.slice(-6),'ping','--wait']);
    assert.equal(ping.code,0,ping.stderr);assert.match(ping.stderr,/ping acked/);
    const refused=await pfx(token,['do',sim.id,'reboot']);
    assert.equal(refused.code,2);assert.match(refused.stderr,/--yes/);
    await idle();const bin=path.join(dir,'next.bin');await writeFile(bin,image('1.0.0-test',0x33));
    const ota=await pfx(token,['ota',sim.id,bin,'--yes','--timeout','60s']);
    assert.equal(ota.code,0,ota.stderr);assert.match(ota.stderr,/runs 1\.0\.0-test/);
    const follow=await pfx(token,['logs',sim.id,'-n','0','--follow','--for','2s','--until','never-printed']);
    assert.equal(follow.code,1);
    await ops(`/api/admin/tokens/${tokenId}`,undefined,'DELETE');
    const revoked=await pfx(token,['devices']);
    assert.equal(revoked.code,2);assert.match(revoked.stderr,/Key refused/);
  });
});
