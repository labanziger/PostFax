import express from 'express';
import {randomUUID,timingSafeEqual} from 'node:crypto';

// Upkeep rides on traffic: every printer poll and app refresh calls upkeep(), so nothing
// depends on an outside scheduler. The sweep (jobs past their deadline, printers silent
// for 150 s) runs at most every 10 s per instance; the heavier clean() every 10 minutes.
const SWEEP_EVERY_MS=10000,CLEAN_EVERY_MS=600000,UPKEEP_WAIT_MS=1500,LEASE_MS=60000;

export async function maintain(service,{clean=true}={}){
  const {db}=service,owner=randomUUID(),now=Date.now();
  // A short lease: a serverless instance frozen mid-run blocks upkeep for one minute at most.
  const lease=await db.one("INSERT INTO maintenance_leases(name,owner,expires) VALUES('main',$1,$2) ON CONFLICT(name) DO UPDATE SET owner=EXCLUDED.owner,expires=EXCLUDED.expires WHERE maintenance_leases.expires<$3 RETURNING owner",[owner,now+LEASE_MS,now]);
  if(!lease)return {ok:true,skipped:true};
  try{
    await db.tx(async tx=>{
      const active=await tx.rows("SELECT * FROM jobs WHERE state IN ('dispatched','accepted','printing') AND deadline<$1",[now]);
      for(const job of active)await service.stopBatch(tx,job,'terminal_event_timeout',true);
      const offline=await tx.rows('SELECT id FROM devices WHERE online=TRUE AND state_at<$1',[now-150000]);
      for(const device of offline){
        await tx.query('UPDATE devices SET online=FALSE,last_led=NULL WHERE id=$1',[device.id]);
        const jobs=await tx.rows("SELECT * FROM jobs WHERE device_id=$1 AND state IN ('dispatched','accepted','printing')",[device.id]);
        for(const job of jobs)await service.stopBatch(tx,job,'connection_lost',true);
      }
    });
    // Channel issues that stopped halfway, and ones nobody printed in time.
    try{await service.expireIssues();await service.deliverIssues();}
    catch(error){console.error('Abonnementen bezorgen mislukt:',error.code||error.name);}
    if(clean){
      await service.clean();
      await db.query("INSERT INTO maintenance_state(name,ran_at) VALUES('clean',$1) ON CONFLICT(name) DO UPDATE SET ran_at=EXCLUDED.ran_at",[Date.now()]);
    }
    await db.query("INSERT INTO maintenance_state(name,ran_at) VALUES('main',$1) ON CONFLICT(name) DO UPDATE SET ran_at=EXCLUDED.ran_at",[Date.now()]);
    return {ok:true,skipped:false,cleaned:clean};
  }finally{await db.query("DELETE FROM maintenance_leases WHERE name='main' AND owner=$1",[owner]);}
}

// Called from request handlers. Never fails the request and never holds it up for more
// than 1.5 s; a slow run finishes in the background (or on the next request).
export async function upkeep(service){
  const started=Date.now();
  if(started-(service.upkeepAt||0)<SWEEP_EVERY_MS)return;
  service.upkeepAt=started;
  const run=(async()=>{
    const last=await service.db.one("SELECT ran_at FROM maintenance_state WHERE name='clean'");
    return maintain(service,{clean:!last||started-Number(last.ran_at)>CLEAN_EVERY_MS});
  })().catch(error=>{console.error('Onderhoud mislukt:',error.code||error.name||error);});
  let timer;
  await Promise.race([run,new Promise(resolve=>{timer=setTimeout(resolve,UPKEEP_WAIT_MS);timer.unref?.();})]);
  clearTimeout(timer);
}
export function maintenanceRouter(service){
  const router=express.Router();
  router.post('/maintenance',async(req,res,next)=>{
    const supplied=Buffer.from(req.get('authorization')||''),expected=Buffer.from(`Bearer ${service.config.workerSecret}`);
    if(!service.config.workerSecret||supplied.length!==expected.length||!timingSafeEqual(supplied,expected))return res.status(401).json({error:'Niet geautoriseerd.',code:'MAINTENANCE_UNAUTHORIZED'});
    res.set('Cache-Control','no-store');
    try{res.json(await maintain(service));}catch(error){next(error);}
  });
  return router;
}
