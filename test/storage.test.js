import test from 'node:test';
import assert from 'node:assert/strict';
import {SupabaseStorage} from '../src/supabase-storage.js';
import {calibrationRaster} from '../src/raster.js';
import {encryptBackup,decryptBackup} from '../scripts/database-backup.js';
import {randomBytes} from 'node:crypto';
import {consumeLimit} from '../src/rate-limit.js';
import {openDatabase} from '../src/db.js';

test('Private Storage adapter preserves raster bytes, PNG, firmware and deletion',async()=>{
  const objects=new Map();let isPublic=false,fail=false;
  const storage=new SupabaseStorage({supabaseUrl:'https://test.supabase.co',supabaseSecretKey:'sb_secret_test-only'},{fetchImpl:async(url,options)=>{
    assert.equal(options.headers.apikey,'sb_secret_test-only');assert.equal(options.headers.authorization,undefined);assert.equal(new URL(url).search,'');
    if(fail)return new Response('{}',{status:503});
    const path=new URL(url).pathname.replace('/storage/v1','');
    if(path.startsWith('/bucket/'))return Response.json({public:isPublic});
    if(path==='/object/postfax-private'&&options.method==='DELETE'){for(const name of JSON.parse(options.body).prefixes)objects.delete(name);return Response.json([]);}
    if(options.method==='POST'&&path.startsWith('/object/postfax-private/')){objects.set(path.replace('/object/postfax-private/',''),Buffer.from(options.body));return Response.json({});}
    if(path.startsWith('/object/authenticated/postfax-private/')){const bytes=objects.get(path.replace('/object/authenticated/postfax-private/',''));return bytes?new Response(bytes):new Response('{}',{status:404});}
    throw new Error('Unexpected mocked storage request');
  }});
  await storage.init();const raw=calibrationRaster(96),item=await storage.put(raw);
  assert.deepEqual(await storage.get(item.id),raw.bytes);assert.equal((await storage.get(item.id,'png')).subarray(1,4).toString(),'PNG');
  await storage.putFirmware(item.id,Buffer.from([0xe9,1,2,3]));assert.deepEqual(await storage.getFirmware(item.id),Buffer.from([0xe9,1,2,3]));
  await storage.delete(item.id);await assert.rejects(storage.get(item.id),error=>error.status===404);
  isPublic=true;await assert.rejects(storage.init(),error=>error.status===503);
  isPublic=false;fail=true;await assert.rejects(storage.health(),error=>error.status===503);
});
test('Encrypted backup roundtrips and rejects tampering or incorrect restore key',()=>{
  const key=randomBytes(32),snapshot={version:1,tables:{users:[{id:'one',password_hash:'hashed-not-a-real-password'}]},objects:[]};
  const archive=encryptBackup(snapshot,key);assert.ok(!archive.includes(Buffer.from('password_hash')));assert.deepEqual(decryptBackup(archive,key),snapshot);
  assert.throws(()=>decryptBackup(archive,randomBytes(32)));const broken=Buffer.from(archive);broken[broken.length-1]^=1;assert.throws(()=>decryptBackup(broken,key));
});
test('Rate limits remain atomic across concurrent consumers',async t=>{
  const db=await openDatabase({memory:true});t.after(()=>db.close());
  const results=await Promise.all([consumeLimit(db,'shared',2,60000),consumeLimit(db,'shared',2,60000),consumeLimit(db,'shared',2,60000)]);
  assert.equal(results.filter(result=>result.allowed).length,2);assert.ok(results[2].retryAfter>0);
});
