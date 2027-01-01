import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {bitmap,setup as plain} from './helpers.js';
import {unpackRaster} from '../src/raster.js';
import {readSlip} from '../src/features/channels.js';

// Everybody is a maker here, except in the test about makers.
const setup=async(t,names)=>{const s=await plain(t,names);await s.db.query('UPDATE users SET channel_maker=TRUE');return s;};
// A neutral slip with single-pixel detail: any scaling or dithering would show.
function pixels(rows,seed=1){const px=Buffer.alloc(384*rows,255);let s=seed;for(let i=0;i<px.length;i++){s=(s*1103515245+12345)&0x7fffffff;if((s>>16)%5===0)px[i]=0;}return px;}
const png=(px,rows,options={})=>sharp(px,{raw:{width:384,height:rows,channels:1}}).png(options).toBuffer();
const draft=(more={})=>({name:'Buurtkrant',description:'Nieuws uit de straat',public:true,keep_days:7,...more});
function poster(base,token){return async(method,query='',body,expected=200)=>{const r=await fetch(`${base}/api/post${query}`,{method,headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'image/png'}:{})},body});const data=await r.json();assert.equal(r.status,expected,`${method} ${query}: ${JSON.stringify(data)}`);return data;};}
const mine=async(person,id)=>(await person.request('/api/snapshot')).channels.find(c=>c.id===id);
async function channel(owner,more){const {id}=await owner.request('/api/channels',draft(more));const full=await owner.request(`/api/channels/${id}`);return {id,code:full.code,sub:who=>who.request(`/api/channels/by-code/${full.code}/subscribe`,{}),get:()=>owner.request(`/api/channels/${id}`)};}
const web=(rows=96,id)=>({...bitmap(rows),...(id?{id}:{})});

test('Channels: a script posts PNGs that print pixel for pixel, in order, and never twice',async t=>{
  const {base,db,people,printer}=await setup(t,['anna','bram']),{anna,bram}=people;
  const pa=await printer(anna),c=await channel(anna,{name:'Prive',public:false,keep_days:null});
  await c.sub(anna);
  const {token}=await anna.request(`/api/channels/${c.id}/keys`,{label:'Script'}),post=poster(base,token);
  const start=pa.printed.length,slips=[];
  for(const [i,rows] of [1024,642,510,388,308].entries()){
    const px=pixels(rows,i+1);slips.push(px);
    const r=await post('POST',`?id=dag-${i}&title=${encodeURIComponent(`Gerecht ${i+1} één`)}`,await png(px,rows,i%2?{palette:true,colours:2}:{}),201);
    assert.equal(r.exact,true);assert.equal(r.state,'sent');assert.equal(r.title,`Gerecht ${i+1} één`);assert.deepEqual(r.printers,{total:1,printed:0,waiting:1,stopped:0});
  }
  // The network failed and the script sends them all again.
  for(const [i,px] of slips.entries()){const r=await post('POST',`?id=dag-${i}`,await png(px,px.length/384));assert.equal(r.duplicate,true);}
  // Two at the very same moment are one issue too.
  const twin=await png(pixels(50,9),50),both=await Promise.all([1,2].map(()=>fetch(`${base}/api/post?id=tweeling`,{method:'POST',headers:{authorization:`Bearer ${token}`},body:twin}).then(r=>r.status)));
  assert.deepEqual(both.sort(),[200,201]);
  await post('POST','?id=dag-0',twin,409);
  await pa.settle();await pa.press('double');await pa.settle();
  const out=pa.printed.slice(start);assert.equal(out.length,6);
  slips.forEach((px,i)=>assert.ok(unpackRaster(out[i].bytes,384,out[i].height).equals(px),`slip ${i} is exact`));
  assert.deepEqual((await post('GET','?id=dag-0')).printers,{total:1,printed:1,waiting:0,stopped:0});
  await pa.press('double');assert.equal(pa.printed.length,start+6);
  // The shared print files are gone after printing; the preview stays for the newsroom.
  await people.anna.request('/api/snapshot');
  assert.equal((await db.one("SELECT count(*)::int AS n FROM renders r WHERE purpose='issue' AND NOT EXISTS(SELECT 1 FROM deletions d WHERE d.render_id=r.id)")).n,0);
  // Refused, and why.
  for(const [body,reason] of [[Buffer.from('geen plaatje'),/leesbare PNG/],[await sharp(Buffer.alloc(400*10,0),{raw:{width:400,height:10,channels:1}}).png().toBuffer(),/384 pixels breed/],[await png(Buffer.alloc(384*3901,255),3901),/3900/]])assert.match((await post('POST','',body,400)).error,reason);
  await post('GET','?id=onbekend',undefined,404);await post('GET','',undefined,400);
  // The key opens this channel and nothing else, and stops when it is withdrawn.
  for(const url of ['/api/admin','/api/snapshot',`/api/channels/${c.id}`])assert.equal((await fetch(base+url,{headers:{authorization:`Bearer ${token}`}})).status,401);
  const admin=await anna.request('/api/admin/tokens',{label:'cli'},201);
  assert.equal((await fetch(`${base}/api/post?id=dag-0`,{headers:{authorization:`Bearer ${admin.token}`}})).status,401);
  const other=await channel(bram,{name:'Van Bram'}),{token:theirs}=await bram.request(`/api/channels/${other.id}/keys`,{label:'x'});
  await poster(base,theirs)('GET','?id=dag-0',undefined,404);
  const [key]=(await c.get()).keys;assert.ok(key.last_used_at);assert.equal(JSON.stringify(key).includes(token),false);
  await anna.request(`/api/channels/${c.id}/keys/${key.id}/revoke`,{});
  await post('POST','?id=later',twin,401);
});

test('A slip is read exactly, whatever kind of PNG it is; grey is cut to black or white and said so',async()=>{
  const px=pixels(64,3);
  for(const options of [{},{palette:true,colours:2},{palette:true},{compressionLevel:0}]){const s=await readSlip(await png(px,64,options));assert.ok(unpackRaster(s.bytes,384,64).equals(px));assert.equal(s.exact,true);}
  const rgba=Buffer.alloc(384*64*4);for(let i=0;i<px.length;i++)rgba[i*4+3]=px[i]?0:255; // black on transparent
  assert.ok(unpackRaster((await readSlip(await sharp(rgba,{raw:{width:384,height:64,channels:4}}).png().toBuffer())).bytes,384,64).equals(px));
  const rgb=await sharp(px,{raw:{width:384,height:64,channels:1}}).toColourspace('srgb').png().withMetadata().toBuffer();
  assert.ok(unpackRaster((await readSlip(rgb)).bytes,384,64).equals(px));
  const grey=await readSlip(await png(Buffer.alloc(384*8,100),8));assert.equal(grey.exact,false);assert.ok(grey.bytes.every(b=>b===0xff));
});

test('Channels: find, look first, subscribe, pause and stop',async t=>{
  const {db,base,people,printer}=await setup(t,['anna','bram','cato']),{anna,bram,cato}=people;
  const pb=await printer(bram),c=await channel(anna),secret=await channel(anna,{name:'Geheim',public:false});
  await bram.request(`/api/channels/${c.id}/issues`,web(),404);
  const first=await anna.request(`/api/channels/${c.id}/issues`,web(800),201);assert.equal(first.printers.total,0);
  // Only the public one can be found; the private one only with its link.
  const found=await bram.request('/api/channels/search?q=buurt');assert.equal(found.length,1);assert.equal(found[0].rhythm.count,1);assert.equal(found[0].rhythm.avg_height,800);
  assert.equal((await bram.request('/api/channels/search?q=geheim')).length,0);assert.equal((await bram.request('/api/channels/search?q=%25_')).length,0);
  const look=await bram.request(`/api/channels/by-code/${c.code}`);assert.equal(look.subscribed,false);assert.equal(look.issues.length,1);assert.equal(look.subscribers,0);
  const image=(who,ch,id)=>who.request(`/api/channels/${ch}/issues/${id}/preview.png`).then(()=>200,e=>/404/.test(e.message)||/niet beschikbaar/.test(e.message)?404:200);
  assert.equal(await image(bram,c.id,first.id),200);
  const hidden=await anna.request(`/api/channels/${secret.id}/issues`,web(),201);
  assert.equal(await image(bram,secret.id,hidden.id),404);
  assert.deepEqual((await bram.request(`/api/channels/by-code/${secret.code}`)).issues,[]);
  // What was posted in private stays private when the channel goes public.
  await anna.request(`/api/channels/${secret.id}/settings`,draft({name:'Geheim',public:true}));
  assert.deepEqual((await bram.request(`/api/channels/by-code/${secret.code}`)).issues,[]);assert.equal(await image(bram,secret.id,hidden.id),404);
  // Subscribing brings new issues, not old ones. Friendship plays no part.
  await c.sub(bram);await c.sub(bram);await c.sub(cato);
  await pb.settle();const n=pb.printed.length;
  let r=await anna.request(`/api/channels/${c.id}/issues`,web(),201);assert.equal(r.printers.total,1);
  const [d]=(await bram.request('/api/snapshot')).devices;assert.equal(d.queue.length,1);assert.equal(d.queue[0].channel_name,'Buurtkrant');
  await pb.settle();assert.equal(pb.led,'solid');await pb.press('short');assert.equal(pb.printed.length,n+1);
  assert.equal((await anna.request('/api/snapshot')).dispatch.length,0,'issues are not in Verzonden');
  // Paused: nothing new, and nothing afterwards for what was missed.
  await bram.request(`/api/channels/${c.id}/pause`,{paused:true});assert.equal((await mine(bram,c.id)).paused,true);
  assert.equal((await anna.request(`/api/channels/${c.id}/issues`,web(),201)).printers.total,0);
  await bram.request(`/api/channels/${c.id}/pause`,{paused:false});
  // Unsubscribing throws away what waits, also what was already released to print.
  r=await anna.request(`/api/channels/${c.id}/issues`,web(),201);assert.equal(r.printers.waiting,1);
  await bram.request(`/api/channels/${c.id}/unsubscribe`,{});
  await pb.settle();await pb.press('double');assert.equal(pb.printed.length,n+1);assert.equal(pb.led,'off');
  assert.equal(await mine(bram,c.id),undefined);
  // Of a public channel the newsroom sees how many, not who.
  const full=await c.get();assert.equal(full.subscribers,1);assert.deepEqual(full.people,[]);assert.equal(JSON.stringify(full).includes('cato'),false);
  await anna.request(`/api/channels/${c.id}/settings`,draft({public:false}));assert.deepEqual((await c.get()).people,[],'nor after it becomes private');
});

test('Channels: a block wins, also for post that already waits; ordinary mail is untouched',async t=>{
  const {db,people,printer,befriend}=await setup(t,['anna','bram','cato']),{anna,bram,cato}=people;
  await befriend(anna,cato);const pb=await printer(bram),c=await channel(anna);await c.sub(bram);
  const start=pb.printed.length;
  await anna.request(`/api/channels/${c.id}/issues`,web(),201);
  await bram.request(`/api/friends/${anna.id}/block`,{});
  assert.equal(await mine(bram,c.id),undefined);await bram.request(`/api/channels/by-code/${c.code}`,undefined,404);
  assert.equal((await bram.request('/api/channels/search?q=')).length,0);
  await pb.settle();await pb.press('double');assert.equal(pb.printed.length,start);
  // Blocking one editor only stops that editor's issues.
  await bram.request(`/api/friends/${anna.id}/unblock`,{});await c.sub(bram);
  await anna.request(`/api/channels/${c.id}/editors`,{user_id:bram.id},403);
  await anna.request(`/api/channels/${c.id}/editors`,{user_id:cato.id});
  await cato.request(`/api/channels/${c.id}/issues`,web(),201);
  await bram.request(`/api/friends/${cato.id}/block`,{});
  assert.equal((await cato.request(`/api/channels/${c.id}/issues`,web(),201)).printers.total,0);
  assert.equal((await anna.request(`/api/channels/${c.id}/issues`,web(),201)).printers.total,1);
  await pb.settle();await pb.press('double');await pb.settle();assert.equal(pb.printed.length,start+1);
  // A subscription gives nobody the right to send ordinary post.
  await anna.request('/api/messages',{recipient_id:bram.id,...bitmap()},403);
  // Checked again at the printer: a block that slips in after release still counts.
  await anna.request(`/api/channels/${c.id}/issues`,web(),201);await pb.settle();
  await db.query('DELETE FROM channel_subscribers WHERE user_id=$1',[bram.id]);
  await pb.press('short');assert.equal(pb.printed.length,start+1);
});

test('Channels: who may run one: owner, editors, keys, hand-over, removal and Beheer',async t=>{
  const {base,db,people,printer,befriend}=await setup(t,['anna','bram','cato']),{anna,bram,cato}=people;
  await befriend(anna,bram);const pc=await printer(cato),c=await channel(anna,{public:false});
  await c.sub(cato);assert.deepEqual((await c.get()).people.map(p=>p.display_name),['cato']);
  await anna.request(`/api/channels/${c.id}/editors`,{user_id:bram.id});
  for(const [path,body] of [['settings',draft()],['link',{}],['delete',{}],['editors/remove',{user_id:anna.id}],['owner',{user_id:bram.id}],['subscribers/remove',{user_id:cato.id}]])await bram.request(`/api/channels/${c.id}/${path}`,body,403);
  await cato.request(`/api/channels/${c.id}`,undefined,404);await cato.request(`/api/channels/${c.id}/keys`,{label:'x'},404);
  const {token}=await bram.request(`/api/channels/${c.id}/keys`,{label:'Bram'}),post=poster(base,token),slip=await png(pixels(40),40);
  assert.equal((await post('POST','?id=a',slip,201)).printers.total,1);
  // Withdrawn before it printed: it never comes out, and posting it again changes nothing.
  const gone=await post('DELETE','?id=a');assert.equal(gone.state,'withdrawn');assert.deepEqual(gone.printers,{total:1,printed:0,waiting:0,stopped:1});
  assert.equal((await post('POST','?id=a',slip)).state,'withdrawn');
  const n=pc.printed.length;await pc.settle();await pc.press('double');assert.equal(pc.printed.length,n);
  // An editor who goes takes the keys they made along.
  await anna.request(`/api/channels/${c.id}/editors/remove`,{user_id:anna.id},400);
  await anna.request(`/api/channels/${c.id}/editors/remove`,{user_id:bram.id});await post('POST','?id=b',slip,401);
  await anna.request(`/api/channels/${c.id}/subscribers/remove`,{user_id:cato.id});await cato.request(`/api/channels/by-code/${c.code}`,undefined,404);
  // Hand over, then leave.
  await anna.request(`/api/channels/${c.id}/owner`,{user_id:bram.id},404);
  await anna.request(`/api/channels/${c.id}/editors`,{user_id:bram.id});await anna.request(`/api/channels/${c.id}/owner`,{user_id:bram.id});
  await anna.request(`/api/channels/${c.id}/leave`,{});await anna.request(`/api/channels/${c.id}`,undefined,404);
  // Reported, stopped by an admin, and restored.
  await bram.request(`/api/channels/${c.id}/settings`,draft());
  const now=await bram.request(`/api/channels/${c.id}`);await cato.request(`/api/channels/by-code/${now.code}/subscribe`,{});
  await bram.request(`/api/channels/${c.id}/issues`,web(),201);
  await cato.request(`/api/channels/by-code/${now.code}/report`,{reason:'Reclame'});
  const [row]=await anna.request('/api/admin/channels');assert.equal(row.reports[0].reason,'Reclame');
  await anna.request(`/api/admin/channels/${c.id}/suspend`,{});
  await bram.request(`/api/channels/${c.id}/issues`,web(),403);assert.equal((await cato.request('/api/channels/search?q=')).length,0);
  await pc.settle();await pc.press('double');assert.equal(pc.printed.length,n);
  await anna.request(`/api/admin/channels/${c.id}/restore`,{});
  // Closing it ends everything that hangs on it.
  await bram.request(`/api/channels/${c.id}/issues`,web(),201);await bram.request(`/api/channels/${c.id}/delete`,{});
  await pc.settle();await pc.press('double');assert.equal(pc.printed.length,n);
  for(const table of ['channels','channel_editors','channel_subscribers','channel_issues','channel_keys'])assert.equal((await db.one(`SELECT count(*)::int AS n FROM ${table}`)).n,0,table);
});

test('Channels: many subscribers; a send that stops halfway is finished once, and old issues expire',async t=>{
  const {db,base,runtime,people,printer}=await setup(t,['anna','bram']),{anna,bram}=people,{service}=runtime;
  const c=await channel(anna),t0=Date.now()-1000;
  for(let i=0;i<150;i++){
    await db.query("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES($1,$2,$2,'x',$3)",[`u${i}`,`lezer${i}`,t0]);
    await db.query('INSERT INTO devices(id,owner_id,created_at) VALUES($1,$2,$3)',[`slip-ffffffff${String(i).padStart(4,'0')}`,`u${i}`,t0]);
    await db.query('INSERT INTO channel_subscribers(channel_id,user_id,created_at) VALUES($1,$2,$3)',[c.id,`u${i}`,t0]);
  }
  const bytes=n=>Buffer.alloc(48*n,0xff);
  // No time at all: the issue is saved, nobody has it yet.
  let r=await service.publish(c.id,anna.id,{bytes:bytes(90),height:90,ref:'een',budgetMs:0});
  assert.equal(r.state,'sending');assert.equal(r.printers.total,0);
  // One round, then the server "dies".
  const {id}=r;await db.tx(tx=>service.deliverChunk(tx,id));
  assert.equal((await service.issueStatus(id)).printers.total,20);
  // A failure halfway through a round leaves no half round behind.
  const led=service.led;let calls=0;service.led=async(...a)=>{if(++calls===7)throw new Error('stuk');return led.apply(service,a);};
  const quiet=console.error;console.error=()=>{};
  r=await service.publish(c.id,anna.id,{bytes:bytes(90),height:90,ref:'een'});console.error=quiet;service.led=led;
  assert.equal(r.duplicate,true);assert.equal(r.printers.total,20);
  // A later issue first finishes the earlier one, so the order stays the same everywhere.
  r=await service.publish(c.id,anna.id,{bytes:bytes(60),height:60,ref:'twee'});
  assert.equal(r.state,'sent');assert.equal(r.printers.total,150);assert.equal((await service.issueStatus(id)).printers.total,150);
  assert.equal((await db.one('SELECT count(*)::int AS n FROM messages a JOIN messages b ON a.recipient_id=b.recipient_id AND a.height=90 AND b.height=60 AND a.position>b.position')).n,0);
  // Maintenance does the same by itself.
  r=await service.publish(c.id,anna.id,{bytes:bytes(30),height:30,ref:'drie',budgetMs:0});
  for(let i=0;i<9&&(await service.issueStatus(r.id)).state==='sending';i++)await service.deliverIssues();
  assert.equal((await service.issueStatus(r.id)).printers.total,150);
  // The file is shared, and stays until the last printer is done with it.
  const [m1]=await db.rows('SELECT * FROM messages WHERE issue_id=$1',[r.id]);
  assert.equal((await db.one('SELECT count(DISTINCT render_id)::int AS n FROM messages WHERE issue_id=$1',[r.id])).n,1);
  await db.tx(tx=>service.discardTx(tx,m1));
  assert.equal((await db.one('SELECT count(*)::int AS n FROM deletions WHERE render_id=$1',[m1.render_id])).n,0);
  // Seven days later nobody printed it: thrown away, and the file with it.
  await db.query('UPDATE channel_issues SET expires_at=1 WHERE id=$1',[r.id]);await service.expireIssues();
  const old=await service.issueStatus(r.id);assert.equal(old.printers.waiting,0);assert.equal(old.printers.stopped,150);
  assert.equal((await db.one('SELECT count(*)::int AS n FROM deletions WHERE render_id=$1',[m1.render_id])).n,1);
  assert.equal((await service.issueStatus(id)).printers.waiting,150);
  // After 90 days the history goes.
  await db.query('UPDATE channel_issues SET created_at=1 WHERE id=$1',[r.id]);await db.query('UPDATE messages SET created_at=1 WHERE issue_id=$1',[r.id]);
  await service.clean();await service.clean();
  assert.equal(await db.one('SELECT id FROM channel_issues WHERE id=$1',[r.id]),undefined);assert.ok(await db.one('SELECT id FROM channel_issues WHERE id=$1',[id]));
});

test('Channels: automatic printing works for issues too',async t=>{
  const {people,printer}=await setup(t,['anna']),{anna}=people,pa=await printer(anna),c=await channel(anna);await c.sub(anna);
  await anna.request(`/api/devices/${pa.id}/action`,{action:'auto_print',enabled:true});await pa.settle();const n=pa.printed.length;
  for(const i of [1,2,3])await anna.request(`/api/channels/${c.id}/issues`,web(i*10,`w${i}`),201);
  for(let i=0;i<8;i++)await pa.settle();
  assert.deepEqual(pa.printed.slice(n).map(x=>x.height),[10,20,30]);
  assert.equal((await anna.request(`/api/channels/${c.id}/issues`,web(10,'w1'))).duplicate,true);
});

test('Channels: only makers see and use the Redactie; anyone can subscribe',async t=>{
  const {db,base,runtime,people,befriend}=await plain(t,['anna','bram']),{anna,bram}=people;await befriend(anna,bram);
  const maker=(id,enabled)=>anna.request(`/api/admin/users/${id}/maker`,{enabled});
  // Everyone is an admin in this setup; that alone does not make anybody a maker.
  assert.equal((await anna.request('/api/snapshot')).maker,false);await anna.request('/api/channels',draft(),403);
  await maker(anna.id,true);assert.equal((await anna.request('/api/snapshot')).maker,true);
  const c=await channel(anna);await c.sub(bram);assert.equal((await bram.request('/api/snapshot')).channels.length,1);
  assert.deepEqual((await c.get()).candidates,[]);await anna.request(`/api/channels/${c.id}/editors`,{user_id:bram.id},403);
  await maker(bram.id,true);assert.deepEqual((await c.get()).candidates.map(f=>f.id),[bram.id]);
  await anna.request(`/api/channels/${c.id}/editors`,{user_id:bram.id});
  const {token}=await bram.request(`/api/channels/${c.id}/keys`,{label:'x'}),post=poster(base,token),slip=await png(pixels(20),20);
  await post('POST','?id=1',slip,201);
  // Switched off: out of the newsroom at once, keys included. The subscription stays.
  await maker(bram.id,false);await post('POST','?id=2',slip,403);await bram.request(`/api/channels/${c.id}`,undefined,403);await bram.request(`/api/channels/${c.id}/issues`,web(),403);
  const snap=await bram.request('/api/snapshot');assert.deepEqual(snap.newsroom,[]);assert.equal(snap.channels.length,1);
  assert.equal((await bram.request(`/api/channels/by-code/${c.code}`)).editor,false);
  // With a real list of admins: they are makers by name, and others cannot switch it on.
  runtime.config.everyoneAdmin=false;runtime.config.adminUsernames=['anna'];await db.query('UPDATE users SET channel_maker=FALSE');
  assert.equal((await anna.request('/api/snapshot')).maker,true);await bram.request(`/api/admin/users/${bram.id}/maker`,{enabled:true},403);
});

test('Admins are switched on by an admin; the first choice closes Beheer for everybody else',async t=>{
  const {db,base,people}=await plain(t,['anna','bram','cato']),{anna,bram,cato}=people;
  const sees=async who=>{const s=await who.request('/api/session'),snap=await who.request('/api/snapshot');assert.equal(s.admin,snap.admin);return s.admin;};
  const set=(who,whom,enabled,status=200)=>who.request(`/api/admin/users/${whom.id}/admin`,{enabled},status);
  // Nobody chosen yet: everyone gets in. Anna picks Bram, and stays in herself.
  assert.equal(await sees(cato),true);await set(anna,bram,true);
  assert.deepEqual([await sees(anna),await sees(bram),await sees(cato)],[true,true,false]);
  assert.deepEqual([(await bram.request('/api/snapshot')).maker,(await cato.request('/api/snapshot')).maker],[true,false]);
  for(const url of ['/api/admin','/api/admin/channels','/api/admin/tokens'])await cato.request(url,undefined,403);
  await set(cato,cato,true,403);await cato.request(`/api/admin/users/${cato.id}/maker`,{enabled:true},403);await cato.request('/api/admin/invites',{},403);
  // Not yourself, so one always stays. A command line key goes with its admin and cannot appoint anyone.
  await set(anna,anna,false,400);
  const {token}=await bram.request('/api/admin/tokens',{label:'cli'},201),cli=(url,body)=>fetch(base+url,{method:body?'POST':'GET',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:body&&JSON.stringify(body)}).then(r=>r.status);
  assert.equal(await cli('/api/admin'),200);assert.equal(await cli(`/api/admin/users/${cato.id}/admin`,{enabled:true}),403);
  await set(anna,bram,false);assert.equal(await sees(bram),false);assert.equal(await cli('/api/admin'),403);
  await set(anna,cato,true);assert.equal(await sees(cato),true);
  // Two admins who switch each other off at the same moment: one of them stays.
  const both=await Promise.allSettled([set(anna,cato,false),set(cato,anna,false)]);
  assert.equal(both.filter(r=>r.status==='fulfilled').length,1);assert.equal((await db.one('SELECT count(*)::int AS n FROM users WHERE is_admin')).n,1);
});
