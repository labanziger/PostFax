import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../src/db.js';
import {databaseConfigFromEnv} from '../src/database-config.js';
import {SupabaseStorage} from '../src/supabase-storage.js';

const env=parseEnv(await readFile('data/vercel-production.env','utf8'));
const base=new URL(env.PUBLIC_URL).origin,checks={};
const request=(url,options={})=>fetch(base+url,{...options,signal:AbortSignal.timeout(60000),redirect:'error'});
let db,probe;
const storage=new SupabaseStorage({supabaseUrl:env.SUPABASE_URL,supabaseSecretKey:env.SUPABASE_SECRET_KEY,storageBucket:env.SUPABASE_STORAGE_BUCKET});
try{
  const health=await request('/health');assert.equal(health.status,200);checks.health=await health.json();
  assert.equal(checks.health.database,true);assert.equal(checks.health.storage,true);assert.equal(checks.health.transport,'https-poll');
  const session=await request('/api/session'),cookie=session.headers.get('set-cookie')||'',browser=await session.json();
  assert.equal(session.status,200);assert.ok(browser.csrf);assert.match(cookie,/HttpOnly/i);assert.match(cookie,/Secure/i);assert.match(cookie,/SameSite=Lax/i);
  checks.secureBrowserSession=true;
  assert.equal((await request('/api/auth/register',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,403);checks.csrfEnforced=true;
  assert.equal((await request('/api/device/v1/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({v:1,device_id:'slip-000000000000',secret:'0'.repeat(32),boot_id:'0'.repeat(32)})})).status,403);checks.unknownDeviceRejected=true;
  assert.equal((await request('/api/internal/maintenance',{method:'POST'})).status,401);checks.maintenanceAuthentication=true;
  assert.equal((await request('/api/internal/maintenance',{method:'POST',headers:{authorization:`Bearer ${env.WORKER_SECRET}`}})).status,200);checks.authorizedMaintenance=true;
  await storage.init();probe=randomUUID();const bytes=Buffer.from('PostFax private cloud verification '+probe);
  await storage.upload(probe,'bin',bytes);assert.deepEqual(await storage.get(probe),bytes);checks.privateStorageByteExact=true;
  const publicObject=await fetch(`${storage.origin}/storage/v1/object/public/${storage.bucket}/${storage.object(probe,'bin')}`,{signal:AbortSignal.timeout(20000),redirect:'error'});
  assert.ok(!publicObject.ok);checks.anonymousObjectDenied=true;
  await storage.delete(probe);await assert.rejects(storage.get(probe));probe=null;checks.probeDeletion=true;
  db=await openDatabase({...databaseConfigFromEnv(env),serverless:true,initializeDatabase:false});
  checks.migrations=(await db.rows('SELECT id FROM schema_migrations ORDER BY id')).map(row=>row.id);
  checks.scheduler=(await db.rows("SELECT jobname,active,schedule FROM cron.job WHERE jobname IN ('postfax-maintenance','postfax-cron-log-retention') ORDER BY jobname"));
  assert.equal(checks.scheduler.length,2);assert.ok(checks.scheduler.every(job=>job.active));
  // Make routine maintenance due, then prove Cron reaches the authenticated
  // Vercel endpoint itself rather than relying on the manual probe above.
  const scheduledAfter=Date.now();
  await db.query("UPDATE maintenance_state SET ran_at=0 WHERE name='main'");
  for(let i=0;i<24;i++){
    await new Promise(resolve=>setTimeout(resolve,2000));
    const observed=await db.one("SELECT ran_at FROM maintenance_state WHERE name='main'");
    if(Number(observed?.ran_at)>=scheduledAfter){checks.schedulerInvokedEndpoint=true;break;}
  }
  assert.equal(checks.schedulerInvokedEndpoint,true);
  const maintenance=await db.one("SELECT ran_at FROM maintenance_state WHERE name='main'");assert.ok(Date.now()-Number(maintenance.ran_at)<120000);checks.maintenanceRecent=true;
  checks.accounts=Number((await db.one('SELECT count(*) AS n FROM users')).n);
  checks.enrolledDevices=Number((await db.one('SELECT count(*) AS n FROM devices')).n);
  checks.checkedAt=new Date().toISOString();await mkdir('data',{recursive:true});await writeFile('data/cloud-verification.json',JSON.stringify(checks,null,2)+'\n');
  console.log(JSON.stringify(checks,null,2));
}catch(error){console.error('Cloud verification failed:',error.code||error.name);process.exitCode=1;}
finally{if(probe)await storage.delete(probe).catch(()=>{});if(db)await db.close();}
