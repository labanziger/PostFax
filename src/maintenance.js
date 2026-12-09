import express from 'express';
import {randomUUID,timingSafeEqual} from 'node:crypto';

export async function maintain(service){
  const {db}=service,owner=randomUUID(),now=Date.now();
  const lease=await db.one("INSERT INTO maintenance_leases(name,owner,expires) VALUES('main',$1,$2) ON CONFLICT(name) DO UPDATE SET owner=EXCLUDED.owner,expires=EXCLUDED.expires WHERE maintenance_leases.expires<$3 RETURNING owner",[owner,now+240000,now]);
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
    await service.clean();
    await db.query("INSERT INTO maintenance_state(name,ran_at) VALUES('main',$1) ON CONFLICT(name) DO UPDATE SET ran_at=EXCLUDED.ran_at",[Date.now()]);
    return {ok:true,skipped:false};
  }finally{await db.query("DELETE FROM maintenance_leases WHERE name='main' AND owner=$1",[owner]);}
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
