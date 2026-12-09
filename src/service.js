import { randomUUID } from 'node:crypto';
import { passwordHash, passwordMatches, deviceIdPattern, credentialPattern, secret, hash, signature, requireThat } from './security.js';
import { printerProfile as p, estimatedLength, validateBitmap } from './profile.js';
import { renderComposition, renderClaim } from './raster.js';

const now = () => Date.now();
const activeStates = ['dispatched','accepted','printing','uncertain'];
export const deviceAvailable = d => d?.online && Number(d.state_at)>=Number(d.connected_at) && now()-Number(d.state_at)<150000;
export const deviceReady = d => deviceAvailable(d) && d.state.printer === 'idle' && d.state.paper !== 'out';
const pair = (a,b) => [a,b].sort();

export class PostFaxService {
  constructor(db,storage,config){this.db=db;this.storage=storage;this.config=config;}
  async audit(tx,actor,action,target){await tx.query('INSERT INTO audit(actor,action,target,created_at) VALUES($1,$2,$3,$4)',[actor,action,target,now()]);}
  async notify(tx,user,kind){if(user)await tx.query('INSERT INTO notifications(id,user_id,kind,created_at) VALUES($1,$2,$3,$4)',[randomUUID(),user,kind,now()]);}
  async enroll(id,password) {
    requireThat(deviceIdPattern.test(id) && credentialPattern.test(password),403,'Ongeldige device-identiteit.');
    const candidateHash=await passwordHash(password);
    return this.db.tx(async tx=>{
      const device=await tx.one('SELECT * FROM devices WHERE id=$1',[id]);
      if(device?.credential_hash) requireThat(await passwordMatches(password,device.credential_hash),403,'Device-authenticatie geweigerd.');
      else if(device) {
        requireThat(Number(device.credential_reset_until)>now(),403,'Credential-resetvenster verlopen.');
        await tx.query('UPDATE devices SET credential_hash=$2,credential_reset_until=0 WHERE id=$1',[id,candidateHash]);
      } else {
        requireThat(this.config.allowEnrollment && (!this.config.enrollmentAllowlist.length || this.config.enrollmentAllowlist.includes(id)),403,'Enrollment gesloten.');
        await tx.query('INSERT INTO devices(id,credential_hash,created_at) VALUES($1,$2,$3)',[id,candidateHash,now()]);
        await this.audit(tx,id,'device_enrolled',id);
      }
      await tx.query('UPDATE devices SET connected_at=$2,online=FALSE,state_at=0,last_led=NULL WHERE id=$1',[id,now()]);
      return true;
    });
  }
  async addCommand(tx,deviceId,type,fields={},jobId=null) {
    const id=randomUUID(), payload={v:1,id,type,...fields};
    requireThat(Buffer.byteLength(JSON.stringify(payload))<3500,400,'MQTT-commando te groot.');
    await tx.query('INSERT INTO commands(id,device_id,job_id,type,payload,created_at) VALUES($1,$2,$3,$4,$5,$6)',[id,deviceId,jobId,type,JSON.stringify(payload),now()]);
    return id;
  }
  async led(tx,id,pulse=false) {
    const d=await tx.one('SELECT * FROM devices WHERE id=$1',[id]);
    if(!d)return;
    const count=await tx.one("SELECT count(*)::int AS n FROM messages WHERE device_id=$1 AND kind='personal' AND state NOT IN ('printed','discarded')",[id]);
    const printing=await tx.one("SELECT id FROM jobs WHERE device_id=$1 AND state IN ('dispatched','accepted','printing') LIMIT 1",[id]);
    const effect=printing?'breathe':count.n?'solid':'off';
    await tx.query('UPDATE devices SET desired_led=$2 WHERE id=$1',[id,effect]);
    if(deviceAvailable(d) && d.last_led!==effect){
      await this.addCommand(tx,id,'led',{effect,color:'#00CC66',brightness:200,period_ms:2000,duration_ms:0});
      // Deduplicate intents; worker clears last_led if delivery fails.
      await tx.query('UPDATE devices SET last_led=$2 WHERE id=$1',[id,effect]);
    }
    if(pulse && deviceAvailable(d))await this.addCommand(tx,id,'led',{effect:'pulse',color:'#00CC66',brightness:200,period_ms:1200,duration_ms:2400});
  }
  async createRender(user,blocks) {
    const rendered=await renderComposition(blocks,user.username), item=await this.storage.put(rendered);
    try {await this.db.query('INSERT INTO renders(id,user_id,height,digest,created_at,expires) VALUES($1,$2,$3,$4,$5,$6)',[item.id,user.id,item.height,item.digest,now(),now()+3600000]);}
    catch(e){await this.storage.delete(item.id);throw e;}
    return {...item,preview_url:`/api/renders/${item.id}/preview`};
  }
  async send(userId,recipientId,renderId) {
    return this.db.tx(async tx=>{
      requireThat(userId!==recipientId,400,'Stuur post naar een vriend.');
      const [a,b]=pair(userId,recipientId);
      const relation=await tx.one("SELECT * FROM relationships WHERE a=$1 AND b=$2 AND state='accepted'",[a,b]);
      requireThat(relation,403,'Alleen geaccepteerde vrienden kunnen elkaar post sturen.');
      const device=await tx.one('SELECT * FROM devices WHERE owner_id=$1 AND designated=TRUE',[recipientId]);
      requireThat(device,409,'Deze vriend heeft nog geen ontvangende printer.');
      const render=await tx.one("SELECT * FROM renders WHERE id=$1 AND user_id=$2 AND purpose='personal' AND expires>$3",[renderId,userId,now()]);
      requireThat(render,400,'Voorbeeld verlopen. Maak een nieuw afdrukvoorbeeld.');
      requireThat(!(await tx.one('SELECT id FROM messages WHERE render_id=$1',[renderId])),409,'Deze afdruk is al verzonden.');
      validateBitmap(p.bitmap_width_px,render.height,await this.storage.get(render.id));
      const quota=await tx.one("SELECT count(*)::int AS n,coalesce(sum(height),0)::bigint AS rows FROM messages WHERE sender_id=$1 AND created_at>$2",[userId,now()-86400000]);
      const deviceQuota=await tx.one("SELECT count(*)::int AS n,coalesce(sum(height),0)::bigint AS rows FROM messages WHERE device_id=$1 AND kind='personal' AND created_at>$2",[device.id,now()-86400000]);
      requireThat(quota.n<this.config.dailyMessageLimit && Number(quota.rows)/p.rows_per_mm+quota.n*p.paper_feed_reserve_mm+estimatedLength(render.height)<=this.config.dailyPaperMm,429,'Je dagelijkse post- of papierlimiet is bereikt.');
      requireThat(Number(deviceQuota.rows)/p.rows_per_mm+deviceQuota.n*p.paper_feed_reserve_mm+estimatedLength(render.height)<=this.config.dailyPaperMm,429,'De dagelijkse papierlimiet van de ontvanger is bereikt.');
      const id=randomUUID();
      await tx.query("INSERT INTO messages(id,sender_id,recipient_id,device_id,render_id,state,height,created_at) VALUES($1,$2,$3,$4,$5,'pending',$6,$7)",[id,userId,recipientId,device.id,render.id,render.height,now()]);
      await tx.query('UPDATE renders SET expires=$2 WHERE id=$1',[render.id,0]);
      await this.led(tx,device.id,true);
      await this.notify(tx,recipientId,'mail_waiting');
      return {id,state:'pending'};
    });
  }
  async relationship(userId,target,action) {
    requireThat(userId!==target,400,'Kies een ander account.');
    return this.db.tx(async tx=>{
      requireThat(await tx.one('SELECT id FROM users WHERE id=$1',[target]),404,'Gebruiker niet gevonden.');
      const [a,b]=pair(userId,target), existing=await tx.one('SELECT * FROM relationships WHERE a=$1 AND b=$2',[a,b]);
      if(action==='request') {
        requireThat(!existing || existing.state==='declined',409,'Er is al een verzoek, vriendschap of blokkade.');
        await tx.query("INSERT INTO relationships(a,b,requester,state,updated_at) VALUES($1,$2,$3,'pending',$4) ON CONFLICT(a,b) DO UPDATE SET requester=$3,state='pending',blocked_by=NULL,updated_at=$4",[a,b,userId,now()]);
        await this.notify(tx,target,'friend_request');
      } else if(action==='accept' || action==='decline') {
        requireThat(existing?.state==='pending' && existing.requester!==userId,403,'Geen inkomend verzoek.');
        await tx.query('UPDATE relationships SET state=$3,updated_at=$4 WHERE a=$1 AND b=$2',[a,b,action==='accept'?'accepted':'declined',now()]);
        if(action==='accept')await this.notify(tx,target,'friend_accepted');
      } else if(action==='block') {
        requireThat(existing?.state!=='blocked' || existing.blocked_by===userId,403,'Relatie is niet beschikbaar.');
        await tx.query("INSERT INTO relationships(a,b,requester,state,blocked_by,updated_at) VALUES($1,$2,$3,'blocked',$3,$4) ON CONFLICT(a,b) DO UPDATE SET state='blocked',blocked_by=$3,updated_at=$4",[a,b,userId,now()]);
        const messages=await tx.rows("SELECT * FROM messages WHERE ((sender_id=$1 AND recipient_id=$2) OR (sender_id=$2 AND recipient_id=$1)) AND state IN ('pending','authorized','failed')",[userId,target]);
        for(const m of messages)await this.discardTx(tx,m,'blocked');
      } else if(action==='remove' || action==='cancel' || action==='unblock') {
        requireThat(existing,404,'Relatie niet gevonden.');
        if(existing.state==='blocked')requireThat(action==='unblock' && existing.blocked_by===userId,403,'Alleen de blokkerende gebruiker kan dit opheffen.');
        if(action==='cancel')requireThat(existing.state==='pending' && existing.requester===userId,403,'Geen uitgaand verzoek.');
        await tx.query('DELETE FROM relationships WHERE a=$1 AND b=$2',[a,b]);
      } else requireThat(false,400,'Onbekende relatieactie.');
      await this.audit(tx,userId,`relationship_${action}`,target);
      return {ok:true};
    });
  }
  async issueClaim(deviceId,force=false) {
    const device=await this.db.one('SELECT * FROM devices WHERE id=$1',[deviceId]);
    if(!device || device.owner_id || !deviceReady(device) || (device.claim_issued_at && (!force || now()-Number(device.claim_issued_at)<15*60000)))return;
    const token=secret(16), url=`${this.config.publicUrl}/claim?code=${token}`;
    const file=await this.storage.put(await renderClaim(token,url));
    let kept=false;
    try {
      await this.db.tx(async tx=>{
        const d=await tx.one('SELECT * FROM devices WHERE id=$1',[deviceId]);
        if(d.owner_id || (d.claim_issued_at && (!force || now()-Number(d.claim_issued_at)<15*60000)))return;
        requireThat(!(await tx.one("SELECT id FROM jobs WHERE device_id=$1 AND state IN ('authorized','dispatched','accepted','printing','uncertain')",[deviceId])),409,'Printer heeft nog een actieve claimbon.');
        await tx.query("INSERT INTO renders(id,device_id,height,digest,created_at,expires,purpose) VALUES($1,$2,$3,$4,$5,$6,'claim')",[file.id,deviceId,file.height,file.digest,now(),now()+15*60000]);
        await tx.query('INSERT INTO claims(token_hash,device_id,expires,render_id) VALUES($1,$2,$3,$4)',[hash(token),deviceId,now()+15*60000,file.id]);
        await tx.query('UPDATE devices SET claim_issued_at=$2 WHERE id=$1',[deviceId,now()]);
        const messageId=randomUUID();
        await tx.query("INSERT INTO messages(id,device_id,render_id,kind,state,height,created_at) VALUES($1,$2,$3,'claim','authorized',$4,$5)",[messageId,deviceId,file.id,file.height,now()]);
        const batch=randomUUID();
        await tx.query("INSERT INTO batches(id,device_id,kind,created_at) VALUES($1,$2,'setup',$3)",[batch,deviceId,now()]);
        await this.makeJob(tx,{id:messageId,device_id:deviceId},batch);
        kept=true;
      });
    } finally {if(!kept)await this.storage.delete(file.id);}
  }
  async claim(userId,code) {
    return this.db.tx(async tx=>{
      const normalized=String(code).replace(/[\s-]/g,'').toLowerCase();
      requireThat(/^[a-f0-9]{32}$/.test(normalized),400,'Ongeldige claimcode.');
      const c=await tx.one('SELECT * FROM claims WHERE token_hash=$1',[hash(normalized)]);
      requireThat(c && !c.consumed_by && Number(c.expires)>now(),400,'Code ongeldig, gebruikt of verlopen.');
      const d=await tx.one('SELECT * FROM devices WHERE id=$1',[c.device_id]);
      requireThat(!d.owner_id,409,'Printer is al gekoppeld.');
      requireThat(!(await tx.one('SELECT id FROM devices WHERE owner_id=$1 AND designated=TRUE',[userId])),409,'Je hebt al een ontvangende printer. Verwijder deze eerst veilig.');
      await tx.query('UPDATE devices SET owner_id=$2,designated=TRUE WHERE id=$1',[d.id,userId]);
      await tx.query('UPDATE claims SET consumed_by=$2 WHERE device_id=$1 AND consumed_by IS NULL',[d.id,userId]);
      // Possession of this printed code is explicit physical verification of the setup receipt,
      // including when its device terminal event was lost. This is not a personal-mail receipt.
      if(c.render_id){
        const setup=await tx.rows("SELECT * FROM messages WHERE device_id=$1 AND render_id=$2 AND kind='claim' AND state NOT IN ('printed','discarded')",[d.id,c.render_id]);
        for(const m of setup){
          await tx.query("UPDATE jobs SET state='cancelled',error='physical_claim_completed' WHERE message_id=$1",[m.id]);
          await tx.query("UPDATE messages SET state='discarded',error='physical_claim_completed' WHERE id=$1",[m.id]);
          await this.scheduleDelete(tx,m.render_id);
        }
      }
      await this.audit(tx,userId,'device_claimed',d.id);
      return {id:d.id,name:d.name};
    });
  }
  async makeJob(tx,message,batch) {
    const id=randomUUID();
    await tx.query("INSERT INTO jobs(id,message_id,device_id,batch_id,state,created_at) VALUES($1,$2,$3,$4,'authorized',$5)",[id,message.id,message.device_id,batch,now()]);
    await tx.query("UPDATE messages SET state='authorized',error=NULL WHERE id=$1",[message.id]);
    return id;
  }
  async authorize(tx,device,event) {
    if(event.queued!==false || Number(event.age_ms)!==0 || !['short','double'].includes(event.press) || !deviceReady(device))return;
    if(await tx.one("SELECT id FROM jobs WHERE device_id=$1 AND state IN ('authorized','dispatched','accepted','printing','uncertain') LIMIT 1",[device.id]))return;
    // Failed or uncertain oldest mail is a FIFO barrier until consciously resolved.
    const oldest=await tx.one("SELECT * FROM messages WHERE device_id=$1 AND kind='personal' AND state NOT IN ('printed','discarded') ORDER BY position LIMIT 1",[device.id]);
    if(!oldest || oldest.state!=='pending')return;
    const messages=event.press==='short'?[oldest]:await tx.rows("SELECT * FROM messages WHERE device_id=$1 AND kind='personal' AND state='pending' ORDER BY position",[device.id]);
    const batch=randomUUID();
    await tx.query('INSERT INTO batches(id,device_id,kind,created_at) VALUES($1,$2,$3,$4)',[batch,device.id,event.press,now()]);
    for(const message of messages)await this.makeJob(tx,message,batch);
    await this.audit(tx,device.id,`physical_${event.press}`,batch);
    await this.led(tx,device.id);
  }
  async stopBatch(tx,job,error,uncertain=false) {
    // A stopped intent must never remain deliverable after a reboot, timeout or recovery.
    await tx.query("UPDATE commands SET state='cancelled',error=$2 WHERE job_id=$1 AND state IN ('queued','sending')",[job.id,error]);
    await tx.query('UPDATE jobs SET state=$2,error=$3 WHERE id=$1',[job.id,uncertain?'uncertain':'failed',error]);
    await tx.query('UPDATE messages SET state=$2,error=$3 WHERE id=$1',[job.message_id,uncertain?'uncertain':'failed',error]);
    if(job.batch_id) {
      await tx.query("UPDATE batches SET state='stopped' WHERE id=$1",[job.batch_id]);
      const rest=await tx.rows("UPDATE jobs SET state='cancelled' WHERE batch_id=$1 AND state='authorized' RETURNING message_id",[job.batch_id]);
      for(const row of rest)await tx.query("UPDATE messages SET state='pending' WHERE id=$1 AND state='authorized'",[row.message_id]);
    }
    await this.led(tx,job.device_id);
  }
  async discardTx(tx,message,reason='discarded') {
    requireThat(!activeStates.includes(message.state),409,'Al verstuurde of onzekere post kan niet worden geannuleerd. Los de printstatus eerst op.');
    const jobs=await tx.rows("SELECT * FROM jobs WHERE message_id=$1 AND state='authorized'",[message.id]);
    for(const job of jobs)await this.stopBatch(tx,job,reason);
    await tx.query("UPDATE messages SET state='discarded',error=$2 WHERE id=$1",[message.id,reason]);
    await this.scheduleDelete(tx,message.render_id);
    await this.led(tx,message.device_id);
  }
  async scheduleDelete(tx,renderId) {if(renderId)await tx.query('INSERT INTO deletions(render_id,created_at) VALUES($1,$2) ON CONFLICT DO NOTHING',[renderId,now()]);}
  async complete(tx,job) {
    if(job.state==='printed' || job.state==='cancelled')return;
    requireThat(['dispatched','accepted','printing','uncertain','failed'].includes(job.state),409,'Job is nooit verstuurd.');
    await tx.query("UPDATE jobs SET state='printed',error=NULL WHERE id=$1",[job.id]);
    const message=await tx.one("UPDATE messages SET state='printed',printed_at=$2,error=NULL WHERE id=$1 RETURNING *",[job.message_id,now()]);
    await tx.query("UPDATE commands SET payload=payload-'bitmap',state='completed' WHERE job_id=$1",[job.id]);
    await this.scheduleDelete(tx,message.render_id);
    await this.notify(tx,message.sender_id,'device_reported_printed');
    if(job.batch_id && !(await tx.one("SELECT id FROM jobs WHERE batch_id=$1 AND state='authorized'",[job.batch_id])))await tx.query("UPDATE batches SET state='complete' WHERE id=$1",[job.batch_id]);
    await this.led(tx,job.device_id);
  }
  async receive(deviceId,topic,payload,retained=false,context={}) {
    if(!payload || payload.v!==1)return;
    if(topic==='status') {
      if(retained)return;
      await this.db.tx(async tx=>{
        if(context.httpBootId){const d=await tx.one('SELECT http_boot_id FROM devices WHERE id=$1',[deviceId]);requireThat(d?.http_boot_id===context.httpBootId,403,'Device-boot gewijzigd.');}
        await tx.query('UPDATE devices SET online=$2 WHERE id=$1',[deviceId,payload.online===true]);
        if(payload.online===false){
          const active=await tx.rows("SELECT * FROM jobs WHERE device_id=$1 AND state IN ('dispatched','accepted','printing')",[deviceId]);
          for(const j of active)await this.stopBatch(tx,j,'connection_lost',true);
        }
      });
      return;
    }
    if(topic==='state') {
      if(retained)return;
      if(payload.device_id!==deviceId || !Number.isSafeInteger(payload.uptime_ms) || payload.uptime_ms<0 || !['idle','busy'].includes(payload.printer) || !['ok','near_end','out','unknown'].includes(payload.paper))return;
      await this.db.tx(async tx=>{
        const d=await tx.one('SELECT * FROM devices WHERE id=$1',[deviceId]);
        if(!d)return;
        if(context.httpBootId)requireThat(d.http_boot_id===context.httpBootId,403,'Device-boot gewijzigd.');
        // HTTP has an explicit per-boot identity and 64-bit monotonic uptime. A late
        // timed-out request may arrive after a newer request on another instance.
        if(context.httpBootId && payload.uptime_ms<Number(d.last_uptime))return;
        if(context.httpBootId&&payload.led?.effect&&payload.led.effect!==d.desired_led){
          // LED operations are idempotent and can be reconciled after a lost
          // response. Print operations deliberately have no such retry path.
          await tx.query("UPDATE commands SET state='cancelled',error='led_reconciled' WHERE device_id=$1 AND type='led' AND state IN ('queued','sending')",[deviceId]);
          await tx.query('UPDATE devices SET last_led=NULL WHERE id=$1',[deviceId]);
        }
        const reboot=!context.httpBootId && payload.uptime_ms+2000<Number(d.last_uptime);
        await tx.query('UPDATE devices SET state=$2,state_at=$3,last_uptime=$4,boot_epoch=boot_epoch+$5 WHERE id=$1',[deviceId,JSON.stringify(payload),now(),payload.uptime_ms,reboot?1:0]);
        if(reboot){
          const jobs=await tx.rows("SELECT * FROM jobs WHERE device_id=$1 AND state IN ('dispatched','accepted','printing')",[deviceId]);
          for(const j of jobs)await this.stopBatch(tx,j,'device_rebooted',true);
        }
        await this.led(tx,deviceId);
      });
      return;
    }
    if(topic!=='event' || retained || !['button','job','ack','ota'].includes(payload.type) || !Number.isSafeInteger(payload.seq) || payload.seq<1 || !Number.isSafeInteger(payload.uptime_ms) || payload.uptime_ms<0)return;
    await this.db.tx(async tx=>{
      const device=await tx.one('SELECT * FROM devices WHERE id=$1',[deviceId]);
      if(!device)return;
      if(context.httpBootId)requireThat(device.http_boot_id===context.httpBootId,403,'Device-boot gewijzigd.');
      const key=context.eventKey||hash(`${deviceId}:${device.boot_epoch}:${payload.seq}:${payload.uptime_ms}:${payload.type}`);
      const insert=await tx.one('INSERT INTO events(event_key,device_id,type,seq,boot_epoch,received_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING event_key',[key,deviceId,payload.type,payload.seq,device.boot_epoch,now()]);
      if(!insert)return;
      if(payload.type==='button') {
        const recent=await tx.one("SELECT count(*)::int AS n FROM events WHERE device_id=$1 AND type='button' AND received_at>$2",[deviceId,now()-1000]);
        if(recent.n>5)return;
        if(!device.owner_id)return; // unclaimed physical reissue is handled outside transaction
        await this.authorize(tx,device,payload);
      } else if(payload.type==='ack') {
        const command=await tx.one('SELECT * FROM commands WHERE id=$1 AND device_id=$2',[payload.cmd_id,deviceId]);
        if(!command || ['completed','acked','rejected'].includes(command.state))return;
        await tx.query('UPDATE commands SET state=$2,ack_at=$3,error=$4 WHERE id=$1',[command.id,payload.ok?'acked':'rejected',now(),payload.ok?null:String(payload.error||'rejected').slice(0,100)]);
        if(command.type==='led' && !payload.ok)await tx.query('UPDATE devices SET last_led=NULL WHERE id=$1',[deviceId]);
        if(command.job_id){
          const job=await tx.one('SELECT * FROM jobs WHERE id=$1',[command.job_id]);
          if(!job || job.state==='printed')return;
          if(!payload.ok)await this.stopBatch(tx,job,String(payload.error||'rejected').slice(0,100));
          else if(payload.note==='duplicate')await this.stopBatch(tx,job,'duplicate_ack_without_completion',true);
          else if(job.state==='dispatched'){
            await tx.query("UPDATE jobs SET state='accepted' WHERE id=$1",[job.id]);
            await tx.query("UPDATE messages SET state='accepted' WHERE id=$1",[job.message_id]);
          }
        }
      } else if(payload.type==='job') {
        const job=await tx.one('SELECT * FROM jobs WHERE id=$1 AND device_id=$2',[payload.job_id,deviceId]);
        if(!job || ['printed','cancelled','authorized'].includes(job.state))return;
        if(payload.status==='printed')await this.complete(tx,job);
        else if(payload.status==='printing' && ['dispatched','accepted'].includes(job.state)) {
          await tx.query("UPDATE jobs SET state='printing' WHERE id=$1",[job.id]);
          await tx.query("UPDATE messages SET state='printing' WHERE id=$1",[job.message_id]);
        } else if(payload.status==='failed')await this.stopBatch(tx,job,String(payload.error||'unknown_error').slice(0,100),['download_incomplete','printer_busy'].includes(payload.error));
      } else if(payload.type==='ota') {
        if(!['downloading','verifying','rebooting','success','rolled_back','failed'].includes(payload.status))return;
        if(context.httpBootId)await tx.query("UPDATE ota_deployments SET state=$2,error=$3 WHERE device_id=$1 AND state NOT IN ('success','rolled_back','failed') AND release_id IN (SELECT id FROM releases WHERE version=$4 AND board=$5)",[deviceId,payload.status,payload.error?String(payload.error).slice(0,100):null,payload.version||'',payload.board||'']);
        else await tx.query("UPDATE ota_deployments SET state=$2,error=$3 WHERE device_id=$1 AND state NOT IN ('success','rolled_back','failed')",[deviceId,payload.status,payload.error?String(payload.error).slice(0,100):null]);
      }
    });
    if(payload.type==='button' && payload.queued===false && payload.age_ms===0 && payload.press==='short')await this.issueClaim(deviceId,true);
  }
  async dispatchCandidates(deviceId=null,bootId=null) {
    return this.db.tx(async tx=>{
      const stale=await tx.rows("SELECT * FROM jobs WHERE state IN ('dispatched','accepted','printing') AND deadline<$1",[now()]);
      for(const j of stale)await this.stopBatch(tx,j,'terminal_event_timeout',true);
      const devices=deviceId?await tx.rows('SELECT * FROM devices WHERE online=TRUE AND id=$1',[deviceId]):await tx.rows('SELECT * FROM devices WHERE online=TRUE');
      if(bootId)requireThat(devices[0]?.http_boot_id===bootId,403,'Device-boot gewijzigd.');
      for(const d of devices) {
        if(!deviceReady(d) || await tx.one("SELECT id FROM jobs WHERE device_id=$1 AND state IN ('dispatched','accepted','printing','uncertain')",[d.id]))continue;
        if(await tx.one("SELECT id FROM ota_deployments WHERE device_id=$1 AND state NOT IN ('success','rolled_back','failed','uncertain')",[d.id]))continue;
        const job=await tx.one("SELECT j.*,m.render_id,m.height,m.sender_id,m.recipient_id,m.kind,m.position FROM jobs j JOIN messages m ON m.id=j.message_id JOIN batches b ON b.id=j.batch_id WHERE j.device_id=$1 AND j.state='authorized' AND b.state='active' ORDER BY m.position LIMIT 1",[d.id]);
        if(!job)continue;
        if(job.kind==='personal'){
          const [a,b]=pair(job.sender_id,job.recipient_id);
          const friendship=await tx.one("SELECT a FROM relationships WHERE a=$1 AND b=$2 AND state='accepted'",[a,b]);
          if(!friendship){await this.discardTx(tx,{id:job.message_id,device_id:d.id,render_id:job.render_id,state:'authorized'},'friendship_revoked');continue;}
        }
        try {validateBitmap(p.bitmap_width_px,job.height,await this.storage.get(job.render_id));}
        catch {await this.stopBatch(tx,job,'bitmap_missing_or_invalid');continue;}
        const expires=now()+30*60000;
        const url=`${this.config.publicUrl}/files/${job.render_id}.bin?e=${expires}&s=${signature(this.config.downloadSecret,job.render_id,expires)}`;
        await tx.query("UPDATE jobs SET state='dispatched',dispatched_at=$2,deadline=$3 WHERE id=$1",[job.id,now(),now()+Math.ceil(job.height*.06+30)*1000]);
        await tx.query("UPDATE messages SET state='dispatched' WHERE id=$1",[job.message_id]);
        const commandId=await this.addCommand(tx,d.id,'print',{job_id:job.id,bitmap:{url,width:p.bitmap_width_px,height:job.height},feed_lines:p.feed_lines},job.id);
        await tx.query("INSERT INTO attempts(id,job_id,command_id,created_at,state) VALUES($1,$2,$3,$4,'dispatch_intent')",[randomUUID(),job.id,commandId,now()]);
        await this.led(tx,d.id);
      }
      const commands=await tx.rows("SELECT c.* FROM commands c JOIN devices d ON d.id=c.device_id WHERE c.state='queued' AND d.online=TRUE"+(deviceId?' AND c.device_id=$1':'')+" ORDER BY CASE WHEN c.type='print' THEN 0 ELSE 1 END,c.created_at,c.id",deviceId?[deviceId]:[]);
      const selected=[], counts=new Map();
      for(const c of commands) {
        if(c.job_id){
          const eligible=await tx.one("SELECT j.id FROM jobs j JOIN batches b ON b.id=j.batch_id WHERE j.id=$1 AND j.state='dispatched' AND b.state='active'",[c.job_id]);
          if(!eligible){await tx.query("UPDATE commands SET state='cancelled',error='job_not_deliverable' WHERE id=$1",[c.id]);continue;}
        }
        const count=counts.get(c.device_id)||0;
        if(count>=4)continue; // tick is once a second; 4 leaves headroom
        const d=devices.find(d=>d.id===c.device_id);
        if(!deviceAvailable(d))continue;
        counts.set(c.device_id,count+1);
        // Persist before any network operation. Never replay a 'sending' print intent.
        await tx.query("UPDATE commands SET state='sending',sent_at=$2 WHERE id=$1",[c.id,now()]);
        selected.push(c);
      }
      return selected;
    });
  }
  async recoverStartup() {
    await this.db.tx(async tx=>{
      await tx.query('UPDATE devices SET online=FALSE,state_at=0,last_led=NULL');
      const active=await tx.rows("SELECT * FROM jobs WHERE state IN ('dispatched','accepted','printing')");
      for(const job of active)await this.stopBatch(tx,job,'backend_restart',true);
      const queued=await tx.rows("UPDATE jobs SET state='cancelled' WHERE state='authorized' RETURNING message_id");
      for(const row of queued)await tx.query("UPDATE messages SET state='pending' WHERE id=$1 AND kind='personal' AND state='authorized'",[row.message_id]);
      await tx.query("UPDATE commands SET state='cancelled' WHERE state IN ('sending','queued')");
      await tx.query("UPDATE ota_deployments SET state='uncertain' WHERE state NOT IN ('success','rolled_back','failed')");
    });
  }
  async resolve(userId,messageId,action,acceptRisk=false) {
    return this.db.tx(async tx=>{
      const m=await tx.one("SELECT * FROM messages WHERE id=$1 AND recipient_id=$2 AND kind='personal'",[messageId,userId]);
      requireThat(m,404,'Post niet gevonden.');
      const job=await tx.one('SELECT * FROM jobs WHERE message_id=$1 ORDER BY created_at DESC LIMIT 1',[m.id]);
      if(action==='discard')await this.discardTx(tx,m);
      else if(action==='printed') {
        requireThat(['uncertain','failed'].includes(m.state) && job && acceptRisk,400,'Bevestig de fysieke printcontrole.');
        // Owner resolution is not represented as a device-reported confirmation.
        await tx.query("UPDATE jobs SET state='cancelled',error='owner_confirmed_physical_output' WHERE id=$1",[job.id]);
        await tx.query("UPDATE messages SET state='discarded',error='owner_confirmed_physical_output',printed_at=$2 WHERE id=$1",[m.id,now()]);
        await this.scheduleDelete(tx,m.render_id);
      } else if(action==='retry') {
        requireThat(['failed','uncertain'].includes(m.state),409,'Deze post wacht niet op herstel.');
        requireThat(m.state!=='uncertain' || acceptRisk,400,'Bevestig dat gedeeltelijke of dubbele uitvoer mogelijk is.');
        if(job)await tx.query("UPDATE jobs SET state='cancelled' WHERE id=$1",[job.id]);
        await tx.query("UPDATE messages SET state='pending',error=NULL WHERE id=$1",[m.id]);
        // New physical press required. New job ID is an explicit recipient-authorized retry.
      } else requireThat(false,400,'Ongeldige herstelactie.');
      await this.audit(tx,userId,`message_resolution_${action}`,m.id);
      await this.led(tx,m.device_id);
      return {ok:true};
    });
  }
  async clean() {
    await this.db.tx(async tx=>{
      const expired=await tx.rows('SELECT r.id FROM renders r WHERE r.expires>0 AND r.expires<$1 AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.render_id=r.id AND m.state NOT IN (\'printed\',\'discarded\'))',[now()]);
      for(const r of expired)await this.scheduleDelete(tx,r.id);
      await tx.query('DELETE FROM sessions WHERE expires<$1',[now()]);
      await tx.query('DELETE FROM device_http_sessions WHERE expires<$1',[now()]);
      await tx.query('DELETE FROM device_http_requests WHERE created_at<$1',[now()-86400000]);
      await tx.query('DELETE FROM device_retired_boots WHERE retired_at<$1',[now()-30*86400000]);
      await tx.query('DELETE FROM rate_limit_buckets WHERE expires<$1',[now()]);
      await tx.query('DELETE FROM events WHERE received_at<$1',[now()-30*86400000]);
      await tx.query('DELETE FROM audit WHERE created_at<$1',[now()-30*86400000]);
      await tx.query('DELETE FROM notifications WHERE created_at<$1',[now()-90*86400000]);
      await tx.query("UPDATE ota_deployments SET state='uncertain' WHERE state NOT IN ('success','rolled_back','failed','uncertain') AND created_at<$1",[now()-5*60000]);
      const historical=await tx.rows("SELECT id FROM messages WHERE state IN ('printed','discarded') AND render_id IS NULL AND created_at<$1",[now()-90*86400000]);
      for(const m of historical){
        await tx.query('DELETE FROM attempts WHERE job_id IN (SELECT id FROM jobs WHERE message_id=$1)',[m.id]);
        await tx.query('DELETE FROM commands WHERE job_id IN (SELECT id FROM jobs WHERE message_id=$1)',[m.id]);
        await tx.query('DELETE FROM jobs WHERE message_id=$1',[m.id]);
        await tx.query('DELETE FROM messages WHERE id=$1',[m.id]);
      }
      await tx.query('DELETE FROM batches WHERE NOT EXISTS(SELECT 1 FROM jobs WHERE batch_id=batches.id) AND created_at<$1',[now()-86400000]);
      await tx.query('DELETE FROM claims WHERE expires<$1',[now()-86400000]);
      await tx.query("DELETE FROM commands WHERE job_id IS NULL AND state NOT IN ('queued','sending') AND created_at<$1 AND NOT EXISTS(SELECT 1 FROM ota_deployments WHERE command_id=commands.id)",[now()-30*86400000]);
    });
    await this.flushDeletions();
    await this.storage.sweepOrphans(this.db);
  }
  async flushDeletions(){
    const deletions=await this.db.rows('SELECT * FROM deletions LIMIT 100');
    for(const deletion of deletions){
      try{
        await this.storage.delete(deletion.render_id);
        await this.db.tx(async tx=>{
          await tx.query('UPDATE messages SET render_id=NULL WHERE render_id=$1',[deletion.render_id]);
          await tx.query('UPDATE claims SET render_id=NULL WHERE render_id=$1',[deletion.render_id]);
          await tx.query('DELETE FROM renders WHERE id=$1',[deletion.render_id]);
          await tx.query('DELETE FROM deletions WHERE render_id=$1',[deletion.render_id]);
        });
      }catch{await this.db.query('UPDATE deletions SET tries=tries+1 WHERE render_id=$1',[deletion.render_id]);}
    }
  }
}
