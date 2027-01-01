// A whole PostFax on a free port, with people, simulated printers and friendships.
import assert from 'node:assert/strict';
import http from 'node:http';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {openDatabase} from '../src/db.js';
import {RasterStorage} from '../src/raster.js';
import {createServerlessRuntime} from '../src/serverless.js';
import {HttpsSlipSimulator} from '../src/https-simulator.js';

// TEST_DATABASE_URL runs the same tests on a real PostgreSQL, with one connection like the
// live site: a query outside the running transaction then hangs instead of passing.
const database=()=>process.env.TEST_DATABASE_URL?{databaseUrl:process.env.TEST_DATABASE_URL,databaseSchema:`test_${randomBytes(6).toString('hex')}`,serverless:true}:{memory:true};
function client(base){let cookie='',csrf='';return async function request(url,body,expected=200){const response=await fetch(base+url,{method:body?'POST':'GET',headers:{'content-type':'application/json',...(cookie?{cookie}:{}),...(csrf?{'x-csrf-token':csrf}:{})},body:body?JSON.stringify(body):undefined});if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];const data=await response.json();if(data.csrf)csrf=data.csrf;assert.equal(response.status,expected,`${url}: ${JSON.stringify(data)}`);return data;};}
export function bitmap(rows=96){const bytes=Buffer.alloc(rows*48);for(let y=0;y<rows;y+=8)bytes.fill(0xff,y*48,y*48+48);return {bitmap:bytes.toString('base64'),height:rows};}
export async function setup(t,names){
  const dir=await mkdtemp(path.join(os.tmpdir(),'postfax-groups-')),db=await openDatabase(database()),storage=new RasterStorage(dir);await storage.init();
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
  return {db,base,runtime,storage,people,printer,befriend};
}
