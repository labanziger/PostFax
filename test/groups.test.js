import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {openDatabase} from '../src/db.js';
import {RasterStorage} from '../src/raster.js';
import {createServerlessRuntime} from '../src/serverless.js';
import {HttpsSlipSimulator} from '../src/https-simulator.js';

function client(base){let cookie='',csrf='';return async function request(url,body,expected=200){const response=await fetch(base+url,{method:body?'POST':'GET',headers:{'content-type':'application/json',...(cookie?{cookie}:{}),...(csrf?{'x-csrf-token':csrf}:{})},body:body?JSON.stringify(body):undefined});if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];const data=await response.json();if(data.csrf)csrf=data.csrf;assert.equal(response.status,expected,`${url}: ${JSON.stringify(data)}`);return data;};}
function bitmap(rows=96){const bytes=Buffer.alloc(rows*48);for(let y=0;y<rows;y+=8)bytes.fill(0xff,y*48,y*48+48);return {bitmap:bytes.toString('base64'),height:rows};}
async function setup(t,names){
  const dir=await mkdtemp(path.join(os.tmpdir(),'postfax-groups-')),db=await openDatabase({memory:true}),storage=new RasterStorage(dir);await storage.init();
  const runtime=await createServerlessRuntime({db,storage,production:false,serverless:true,transport:'https-poll',pilotMode:true,inviteRequired:false,enrollmentAllowlist:[],allowEnrollment:true,everyoneAdmin:true,adminUsernames:[],sessionSecret:'session-'.repeat(8),downloadSecret:'download-'.repeat(8),workerSecret:'worker-'.repeat(8),supabaseUrl:'https://example.supabase.co',supabaseSecretKey:'test-only'});
  const server=http.createServer(runtime.app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;runtime.config.publicUrl=base;
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await db.close();await rm(dir,{recursive:true,force:true});});
  const people={};
  for(const name of names){
    const request=client(base);await request('/api/session');
    const {user}=await request('/api/auth/register',{username:name,display_name:name,password:'test password'},201);
    people[name]={request,id:user.id};
  }
  let n=0;
  const printer=async person=>{const sim=new HttpsSlipSimulator(base,{id:`slip-0000000000${String(++n).padStart(2,'0')}`,secret:'a'.repeat(32)});await sim.session();await sim.settle();await person.request(`/api/devices/${sim.id}/adopt`,{});await sim.settle();return sim;};
  const befriend=async(x,y)=>{await x.request(`/api/friends/${y.id}/request`,{});await y.request(`/api/friends/${x.id}/accept`,{});};
  return {db,base,people,printer,befriend};
}
const groupOf=async(person,id)=>(await person.request('/api/snapshot')).groups.find(g=>g.id===id);

test('Groups: invite, join by link, and one slip reaches everyone, friends of each other or not',async t=>{
  const {db,people,printer,befriend}=await setup(t,['anna','bram','cato','daan']),{anna,bram,cato,daan}=people;
  await befriend(anna,bram);
  const pb=await printer(bram),pc=await printer(cato);
  await anna.request('/api/groups',{name:'  '},400);
  await anna.request('/api/groups',{name:'Huis',user_ids:[cato.id]},403); // not a friend: needs the link
  assert.equal((await db.one('SELECT count(*)::int AS n FROM friend_groups')).n,0,'a refused invite leaves no half-made group');
  const {id}=await anna.request('/api/groups',{name:'Huisgenoten',user_ids:[bram.id]});
  // An invitation is not membership: no mail, no link, and no sending yet.
  const slip={group_ids:[id],...bitmap()};
  await anna.request('/api/messages',slip,409);
  let g=await groupOf(bram,id);assert.equal(g.state,'invited');assert.equal(g.invited_by,'anna');assert.equal(g.code,undefined);
  await bram.request('/api/messages',slip,404);
  await bram.request(`/api/groups/${id}/accept`,{});
  // Cato and Daan know nobody here and join with the link.
  const {code}=await groupOf(anna,id);
  await cato.request(`/api/groups/${id}/accept`,{},404);
  assert.deepEqual((await cato.request(`/api/groups/join/${code}`)).members.map(m=>m.display_name).sort(),['anna','bram']);
  await cato.request(`/api/groups/join/${code}`,{});await cato.request(`/api/groups/join/${code}`,{});await daan.request(`/api/groups/join/${code}`,{});
  g=await groupOf(cato,id);assert.equal(g.members.length,4);assert.equal(g.state,'member');
  // Anna picks the group and Bram as well: he still gets one slip. Daan has no printer.
  const {results}=await anna.request('/api/messages',{recipient_ids:[bram.id],...slip},201);
  const of=person=>results.find(r=>r.recipient_id===person.id);
  assert.equal(results.length,3);assert.ok(of(bram).id&&of(cato).id);assert.equal(of(daan).no_printer,true);assert.equal(of(daan).id,undefined);
  // Cato's really prints, though Anna and Cato are not friends.
  const before=pc.printed.length;await pc.settle();assert.equal(pc.led,'solid');await pc.press('short');assert.equal(pc.printed.length,before+1);
  const sent=(await anna.request('/api/snapshot')).dispatch;
  assert.equal(sent.length,2);assert.equal(sent[0].send_id,sent[1].send_id);assert.ok(sent.every(m=>m.group_name==='Huisgenoten'));
  assert.equal(sent.find(m=>m.id===of(cato).id).state,'printed');assert.equal(sent.find(m=>m.id===of(bram).id).state,'pending');
  assert.equal((await bram.request('/api/snapshot')).devices[0].queue[0].group_name,'Huisgenoten');
  // Every member can answer the group. Outside it, strangers still cannot send.
  assert.equal((await cato.request('/api/messages',slip,201)).results.filter(r=>r.id).length,1);
  await cato.request('/api/messages',{recipient_ids:[bram.id],...bitmap()},403);
  // `only` repeats a send for the people it failed for.
  assert.deepEqual((await anna.request('/api/messages',{...slip,only:[cato.id]},201)).results.map(r=>r.recipient_id),[cato.id]);
  // Post that was already on its way survives the end of the group.
  await anna.request(`/api/groups/${id}/delete`,{});
  const count=pb.printed.length;await pb.settle();await pb.press('short');assert.equal(pb.printed.length,count+1);
  await anna.request('/api/messages',slip,404);
  assert.ok((await anna.request('/api/snapshot')).dispatch.every(m=>m.group_name==='Huisgenoten'));
});

test('Groups: only the one who runs it manages it; leaving hands it over; a block also counts in a group',async t=>{
  const {db,people,printer,befriend}=await setup(t,['anna','bram','cato']),{anna,bram,cato}=people;
  await befriend(anna,bram);await printer(anna);await printer(bram);await printer(cato);
  const {id}=await anna.request('/api/groups',{name:'Club'}),old=(await groupOf(anna,id)).code;
  await bram.request(`/api/groups/join/${old}`,{});await cato.request(`/api/groups/join/${old}`,{});
  for(const [path,body] of [['rename',{name:'Van mij'}],['link',{}],['delete',{}],['remove',{user_id:cato.id}]])await bram.request(`/api/groups/${id}/${path}`,body,403);
  await anna.request(`/api/groups/${id}/rename`,{name:'Vrijdagclub'});assert.equal((await groupOf(bram,id)).name,'Vrijdagclub');
  // Removing someone also ends the old link, or they would walk straight back in.
  await anna.request(`/api/groups/${id}/remove`,{user_id:cato.id});
  await cato.request('/api/messages',{group_ids:[id],...bitmap()},404);
  await cato.request(`/api/groups/join/${old}`,{},404);
  await cato.request(`/api/groups/join/${(await groupOf(anna,id)).code}`,{});
  // Bram and Cato: a block stops post between them, waiting post included, and nothing else.
  await bram.request('/api/messages',{group_ids:[id],...bitmap()},201);
  await cato.request(`/api/friends/${bram.id}/block`,{});
  assert.equal((await db.one('SELECT state FROM messages WHERE sender_id=$1 AND recipient_id=$2',[bram.id,cato.id])).state,'discarded');
  assert.deepEqual((await bram.request('/api/messages',{group_ids:[id],...bitmap()},201)).results.map(r=>r.recipient_id),[anna.id]);
  // The owner leaves: the longest member takes over. The last one out ends the group.
  await anna.request(`/api/groups/${id}/leave`,{});assert.equal((await groupOf(bram,id)).owner_id,bram.id);
  await bram.request(`/api/groups/${id}/leave`,{});await cato.request(`/api/groups/${id}/leave`,{});
  assert.equal((await db.one('SELECT count(*)::int AS n FROM friend_groups')).n,0);
  assert.equal((await db.one('SELECT count(*)::int AS n FROM friend_group_members')).n,0);
});

test('No daily, paper or per-minute limit on sending, and no maximum number of recipients',async t=>{
  const {db,people,printer,befriend}=await setup(t,['anna','bram']),{anna,bram}=people;
  await befriend(anna,bram);await printer(bram);
  // 50 slips of 20 cm: more than the old limits of 30 slips, 10 m of paper and 30 a minute.
  for(let i=0;i<50;i++)await anna.request('/api/messages',{recipient_id:bram.id,...bitmap(1600)},201);
  // A group of 25, all with a printer.
  const {id}=await anna.request('/api/groups',{name:'Iedereen'}),t0=Date.now();
  for(let i=0;i<25;i++){
    await db.query("INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES($1,$2,$2,'x',$3)",[`u${i}`,`lid${i}`,t0]);
    await db.query('INSERT INTO devices(id,owner_id,created_at) VALUES($1,$2,$3)',[`slip-ffffffffff${String(i).padStart(2,'0')}`,`u${i}`,t0]);
    await db.query("INSERT INTO friend_group_members(group_id,user_id,state,created_at) VALUES($1,$2,'member',$3)",[id,`u${i}`,t0]);
  }
  const {results}=await anna.request('/api/messages',{group_ids:[id],...bitmap()},201);
  assert.equal(results.filter(r=>r.id).length,25);
});
