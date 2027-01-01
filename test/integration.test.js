import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm,access } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { startPostFax } from '../src/server.js';
import { maintain } from '../src/maintenance.js';
import { hash,secret } from '../src/security.js';

async function until(fn,label,timeout=16000){const start=Date.now();while(Date.now()-start<timeout){const result=await fn();if(result)return result;await delay(80);}throw new Error(`Timeout: ${label}`);}
function client(base){let cookie='',csrf='';return {raw:url=>fetch(base+url,{headers:cookie?{cookie}:{}}),async request(url,body,method=body?'POST':'GET',expected=200){const res=await fetch(base+url,{method,headers:{'content-type':'application/json',...(cookie?{cookie}:{}),...(csrf?{'x-csrf-token':csrf}:{})},body:body?JSON.stringify(body):undefined});const set=res.headers.get('set-cookie');if(set)cookie=set.split(';')[0];const data=await res.json();if(data.csrf)csrf=data.csrf;assert.equal(res.status,expected,`${method} ${url}: ${JSON.stringify(data)}`);return data;}};}

test('Werkelijke HTTP → PostgreSQL → HTTPS-polling → bitmapdownload → Slip-events keten', {timeout:180000},async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'postfax-test-'));
  const config={dataDir:dir,port:3117,publicUrl:'http://127.0.0.1:3117',adminUsernames:['alice'],devPollMs:400};
  let runtime=await startPostFax(config);
  t.after(async()=>{await runtime.close();await rm(dir,{recursive:true,force:true});});
  const alice=client(config.publicUrl),bob=client(config.publicUrl),eve=client(config.publicUrl);
  let a,b,e,simA,simB,codeA,codeB;
  const message=async(text='Lieve vriend, een beetje goed nieuws.')=>{
    const render=await alice.request('/api/renders',{blocks:[{type:'text',text,size:24}]},'POST',201);
    const sent=await alice.request('/api/messages',{recipient_id:b.id,render_id:render.id},'POST',201);
    return {...sent,render};
  };
  const row=async id=>runtime.db.one('SELECT * FROM messages WHERE id=$1',[id]);
  const waitPrinted=id=>until(async()=>((await row(id))?.state==='printed'),'device-reported printed');
  await t.test('Accounts, CSRF, unieke namen en veilige sessies',async()=>{
    await alice.request('/api/session');await bob.request('/api/session');await eve.request('/api/session');
    a=(await alice.request('/api/auth/register',{username:'alice',display_name:'Alice Papier',password:'Mijn veilige testwachtwoord!'},'POST',201)).user;
    b=(await bob.request('/api/auth/register',{username:'bob',display_name:'Bob Bon',password:'Een ander testwachtwoord!'},'POST',201)).user;
    e=(await eve.request('/api/auth/register',{username:'eve',display_name:'Eve',password:'Nog een veilig wachtwoord!'},'POST',201)).user;
    const unauthorized=await fetch(config.publicUrl+'/api/messages',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});assert.equal(unauthorized.status,403);
    assert.equal((await alice.request('/api/session')).user.id,a.id);
    const duplicate=client(config.publicUrl);await duplicate.request('/api/session');await duplicate.request('/api/auth/register',{username:'alice',display_name:'Andere Alice',password:'Dit wachtwoord is lang genoeg'},'POST',409);
  });
  await t.test('Twee pollende proefprinters, claimbon met QR, eenmalige accountkoppeling',async()=>{
    const sa=await alice.request('/api/dev/sim',{name:'Alice proefpers'},'POST',201);
    const sb=await bob.request('/api/dev/sim',{name:'Bob proefpers'},'POST',201);
    simA=runtime.simulators.get(sa.id);simB=runtime.simulators.get(sb.id);
    const printA=await until(()=>simA.printed.find(p=>p.claim_url),'claimbon Alice');
    const printB=await until(()=>simB.printed.find(p=>p.claim_url),'claimbon Bob');
    codeA=new URL(printA.claim_url).searchParams.get('code');codeB=new URL(printB.claim_url).searchParams.get('code');
    await alice.request('/api/devices/claim',{code:codeA});await bob.request('/api/devices/claim',{code:codeB});
    await eve.request('/api/devices/claim',{code:codeA},'POST',400);
    const bad=secret(16);await runtime.db.query('INSERT INTO claims(token_hash,device_id,expires) VALUES($1,$2,$3)',[hash(bad),simA.id,Date.now()-1]);
    await eve.request('/api/devices/claim',{code:bad},'POST',400);
    const snapshot=JSON.stringify(await bob.request('/api/dev/sim/'+simB.id));assert.equal(snapshot.includes(simB.secret),false);
    await eve.request('/api/devices/'+simB.id+'/action',{action:'identify'},'POST',404);
    await until(async()=>!(await runtime.db.one("SELECT id FROM jobs WHERE state IN ('dispatched','accepted','printing')")),'claim jobs completed');
  });
  await t.test('Ontdekking, verzoeken, acceptatie en serverautorisatie',async()=>{
    assert.ok((await alice.request('/api/users?q=bob')).some(u=>u.id===b.id));
    await alice.request(`/api/friends/${b.id}/request`,{});
    const draft=await alice.request('/api/renders',{blocks:[{type:'text',text:'Nog niet bevriend'}]},'POST',201);
    await alice.request('/api/messages',{recipient_id:b.id,render_id:draft.id},'POST',403);
    await bob.request(`/api/friends/${a.id}/accept`,{});
    assert.equal((await bob.request('/api/friends'))[0].relationship,'accepted');
    const outsider=await eve.request('/api/renders',{blocks:[{type:'text',text:'Ongewenst'}]},'POST',201);
    await eve.request('/api/messages',{recipient_id:b.id,render_id:outsider.id},'POST',403);
  });
  await t.test('Nieuwe post zet LED aan zonder print; short kiest FIFO; inhoud verwijderd',async()=>{
    const before=simB.printed.length,first=await message('Eerste echte post'),second=await message('Tweede post wacht rustig.');
    await delay(1300);assert.equal(simB.printed.length,before);assert.equal((await row(first.id)).state,'pending');
    await until(()=>simB.led==='solid','groene post-led');
    const r=await fetch(config.publicUrl+first.render.preview_url);assert.equal(r.status,401);
    await simB.control('short');await waitPrinted(first.id);assert.equal((await row(second.id)).state,'pending');
    const command=simB.commands.find(c=>c.type==='print'&&c.job_id===simB.printed[0].job_id);assert.equal(command.feed_lines,0);assert.equal(command.text,'\n'.repeat(6));
    await runtime.service.clean();assert.equal((await row(first.id)).render_id,null);await assert.rejects(()=>access(runtime.storage.location(first.render.id,'bin')));
    const signed=await runtime.db.one('SELECT payload FROM commands WHERE job_id=$1',[simB.printed[0].job_id]);assert.equal(signed.payload.bitmap,undefined);
    await simB.control('short');await waitPrinted(second.id);
  });
  await t.test('Double maakt vaste snapshot; dubbele events en extra klikken voegen niets toe',async()=>{
    const first=await message('Batch A'),second=await message('Batch B');
    const event=simB.event({type:'button',press:'double',queued:false,age_ms:0});simB.poke();
    await until(async()=>['dispatched','accepted','printing','printed'].includes((await row(first.id)).state),'batch started');
    const late=await message('Dit kwam na de dubbelklik.');
    simB.pending.push({...event});simB.poke();await simB.control('short');
    await waitPrinted(first.id);await waitPrinted(second.id);assert.equal((await row(late.id)).state,'pending');
    const jobs=await runtime.db.rows('SELECT * FROM jobs WHERE message_id=$1',[first.id]);assert.equal(jobs.length,1);
    await simB.control('short');await waitPrinted(late.id);
  });
  await t.test('Offline post blijft behouden; reconnect en oude offlineknoppen printen niets',async()=>{
    await simB.control('offline');await delay(150);const pending=await message('Bewaar mij terwijl de printer offline is.');
    await simB.control('short');await simB.control('online');await delay(1500);assert.equal((await row(pending.id)).state,'pending');
    await simB.control('long');await delay(200);assert.equal((await row(pending.id)).state,'pending');
    await simB.control('short');await waitPrinted(pending.id);
  });
  await t.test('Papier op blokkeert autorisatie; een onderbroken print gaat terug in de wachtrij',async()=>{
    const first=await message('Half papier is geen succes.'),second=await message('Bewaar mij achter de fout.');
    await simB.control('paper_out');await simB.control('double');await delay(1200);assert.equal((await row(first.id)).state,'pending');
    await simB.control('paper_ok');await simB.control('partial_download');await simB.control('double');
    await until(async()=>(await row(first.id)).error==='download_incomplete','partial job back in queue');
    assert.equal((await row(first.id)).state,'pending');assert.equal((await row(second.id)).state,'pending');assert.ok((await row(first.id)).render_id);
    await simB.control('double');await waitPrinted(first.id);await waitPrinted(second.id);
  });
  await t.test('Verloren terminalevent en duplicate ack zijn geen afdrukbevestiging',async()=>{
    const pending=await message('Bevestiging mag niet verzonnen worden.');await simB.control('lose_terminal');await simB.control('short');
    const job=await until(async()=>runtime.db.one("SELECT * FROM jobs WHERE message_id=$1 AND state='printing'",[pending.id]),'printing lost event');
    await delay(600);simB.event({type:'ack',cmd_id:(await runtime.db.one('SELECT id FROM commands WHERE job_id=$1',[job.id])).id,ok:true,note:'duplicate'});simB.poke();await delay(600);
    assert.notEqual((await row(pending.id)).state,'printed');
    await runtime.db.query('UPDATE jobs SET deadline=$2 WHERE id=$1',[job.id,Date.now()-1]);await maintain(runtime.service);
    assert.equal((await row(pending.id)).state,'pending');
    // The next press reuses the job id; firmware memory answers "printed" without printing again.
    const count=simB.printed.length;await simB.control('short');await waitPrinted(pending.id);assert.equal(simB.printed.length,count);
  });
  await t.test('Blokkeren voorkomt verzending en verwijdert nog niet verstuurde inhoud',async()=>{
    const pending=await message('Dit bericht wordt bewust tegengehouden.');await bob.request(`/api/friends/${a.id}/block`,{});
    assert.equal((await row(pending.id)).state,'discarded');
    const draft=await alice.request('/api/renders',{blocks:[{type:'text',text:'Kan niet meer'}]},'POST',201);
    await alice.request('/api/messages',{recipient_id:b.id,render_id:draft.id},'POST',403);
    await bob.request(`/api/friends/${a.id}/unblock`,{});await alice.request(`/api/friends/${b.id}/request`,{});await bob.request(`/api/friends/${a.id}/accept`,{});
  });
  await t.test('Actuele firmware: CTS-timeout bewaart inhoud en herhaald printed-event herstelt onzekerheid',async()=>{
    const pending=await message('CTS kan halverwege een afdruk stoppen.');await simB.control('printer_busy');await simB.control('short');
    await until(async()=>(await row(pending.id)).error==='printer_busy','printer_busy back in queue');
    assert.equal((await row(pending.id)).state,'pending');
    await simB.control('lose_terminal');await simB.control('short');
    const job=await until(async()=>runtime.db.one("SELECT * FROM jobs WHERE message_id=$1 AND state='printing'",[pending.id]),'lost terminal');
    await until(()=>simB.recent.has(job.id),'simulator persisted job memory');
    const command=await runtime.db.one('SELECT * FROM commands WHERE job_id=$1',[job.id]);
    const count=simB.printed.length;
    // Same command/job, as a retransmission. Firmware memory repeats the terminal event.
    await simB.command(command.payload);simB.poke();
    await waitPrinted(pending.id);assert.equal(simB.printed.length,count);
    // Late ack must never roll printed state back to accepted.
    simB.event({type:'ack',cmd_id:command.id,ok:true});simB.poke();await delay(800);assert.equal((await row(pending.id)).state,'printed');
  });
  await t.test('Bestandslevering ondersteunt echte HTTP/1.0, Content-Length en geen compressie',async()=>{
    const pending=await message('Een gewone HTTP/1.0 download.');simB.speed='normal';await simB.control('short');
    const job=await until(async()=>runtime.db.one("SELECT * FROM jobs WHERE message_id=$1 AND state IN ('dispatched','accepted','printing')",[pending.id]),'download job');
    const cmd=await runtime.db.one('SELECT payload FROM commands WHERE job_id=$1',[job.id]),url=new URL(cmd.payload.bitmap.url);
    const raw=await new Promise((resolve,reject)=>{
      const chunks=[],socket=net.connect(config.port,'127.0.0.1',()=>socket.write(`GET ${url.pathname+url.search} HTTP/1.0\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`));
      socket.on('data',data=>chunks.push(data));socket.on('error',reject);socket.on('end',()=>resolve(Buffer.concat(chunks)));
    });
    const delimiter=raw.indexOf('\r\n\r\n'),headers=raw.subarray(0,delimiter).toString();
    assert.match(headers,/HTTP\/1\.1 200/);assert.match(headers,new RegExp(`Content-Length: ${cmd.payload.bitmap.height*48}`,'i'));
    assert.doesNotMatch(headers,/transfer-encoding|content-encoding/i);assert.equal(raw.length-delimiter-4,cmd.payload.bitmap.height*48);
    const expired=await fetch(url.href.replace(/e=\d+/,`e=${Date.now()-1}`));assert.equal(expired.status,403);
    const forbidden=await fetch(`${config.publicUrl}/files/${pending.render.id}.bin`);assert.equal(forbidden.status,403);
    // Fast finish the simulated physical transmission without fabricating a production receipt.
    await waitPrinted(pending.id);simB.speed='fast';
    const removed=await fetch(url);assert.equal(removed.status,404);
  });
  await t.test('Een device-sessie geldt alleen voor die printer',async()=>{
    // A session token of one printer cannot speak for another one.
    const body=(state,boot)=>JSON.stringify({v:1,boot_id:boot,request_id:secret(16),state,events:[]});
    const post=(token,payload)=>fetch(config.publicUrl+'/api/device/v1/exchange',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:payload});
    assert.equal((await post(simA.token,body({...simB.state()},simA.boot))).status,403);
    assert.equal((await post(simA.token,body({...simA.state()},simB.boot))).status,403);
    assert.equal((await post('x'.repeat(43),body({...simA.state()},simA.boot))).status,401);
  });
  await t.test('Printerinstellingen: eigen ledkleur, logboek en verzonden voorbeelden',async()=>{
    const url='/api/devices/'+simB.id+'/settings';
    await eve.request(url,{mail_color:'#7A3CFF'},'POST',404);
    await bob.request(url,{mail_color:'#000010'},'POST',400);
    await bob.request(url,{mail_color:'red'},'POST',400);
    await bob.request(url,{nope:1},'POST',400);
    // The EM5820 prints ESC 7 as "dx": power saving can only be switched off.
    await bob.request(url,{power_save:true},'POST',400);
    await bob.request(url,{power_save:false});
    await bob.request(url,{mail_color:'#7a3cff',mail_effect:'breathe'});
    const mine=(await bob.request('/api/devices')).find(d=>d.id===simB.id);
    assert.equal(mine.settings.mail_color,'#7A3CFF');assert.equal(mine.settings.mail_effect,'breathe');
    const sent=await message('Post in een eigen kleur.');
    await until(()=>simB.led==='breathe'&&simB.ledColor==='#7A3CFF','led in de gekozen kleur');
    await bob.request(url,{mail_effect:'solid'});
    await until(()=>simB.led==='solid'&&simB.ledColor==='#7A3CFF','vaste led in de gekozen kleur');
    await simB.control('short');await waitPrinted(sent.id);
    const logs=await until(async()=>{const rows=await bob.request('/api/devices/'+simB.id+'/logs?limit=50');return rows.some(l=>l.message.includes('Instellingen door @bob'))&&rows;},'instellingen in het logboek');
    assert.ok(logs.length<=50);
    await eve.request('/api/devices/'+simB.id+'/logs','', 'GET',404);
    // The sender keeps a small picture of what was sent; the content itself is gone.
    const png=await alice.raw('/api/messages/'+sent.id+'/preview.png');
    assert.equal(png.status,200);assert.equal(png.headers.get('content-type'),'image/png');
    assert.deepEqual([...new Uint8Array(await png.arrayBuffer()).slice(0,4)],[0x89,0x50,0x4e,0x47]);
    assert.equal((await bob.raw('/api/messages/'+sent.id+'/preview.png')).status,404);
    assert.ok((await alice.request('/api/dispatch')).some(m=>m.id===sent.id&&m.preview));
    await bob.request(url,{mail_color:'#00CC66',mail_effect:'solid'});
  });
  await t.test('Eén bon naar meerdere mensen: ieder een eigen bericht, en precies de verstuurde pixels',async()=>{
    const height=64,bytes=Buffer.alloc(height*48);for(let i=0;i<bytes.length;i++)bytes[i]=(i*37)&255;
    const bitmap=bytes.toString('base64');
    const {results}=await alice.request('/api/messages',{recipient_ids:[a.id,b.id,e.id,b.id],bitmap,height},'POST',201);
    assert.deepEqual(results.map(r=>r.recipient_id),[a.id,b.id,e.id]);
    assert.ok(results[0].id&&results[1].id&&results[0].id!==results[1].id);
    assert.match(results[2].error,/vrienden/);assert.equal(results[2].id,undefined);
    const rows=await Promise.all(results.slice(0,2).map(r=>row(r.id)));
    assert.notEqual(rows[0].render_id,rows[1].render_id);
    for(const r of rows)assert.deepEqual(await runtime.storage.get(r.render_id),bytes);
    // Withdrawing or printing one leaves the other alone.
    await alice.request('/api/messages/'+results[0].id+'/resolve',{action:'discard'});
    assert.equal((await row(results[1].id)).state,'pending');
    const last=simB.printed[0]?.job_id;await simB.control('short');await waitPrinted(results[1].id);assert.notEqual(simB.printed[0].job_id,last);assert.equal(simB.printed[0].height,height);
    await alice.request('/api/messages',{recipient_ids:[e.id],bitmap,height},'POST',403);
    await alice.request('/api/messages',{recipient_ids:[],bitmap,height},'POST',400);
  });
  await t.test('Herstart bewaart accounts en pending post; reconnect geeft geen printautorisatie',async()=>{
    const pending=await message('Ook een serverherstart kan deze post niet weggooien.');
    await runtime.close();runtime=await startPostFax(config);
    assert.equal((await row(pending.id)).state,'pending');assert.equal((await alice.request('/api/session')).user.id,a.id);
    assert.equal((await runtime.db.one('SELECT count(*)::int AS n FROM users')).n,3);
    assert.equal((await runtime.db.one('SELECT credential_hash FROM devices WHERE id=$1',[simA.id])).credential_hash.startsWith('scrypt:'),true);
  });
});
