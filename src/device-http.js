import express from 'express';
import {z} from 'zod';
import {randomBytes} from 'node:crypto';
import {hash, passwordHash, passwordMatches, requireThat, AppError} from './security.js';
import {durableLimiter} from './rate-limit.js';
import {upkeep} from './maintenance.js';
import {ledDeclared} from './service.js';

const hex=z.string().regex(/^[a-f0-9]{32}$/),deviceId=z.string().regex(/^slip-[a-f0-9]{12}$/);
// Event types this server acts on. Any other well-formed type is acknowledged and logged
// once, so newer firmware never gets a whole poll refused for one event it adds.
export const KNOWN_EVENTS=['button','ack','job','ota'];
const eventSchema=z.object({v:z.literal(1),type:z.string().regex(/^[a-z][a-z0-9_]{0,23}$/),seq:z.number().int().safe().positive(),uptime_ms:z.number().int().safe().nonnegative(),ts:z.number().int().safe().optional(),boot_id:hex.optional()}).passthrough();
export const sessionSchema=z.object({v:z.literal(1),device_id:deviceId,secret:hex,boot_id:hex}).passthrough();
// Device log lines (firmware 0.3+): plain strings or {m, l: i|w|e, t: epoch ms}.
const logLine=z.union([z.string().max(400),z.object({m:z.string().max(400),l:z.enum(['i','w','e']).optional(),t:z.number().int().safe().optional()}).passthrough()]);
// Unknown fields are tolerated so newer firmware never locks itself out of an older server.
export const exchangeSchema=z.object({v:z.literal(1),boot_id:hex,request_id:hex,state:z.object({v:z.literal(1),device_id:deviceId,uptime_ms:z.number().int().safe().nonnegative(),printer:z.enum(['idle','busy']),paper:z.enum(['ok','near_end','out','unknown'])}).passthrough(),events:z.array(eventSchema).max(8),logs:z.array(logLine).max(60).optional()}).passthrough();
const levels={i:'info',w:'warn',e:'error'};

export class DeviceHttpService {
  constructor(service){this.service=service;this.db=service.db;this.config=service.config;}
  async session(input){
    const data=sessionSchema.parse(input),now=Date.now(),token=randomBytes(32).toString('base64url');
    const candidate=await passwordHash(data.secret);
    try{
      await this.db.tx(async tx=>{
        let device=await tx.one('SELECT * FROM devices WHERE id=$1',[data.device_id]);
        // Open enrollment: any Slip printer may connect. Trust on first use; a changed
        // key (factory reset) is accepted and logged instead of locking the printer out.
        if(device?.credential_hash && !(await passwordMatches(data.secret,device.credential_hash))){
          await tx.query('DELETE FROM device_http_sessions WHERE device_id=$1',[device.id]);
          await tx.query('UPDATE devices SET credential_hash=$2,credential_reset_until=0 WHERE id=$1',[device.id,candidate]);
          this.service.log(device.id,'warn','Nieuwe device-sleutel geaccepteerd (factory reset?).');
        }else if(device && !device.credential_hash){
          await tx.query('UPDATE devices SET credential_hash=$2,credential_reset_until=0 WHERE id=$1',[device.id,candidate]);
        }else if(!device){
          requireThat(this.config.allowEnrollment!==false,403,'Nieuwe printers zijn gesloten.');
          await tx.query('INSERT INTO devices(id,credential_hash,created_at) VALUES($1,$2,$3)',[data.device_id,candidate,now]);
          device=await tx.one('SELECT * FROM devices WHERE id=$1',[data.device_id]);
          this.service.log(device.id,'info','Nieuwe printer aangemeld.');
        }
        if(device.http_boot_id!==data.boot_id){
          requireThat(!(await tx.one('SELECT boot_id FROM device_retired_boots WHERE device_id=$1 AND boot_id=$2',[device.id,data.boot_id])),403,'Deze boot is al vervangen.');
          if(device.http_boot_id)await tx.query('INSERT INTO device_retired_boots(device_id,boot_id,retired_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[device.id,device.http_boot_id,now]);
          const active=await tx.rows("SELECT * FROM jobs WHERE device_id=$1 AND state IN ('dispatched','accepted','printing')",[device.id]);
          for(const job of active)await this.service.stopBatch(tx,job,'device_rebooted',true);
          // A reboot between two jobs also revokes the remainder of an old batch.
          const remaining=await tx.rows("SELECT * FROM jobs WHERE device_id=$1 AND state='authorized'",[device.id]);
          for(const job of remaining){
            await tx.query("UPDATE jobs SET state='cancelled',error='device_rebooted' WHERE id=$1",[job.id]);
            await tx.query("UPDATE messages SET state='pending',error=NULL WHERE id=$1 AND state='authorized' AND kind='personal'",[job.message_id]);
            await tx.query("UPDATE messages SET state='discarded',error='device_rebooted' WHERE id=$1 AND state='authorized' AND kind<>'personal'",[job.message_id]);
            await tx.query("UPDATE batches SET state='stopped' WHERE id=$1",[job.batch_id]);
            await tx.query("UPDATE commands SET state='cancelled',error='device_rebooted' WHERE job_id=$1 AND state IN ('queued','sending')",[job.id]);
          }
          await tx.query('DELETE FROM device_http_sessions WHERE device_id=$1',[device.id]);
          // An unclaimed printer prints a fresh claim slip after every power-up.
          await tx.query('UPDATE devices SET http_boot_id=$2,connected_at=$3,state_at=0,online=FALSE,last_uptime=0,boot_epoch=boot_epoch+1,last_led=NULL,claim_issued_at=CASE WHEN owner_id IS NULL THEN 0 ELSE claim_issued_at END WHERE id=$1',[device.id,data.boot_id,now]);
          this.service.log(device.id,'info',`Verbonden met de cloud (nieuwe opstart ${data.boot_id.slice(0,6)}).`);
        }
        await tx.query('INSERT INTO device_http_sessions(token_hash,device_id,boot_id,expires,created_at) VALUES($1,$2,$3,$4,$5)',[hash(token),device.id,data.boot_id,now+3600000,now]);
      });
    }catch(error){
      if(error instanceof AppError)this.service.log(data.device_id,'error',`Aanmelden geweigerd: ${error.message}`);
      throw error;
    }finally{await this.service.flushLogs();}
    return {v:1,token,expires_at:now+3600000,server_time_ms:now,next_poll_ms:this.config.pollMs??15000};
  }
  async authenticate(token,bootId){
    requireThat(typeof token==='string' && /^[A-Za-z0-9_-]{43}$/.test(token),401,'Ongeldige device-sessie.');
    const session=await this.db.one('SELECT s.* FROM device_http_sessions s JOIN devices d ON d.id=s.device_id WHERE s.token_hash=$1 AND s.expires>$2 AND d.http_boot_id=s.boot_id AND d.credential_hash IS NOT NULL',[hash(token),Date.now()]);
    requireThat(session,401,'Device-sessie verlopen.');
    requireThat(session.boot_id===bootId,403,'Device-boot gewijzigd.');
    return session;
  }
  async exchange(token,input){
    const data=exchangeSchema.parse(input),session=await this.authenticate(token,data.boot_id),id=session.device_id;
    requireThat(data.state.device_id===id,403,'Device-identiteit verschilt.');
    try{
      const request=await this.db.tx(async tx=>{
        // Bind authorization and mutation to the same current boot, even if a reboot races this request.
        const device=await tx.one('SELECT http_boot_id FROM devices WHERE id=$1',[id]);
        requireThat(device?.http_boot_id===data.boot_id,403,'Device-boot gewijzigd.');
        return tx.one('INSERT INTO device_http_requests(device_id,boot_id,request_id,created_at) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING request_id',[id,data.boot_id,data.request_id,Date.now()]);
      });
      if(request)for(const line of data.logs||[]){
        if(typeof line==='string')this.service.log(id,'info',line,'device');
        else this.service.log(id,levels[line.l]||'info',line.m,'device',line.t&&line.t>1700000000000?line.t:Date.now());
      }
      const acknowledged=[];
      // receive() checks the boot again inside its own serialized transaction.
      await this.service.receive(id,'state',data.state,false,{httpBootId:data.boot_id});
      await this.service.receive(id,'status',{v:1,online:true},false,{httpBootId:data.boot_id});
      for(const event of data.events){
        const origin=event.boot_id||data.boot_id,now=Date.now();
        const oldBoot=origin!==data.boot_id;
        const staleButton=event.type==='button' && (oldBoot || event.queued!==false || event.age_ms!==0 || !Number.isSafeInteger(event.ts) || event.ts<now-10000 || event.ts>now+5000);
        const oldNonterminal=oldBoot && !(event.type==='job' && ['printed','failed'].includes(event.status)) && !(event.type==='ota'&&['success','rolled_back','failed'].includes(event.status));
        const eventKey=hash(`https:${id}:${origin}:${event.seq}`);
        if(!KNOWN_EVENTS.includes(event.type)){
          const fresh=await this.db.one('INSERT INTO events(event_key,device_id,type,seq,boot_epoch,received_at) SELECT $1,id,$2,$3,boot_epoch,$4 FROM devices WHERE id=$5 ON CONFLICT DO NOTHING RETURNING event_key',[eventKey,event.type,event.seq,now,id]);
          if(fresh)this.service.log(id,'info',`Onbekend event "${event.type}" van nieuwere firmware genegeerd.`);
        }else if(staleButton||oldNonterminal){
          const fresh=await this.db.one('INSERT INTO events(event_key,device_id,type,seq,boot_epoch,received_at) SELECT $1,id,$2,$3,boot_epoch,$4 FROM devices WHERE id=$5 ON CONFLICT DO NOTHING RETURNING event_key',[eventKey,event.type,event.seq,now,id]);
          if(fresh && event.type==='button')this.service.log(id,'info',`Oude knopdruk (${event.press||'?'}) genegeerd: ${event.queued?'tijdens offline':'te laat aangekomen of klok onjuist'}.`);
        }else await this.service.receive(id,'event',event,false,{httpBootId:data.boot_id,eventKey});
        acknowledged.push({boot_id:origin,seq:event.seq});
      }
      // After the events, so a rollback reported in this poll wins.
      await this.service.confirmOta(id,data.state);
      if(request)await this.service.issueClaim(id,'auto');
      const commands=request?(await this.service.dispatchCandidates(id,data.boot_id)).map(command=>command.payload):[];
      // Best-effort immediate deletion; durable delete records remain on failure.
      await this.service.flushDeletions();
      // Poll faster while something is happening on this printer.
      const busy=commands.length>0 || !!(await this.db.one("SELECT id FROM jobs WHERE device_id=$1 AND state IN ('authorized','dispatched','accepted','printing') UNION ALL SELECT id FROM ota_deployments WHERE device_id=$1 AND state NOT IN ('success','rolled_back','failed','uncertain') LIMIT 1",[id]));
      // Someone is watching this printer (pfx watch): poll every 2 s so logs show up live.
      const device=await this.db.one('SELECT * FROM devices WHERE id=$1',[id]);
      const reply={v:1,acknowledged_events:acknowledged,commands,next_poll_ms:Number(device.watch_until||0)>Date.now()?2000:busy?3000:(this.config.pollMs??15000)};
      // Printers with the `led_state` capability get the LED they should show, every poll.
      if(ledDeclared(device))reply.desired={led:await this.service.declaredLed(device)};
      reply.server_time_ms=Date.now();
      return reply;
    }finally{await this.service.flushLogs();}
  }
}

export function deviceHttpRouter(service){
  const router=express.Router(),devices=new DeviceHttpService(service);
  router.use((req,res,next)=>{res.set('Cache-Control','no-store');next();});
  router.post('/session',express.json({limit:4096}),durableLimiter(service.db,'device-session',12),async(req,res,next)=>{try{res.json(await devices.session(req.body));}catch(error){next(error);}});
  router.post('/exchange',express.json({limit:65536}),durableLimiter(service.db,'device-exchange',120,60000,req=>String(req.body?.state?.device_id||'').slice(0,20)),async(req,res,next)=>{
    try{const match=/^Bearer ([A-Za-z0-9_-]+)$/.exec(req.get('authorization')||''),reply=await devices.exchange(match?.[1],req.body);await upkeep(service);res.json(reply);}catch(error){next(error);}
  });
  router.use((error,req,res,next)=>{
    if(error instanceof z.ZodError){
      const id=/^slip-[a-f0-9]{12}$/.test(req.body?.device_id||req.body?.state?.device_id||'')?(req.body.device_id||req.body.state.device_id):null;
      if(id)service.log(id,'error',`Ongeldig device-bericht: ${error.issues[0]?.path?.join('.')} ${error.issues[0]?.message}`);
      return service.flushLogs().finally(()=>res.status(400).json({error:'Ongeldig device-bericht.',code:'INVALID_DEVICE_MESSAGE'}));
    }
    if(error instanceof AppError)return res.status(error.status).json({error:error.message,code:error.status===401?'DEVICE_SESSION_EXPIRED':error.status===403?'DEVICE_FORBIDDEN':'DEVICE_ERROR'});
    next(error);
  });
  return router;
}
