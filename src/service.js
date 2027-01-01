import { randomUUID, randomInt } from 'node:crypto';
import { hash, signature, requireThat, AppError } from './security.js';
import { printerProfile as p, estimatedLength, validateBitmap } from './profile.js';
import sharp from 'sharp';
import { renderComposition, renderClaim, previewFromRaw } from './raster.js';
import { waveMethods, WAVE_GLOW_MS } from './features/waves.js';
import { groupMethods } from './features/groups.js';
import { channelMethods } from './features/channels.js';

export { WAVE_GLOW_MS };

const now = () => Date.now();
const printingStates = ['dispatched','accepted','printing'];
const GREEN = '#00CC66', UNCLAIMED = '#FFFFFF';
// Firmware 0.4+ reports caps in its state; `led_state` means it follows the declared LED.
export const ledDeclared=d=>Array.isArray(d?.state?.caps)&&d.state.caps.includes('led_state');
export const deviceAvailable = d => d?.online && Number(d.state_at)>=Number(d.connected_at) && now()-Number(d.state_at)<150000;
export const deviceReady = d => deviceAvailable(d) && d.state.printer === 'idle' && d.state.paper !== 'out';
const pair = (a,b) => [a,b].sort();

// Short, typeable claim codes without look-alike characters (no 0/O, 1/I/L).
const CLAIM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const claimCode = () => Array.from({length:8},()=>CLAIM_ALPHABET[randomInt(CLAIM_ALPHABET.length)]).join('');
// Older slips carry 32 hex characters; those were hashed in lower case.
export const normalizeClaimCode = code => {
  const raw = String(code ?? '').replace(/[^a-z0-9]/gi,'');
  return raw.length === 32 ? raw.toLowerCase() : raw.toUpperCase();
};
export const resetReasons = {0:'onbekend',1:'stroom aan',2:'resetknop',3:'software-herstart',4:'crash',5:'interrupt-watchdog',6:'task-watchdog',7:'watchdog',8:'deep sleep',9:'spanningsdip (brown-out)',10:'SDIO',11:'USB',12:'JTAG',13:'eFuse',14:'stroomstoring',15:'CPU-lockup'};
const short = id => String(id||'').slice(0,8);

// The owner picks any colour for "post waiting" (#RRGGBB). Only a colour so dark that the
// led would look off is refused; one close to a system colour gets a warning on the site.
export const mailColor = c => {
  const hex=/^#[0-9a-f]{6}$/i.test(String(c||''))?String(c).toUpperCase():null;
  if(!hex)return null;
  const n=parseInt(hex.slice(1),16);
  return Math.max(n>>16,(n>>8)&255,n&255)>=40?hex:null;
};
const clock = new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Amsterdam',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
// Night rest: from/to are minutes after midnight, Dutch time. From 23:00 to 07:00 spans midnight.
export function quietNow(prefs,t=now()){
  const q=prefs?.quiet;
  if(!q?.on || !Number.isInteger(q.from) || !Number.isInteger(q.to) || q.from===q.to)return false;
  const [h,m]=clock.format(new Date(t)).split(':').map(Number),at=h*60+m;
  return q.from<q.to?at>=q.from&&at<q.to:at>=q.from||at<q.to;
}
const mailLed=prefs=>({color:mailColor(prefs?.mail_color)||GREEN,effect:prefs?.mail_effect==='breathe'?'breathe':'solid'});

export class PostFaxService {
  constructor(db,storage,config){this.db=db;this.storage=storage;this.config=config;this.logBuffer=[];}

  // Device logs are buffered and written outside transactions: a serverless instance has a
  // single database connection, and a failed transaction should still leave its trace.
  log(deviceId,level,message,source='server',at=now()){
    if(!deviceId)return;
    this.logBuffer.push([deviceId,Number(at)||now(),source,level,String(message).slice(0,500)]);
    if(this.logBuffer.length>1000)this.logBuffer.splice(0,this.logBuffer.length-1000);
  }
  async flushLogs(){
    while(this.logBuffer.length){
      const rows=this.logBuffer.splice(0,200),values=[],params=[];
      rows.forEach((row,i)=>{values.push(`($${i*5+1},$${i*5+2},$${i*5+3},$${i*5+4},$${i*5+5})`);params.push(...row);});
      try{await this.db.query(`INSERT INTO device_logs(device_id,at,source,level,message) VALUES ${values.join(',')}`,params);}
      catch(error){console.error('Device-log opslaan mislukt:',error.code||error.name);return;}
    }
  }
  async audit(tx,actor,action,target){await tx.query('INSERT INTO audit(actor,action,target,created_at) VALUES($1,$2,$3,$4)',[actor,action,target,now()]);}
  async notify(tx,user,kind){if(user)await tx.query('INSERT INTO notifications(id,user_id,kind,created_at) VALUES($1,$2,$3,$4)',[randomUUID(),user,kind,now()]);}

  async addCommand(tx,deviceId,type,fields={},jobId=null) {
    const id=randomUUID(), payload={v:1,id,type,...fields};
    requireThat(Buffer.byteLength(JSON.stringify(payload))<3500,400,'Commando te groot.');
    await tx.query('INSERT INTO commands(id,device_id,job_id,type,payload,created_at) VALUES($1,$2,$3,$4,$5,$6)',[id,deviceId,jobId,type,JSON.stringify(payload),now()]);
    return id;
  }
  // desired_led is "effect|color". Unclaimed printers breathe white; mail waiting is solid green.
  async led(tx,id,pulse=false) {
    const d=await tx.one('SELECT * FROM devices WHERE id=$1',[id]);
    if(!d)return;
    const count=await tx.one("SELECT count(*)::int AS n FROM messages WHERE device_id=$1 AND kind='personal' AND state NOT IN ('printed','discarded')",[id]);
    const printing=await tx.one("SELECT id FROM jobs WHERE device_id=$1 AND state IN ('dispatched','accepted','printing') LIMIT 1",[id]);
    const mail=mailLed(d.prefs);
    const [effect,color]=!d.owner_id?['breathe',UNCLAIMED]:printing?['breathe',mail.color]:count.n?[mail.effect,mail.color]:['off',mail.color];
    const desired=`${effect}|${color}`,changed=d.desired_led!==desired;
    if(changed)await tx.query('UPDATE devices SET desired_led=$2,desired_led_at=$3 WHERE id=$1',[id,desired,now()]);
    if(ledDeclared(d)){
      // The poll reply carries the base (see declaredLed); only timed effects are recorded.
      if(changed && effect==='off' && d.owner_id && d.designated)await this.glowWave(tx,d);
    }else if(deviceAvailable(d) && d.last_led!==desired){
      await this.addCommand(tx,id,'led',{effect,color,brightness:200,period_ms:d.owner_id?2000:3500,duration_ms:0});
      // Deduplicate intents; state reconciliation clears last_led if delivery fails.
      await tx.query('UPDATE devices SET last_led=$2 WHERE id=$1',[id,desired]);
      // A base command ends any glow on the printer. Once the mail is out, an unanswered
      // wave glows again for what is left of its three minutes.
      if(effect==='off' && d.owner_id && d.designated)await this.glowWave(tx,d);
    }
    if(pulse && deviceAvailable(d) && !quietNow(d.prefs))await this.addCommand(tx,id,'led',{effect:'pulse',color:mail.color,brightness:200,period_ms:1200,duration_ms:2400});
  }
  // What a `led_state` printer should show: the base, plus the newest timed effect (glow or
  // pulse) made since the base last changed and not yet over. Like a command, an effect
  // starts when the printer first hears of it (sent_at), not when it was made: a 2.4 s
  // pulse would otherwise be over before a 15 s poll. `until_ms` is server time; the
  // printer compares it with `server_time_ms` from the same reply.
  async declaredLed(d) {
    const [effect,color=GREEN]=String(d.desired_led||'off').split('|');
    // Night rest: the light stays off, a wave included. Printing still shows, so a press is answered.
    const quiet=d.owner_id && quietNow(d.prefs) && !(effect==='breathe' && await this.activeJob(this.db,d.id));
    if(quiet)return {base:{effect:'off',color,brightness:200,period_ms:2000},overlay:null};
    const base={effect,color,brightness:200,period_ms:d.owner_id?2000:3500};
    const c=await this.db.one("SELECT id,payload,created_at,sent_at FROM commands WHERE device_id=$1 AND type='led' AND (payload->>'duration_ms')::bigint>0 AND created_at>=$2 ORDER BY created_at DESC,id DESC LIMIT 1",[d.id,Number(d.desired_led_at||0)]);
    const until=c?Number(c.sent_at??now())+Number(c.payload.duration_ms):0;
    const overlay=until>now()?{id:c.id,effect:c.payload.effect,color:c.payload.color,brightness:c.payload.brightness,period_ms:c.payload.period_ms,until_ms:until}:null;
    return {base,overlay};
  }
  async createRender(user,blocks) {
    const rendered=await renderComposition(blocks,user.username), item=await this.storage.put(rendered);
    try {await this.db.query('INSERT INTO renders(id,user_id,height,digest,created_at,expires) VALUES($1,$2,$3,$4,$5,$6)',[item.id,user.id,item.height,item.digest,now(),now()+3600000]);}
    catch(e){await this.storage.delete(item.id);throw e;}
    return {...item,preview_url:`/api/renders/${item.id}/preview`};
  }
  // The browser renders the exact 1-bit raster; the server validates and stores it.
  // One slip can go to several people and groups. Everyone gets a message (and print file)
  // of their own, so printing or withdrawing one never touches another. The files upload
  // side by side; the messages follow one by one, because a serverless instance has a
  // single database connection. One refusal does not stop the rest.
  async sendBitmap(user,{recipientIds=[],groupIds=[],only=null},base64,height) {
    requireThat(typeof base64==='string' && /^[A-Za-z0-9+/=]+$/.test(base64),400,'Ongeldige afdruk.');
    const bytes=Buffer.from(base64,'base64');
    requireThat(Number.isInteger(height) && height>=1 && height<=p.max_bitmap_height_px,400,'Je PostFax is te lang (maximaal 3900 rijen).');
    requireThat(bytes.length===height*p.bytes_per_row,400,'Onjuiste afdrukgrootte.');
    const people=[...await this.audience(user,recipientIds,groupIds,only)],results=[],todo=[];
    for(const [id,person] of people){
      const result={recipient_id:id,name:person.name};results.push(result);
      if(person.printer)todo.push({result,person});else result.no_printer=true;
    }
    requireThat(todo.length,409,'Er is nog niemand anders met een printer in deze groep.');
    const sendId=randomUUID(),preview=await this.smallPreview(bytes,height);
    let first=null;
    const fail=(result,error)=>{
      first??=error;
      if(!(error instanceof AppError))console.error('Versturen mislukt:',error.code||error.name);
      result.error=error instanceof AppError?error.message:'Versturen mislukte. Probeer het opnieuw.';
    };
    for(let i=0;i<todo.length;i+=8){
      const part=todo.slice(i,i+8);
      const files=await Promise.allSettled(part.map(()=>this.storage.put({bytes,height})));
      for(const [k,{result,person}] of part.entries()){
        if(files[k].status==='rejected'){fail(result,files[k].reason);continue;}
        const item=files[k].value;
        try{
          await this.db.query('INSERT INTO renders(id,user_id,height,digest,created_at,expires) VALUES($1,$2,$3,$4,$5,$6)',[item.id,user.id,item.height,item.digest,now(),now()+3600000]);
          Object.assign(result,await this.send(user.id,result.recipient_id,item.id,{verified:true,preview,group:person.group,sendId}));
        }catch(error){
          await this.db.query('DELETE FROM renders WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM messages WHERE render_id=$1)',[item.id]).catch(()=>{});
          await this.storage.delete(item.id).catch(()=>{});
          fail(result,error);
        }
      }
    }
    if(first && !results.some(r=>r.id))throw first;
    return {results};
  }
  async send(userId,recipientId,renderId,{verified=false,preview=null,group=null,sendId=null}={}) {
    const result=await this.db.tx(async tx=>{
      // Sending to yourself is allowed: handy to try your own printer.
      requireThat(await this.mayMail(tx,userId,recipientId,group?.id),403,'Alleen vrienden kunnen elkaar post sturen.');
      const device=await tx.one('SELECT * FROM devices WHERE owner_id=$1 AND designated=TRUE',[recipientId]);
      requireThat(device,409,userId===recipientId?'Je hebt nog geen printer gekoppeld.':'Deze vriend heeft nog geen printer gekoppeld.');
      const render=await tx.one("SELECT * FROM renders WHERE id=$1 AND user_id=$2 AND purpose='personal' AND expires>$3",[renderId,userId,now()]);
      requireThat(render,400,'Voorbeeld verlopen. Probeer opnieuw te versturen.');
      requireThat(!(await tx.one('SELECT id FROM messages WHERE render_id=$1',[renderId])),409,'Deze afdruk is al verzonden.');
      if(!verified)validateBitmap(p.bitmap_width_px,render.height,await this.storage.get(render.id));
      const id=randomUUID(),sender=await tx.one('SELECT username FROM users WHERE id=$1',[userId]);
      await tx.query("INSERT INTO messages(id,sender_id,recipient_id,device_id,render_id,state,height,created_at,group_id,group_name,send_id) VALUES($1,$2,$3,$4,$5,'pending',$6,$7,$8,$9,$10)",[id,userId,recipientId,device.id,render.id,render.height,now(),group?.id??null,group?.name??null,sendId??id]);
      await tx.query('UPDATE renders SET expires=$2 WHERE id=$1',[render.id,0]);
      await this.led(tx,device.id,true);
      await this.notify(tx,recipientId,'mail_waiting');
      this.log(device.id,'info',`Nieuwe post van @${sender?.username||'?'} (${render.height} rijen)`);
      const printing=device.auto_print?await this.autoAuthorize(tx,device.id):false;
      return {id,state:printing?'authorized':'pending',auto_print:!!device.auto_print};
    });
    await this.savePreview(result.id,preview,renderId);
    await this.flushLogs();
    return result;
  }
  // A copy of the slip for the sender's "Verzonden". Best effort: sending never fails on it.
  async smallPreview(bytes,height) {
    try{return await sharp(await previewFromRaw(bytes,height)).png({palette:true,colours:2,compressionLevel:9}).toBuffer();}
    catch(error){console.error('Voorbeeld maken mislukt:',error.code||error.name);return null;}
  }
  async savePreview(messageId,small,renderId) {
    try{
      small??=await sharp(await this.storage.get(renderId,'png')).png({palette:true,colours:2,compressionLevel:9}).toBuffer();
      await this.db.query('INSERT INTO message_previews(message_id,png,created_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[messageId,small,now()]);
    }catch(error){console.error('Voorbeeld bewaren mislukt:',error.code||error.name);}
  }
  async relationship(userId,target,action) {
    requireThat(userId!==target,400,'Kies een ander account.');
    return this.db.tx(async tx=>{
      requireThat(await tx.one('SELECT id FROM users WHERE id=$1',[target]),404,'Gebruiker niet gevonden.');
      const [a,b]=pair(userId,target), existing=await tx.one('SELECT * FROM relationships WHERE a=$1 AND b=$2',[a,b]);
      if(action==='request') {
        requireThat(!existing || existing.state==='declined' || (existing.state==='pending' && existing.requester!==userId),409,'Er is al een verzoek, vriendschap of blokkade.');
        // Asking someone who already asked you simply makes you friends.
        if(existing?.state==='pending'){
          await tx.query("UPDATE relationships SET state='accepted',updated_at=$3 WHERE a=$1 AND b=$2",[a,b,now()]);
          await this.notify(tx,target,'friend_accepted');
        }else{
          await tx.query("INSERT INTO relationships(a,b,requester,state,updated_at) VALUES($1,$2,$3,'pending',$4) ON CONFLICT(a,b) DO UPDATE SET requester=$3,state='pending',blocked_by=NULL,updated_at=$4",[a,b,userId,now()]);
          await this.notify(tx,target,'friend_request');
        }
      } else if(action==='accept' || action==='decline') {
        requireThat(existing?.state==='pending' && existing.requester!==userId,403,'Geen inkomend verzoek.');
        await tx.query('UPDATE relationships SET state=$3,updated_at=$4 WHERE a=$1 AND b=$2',[a,b,action==='accept'?'accepted':'declined',now()]);
        if(action==='accept')await this.notify(tx,target,'friend_accepted');
      } else if(action==='block') {
        requireThat(existing?.state!=='blocked' || existing.blocked_by===userId,403,'Relatie is niet beschikbaar.');
        await tx.query("INSERT INTO relationships(a,b,requester,state,blocked_by,updated_at) VALUES($1,$2,$3,'blocked',$3,$4) ON CONFLICT(a,b) DO UPDATE SET state='blocked',blocked_by=$3,updated_at=$4",[a,b,userId,now()]);
        const messages=await tx.rows("SELECT * FROM messages WHERE ((sender_id=$1 AND recipient_id=$2) OR (sender_id=$2 AND recipient_id=$1)) AND state IN ('pending','authorized','failed','uncertain')",[userId,target]);
        for(const m of messages)await this.discardTx(tx,m,'blocked');
        await this.blockChannels(tx,userId,target);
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

  // Cancel every setup/diagnostic slip that is not printing right now.
  async cancelSystemJobs(tx,deviceId,reason) {
    const rows=await tx.rows("SELECT j.*,m.render_id FROM jobs j JOIN messages m ON m.id=j.message_id WHERE j.device_id=$1 AND m.kind<>'personal' AND m.state NOT IN ('printed','discarded')",[deviceId]);
    for(const job of rows){
      if(printingStates.includes(job.state) && Number(job.dispatched_at)>now()-120000)continue;
      await tx.query("UPDATE commands SET state='cancelled',error=$2 WHERE job_id=$1 AND state IN ('queued','sending')",[job.id,reason]);
      await tx.query("UPDATE jobs SET state=CASE WHEN state IN ('failed','printed') THEN state ELSE 'cancelled' END,error=coalesce(error,$2) WHERE id=$1",[job.id,reason]);
      await tx.query("UPDATE messages SET state='discarded',error=coalesce(error,$2) WHERE id=$1 AND state NOT IN ('printed','discarded')",[job.message_id,reason]);
      await this.scheduleDelete(tx,job.render_id);
    }
  }
  // reason: 'auto' (first contact or new boot, rate limited), 'button' (physical press), 'admin'.
  async issueClaim(deviceId,reason='auto') {
    try{
      const device=await this.db.one('SELECT * FROM devices WHERE id=$1',[deviceId]);
      if(!device || device.owner_id)return false;
      if(!deviceReady(device)){if(reason!=='auto')this.log(deviceId,'warn','Claimbon niet geprint: printer niet klaar (offline, bezig of papier op).');return false;}
      const since=now()-Number(device.claim_issued_at||0);
      if(reason==='auto'){
        if(Number(device.claim_issued_at))return false;
        // Never loop: a slip that crashes the printer would otherwise reprint after every reboot.
        const recent=await this.db.one("SELECT count(*)::int AS n FROM audit WHERE actor=$1 AND action='claim_issued' AND created_at>$2",[deviceId,now()-30*60000]);
        if(recent.n>=2){this.log(deviceId,'warn','Claimbon niet automatisch herhaald (al 2x in 30 min). Druk op de knop voor een nieuwe bon.');await this.db.query('UPDATE devices SET claim_issued_at=$2 WHERE id=$1',[deviceId,now()]);return false;}
      } else if(reason==='button' && since<20000)return false;
      const token=claimCode(),url=`${this.config.publicUrl}/claim?code=${token}`;
      const file=await this.storage.put(await renderClaim(token,url,deviceId));
      let kept=false;
      try{
        await this.db.tx(async tx=>{
          const d=await tx.one('SELECT * FROM devices WHERE id=$1',[deviceId]);
          if(d.owner_id)return;
          if(await tx.one("SELECT j.id FROM jobs j WHERE j.device_id=$1 AND j.state IN ('dispatched','accepted','printing') AND j.dispatched_at>$2",[deviceId,now()-120000]))return;
          await this.cancelSystemJobs(tx,deviceId,'claim_reissued');
          const expires=now()+7*86400000;
          await tx.query("INSERT INTO renders(id,device_id,height,digest,created_at,expires,purpose) VALUES($1,$2,$3,$4,$5,$6,'claim')",[file.id,deviceId,file.height,file.digest,now(),expires]);
          await tx.query('INSERT INTO claims(token_hash,device_id,expires,render_id) VALUES($1,$2,$3,$4)',[hash(token),deviceId,expires,file.id]);
          await tx.query('UPDATE devices SET claim_issued_at=$2 WHERE id=$1',[deviceId,now()]);
          const messageId=randomUUID(),batch=randomUUID();
          await tx.query("INSERT INTO messages(id,device_id,render_id,kind,state,height,created_at) VALUES($1,$2,$3,'claim','authorized',$4,$5)",[messageId,deviceId,file.id,file.height,now()]);
          await tx.query("INSERT INTO batches(id,device_id,kind,created_at) VALUES($1,$2,'setup',$3)",[batch,deviceId,now()]);
          await this.makeJob(tx,{id:messageId,device_id:deviceId},batch);
          await this.audit(tx,deviceId,'claim_issued',reason);
          kept=true;
        });
      }finally{if(!kept)await this.storage.delete(file.id).catch(()=>{});}
      if(kept)this.log(deviceId,'info',`Claimbon klaargezet (${reason==='button'?'knopdruk':reason==='admin'?'via beheer':'automatisch'}), code ${token.slice(0,4)}-${token.slice(4)}`);
      return kept;
    }catch(error){
      console.error('Claimbon mislukt:',error.code||error.name);
      this.log(deviceId,'error',`Claimbon maken mislukt: ${error.message}`);
      return false;
    }
  }
  async attach(tx,userId,deviceId,via) {
    const d=await tx.one('SELECT * FROM devices WHERE id=$1',[deviceId]);
    requireThat(d,404,'Printer niet gevonden.');
    requireThat(!d.owner_id || d.owner_id===userId,409,'Deze printer is al van iemand anders.');
    // A newly claimed printer becomes the receiving printer; an older one stays yours.
    await tx.query('UPDATE devices SET designated=FALSE WHERE owner_id=$1 AND id<>$2',[userId,d.id]);
    await tx.query('UPDATE devices SET owner_id=$2,designated=TRUE,last_led=NULL WHERE id=$1',[d.id,userId]);
    await tx.query('UPDATE claims SET consumed_by=$2 WHERE device_id=$1 AND consumed_by IS NULL',[d.id,userId]);
    await this.cancelSystemJobs(tx,d.id,'claimed');
    await this.audit(tx,userId,'device_claimed',d.id);
    await this.led(tx,d.id);
    const user=await tx.one('SELECT username FROM users WHERE id=$1',[userId]);
    this.log(d.id,'info',`Gekoppeld aan @${user?.username||'?'} (${via})`);
    return {id:d.id,name:d.name};
  }
  async claim(userId,code) {
    const result=await this.db.tx(async tx=>{
      const normalized=normalizeClaimCode(code);
      requireThat(/^[A-Z2-9]{8}$/.test(normalized)||/^[a-f0-9]{32}$/.test(normalized),400,'Ongeldige code. Het zijn 8 tekens van de claimbon.');
      const c=await tx.one('SELECT * FROM claims WHERE token_hash=$1',[hash(normalized)]);
      requireThat(c && Number(c.expires)>now(),400,'Code onbekend of verlopen. Druk op de knop van je printer voor een nieuwe bon.');
      const d=await tx.one('SELECT owner_id FROM devices WHERE id=$1',[c.device_id]);
      if(d?.owner_id===userId)return {id:c.device_id,already:true};
      requireThat(!c.consumed_by,400,'Deze code is al gebruikt.');
      return this.attach(tx,userId,c.device_id,'claimcode');
    });
    await this.flushLogs();
    return result;
  }
  // Direct claim from the website: any online printer without an owner.
  async adopt(userId,deviceId) {
    const result=await this.db.tx(async tx=>{
      const d=await tx.one('SELECT * FROM devices WHERE id=$1',[deviceId]);
      requireThat(d && !d.owner_id,409,'Deze printer heeft al een eigenaar.');
      return this.attach(tx,userId,deviceId,'website');
    });
    await this.flushLogs();
    return result;
  }
  // Retries reuse the job id: firmware remembers its last eight printed job ids and answers
  // a repeated id with "printed" instead of printing twice when only the receipt was lost.
  async makeJob(tx,message,batch) {
    const previous=await tx.one('SELECT id,state FROM jobs WHERE message_id=$1 ORDER BY created_at DESC LIMIT 1',[message.id]);
    let id;
    if(previous && ['failed','cancelled','uncertain'].includes(previous.state)){
      id=previous.id;
      await tx.query("UPDATE jobs SET state='authorized',batch_id=$2,error=NULL,deadline=NULL,dispatched_at=NULL WHERE id=$1",[id,batch]);
    }else{
      id=randomUUID();
      await tx.query("INSERT INTO jobs(id,message_id,device_id,batch_id,state,created_at) VALUES($1,$2,$3,$4,'authorized',$5)",[id,message.id,message.device_id,batch,now()]);
    }
    await tx.query("UPDATE messages SET state='authorized',error=NULL,attempts=attempts+1,last_attempt_at=$2 WHERE id=$1",[message.id,now()]);
    return id;
  }
  async activeJob(tx,deviceId){return tx.one("SELECT id FROM jobs WHERE device_id=$1 AND state IN ('authorized','dispatched','accepted','printing') LIMIT 1",[deviceId]);}
  async otaRunning(tx,deviceId){return tx.one("SELECT id FROM ota_deployments WHERE device_id=$1 AND state NOT IN ('success','rolled_back','failed','uncertain')",[deviceId]);}
  // Firmware (0.2–0.4) confirms an update once it reaches the cloud, but only reports
  // "success" at its next start. A printer that restarted after receiving the update and
  // now runs that version, with no rollback reported in the same poll, passed its trial.
  async confirmOta(deviceId,state) {
    if(!state?.fw)return;
    const pending=await this.db.one("SELECT o.id,r.version FROM ota_deployments o JOIN releases r ON r.id=o.release_id JOIN commands c ON c.id=o.command_id JOIN devices d ON d.id=o.device_id WHERE o.device_id=$1 AND o.state NOT IN ('success','rolled_back','failed') AND c.sent_at IS NOT NULL AND d.connected_at>c.sent_at AND r.version=$2 AND r.board=$3 ORDER BY o.created_at DESC LIMIT 1",[deviceId,String(state.fw),String(state.board||'')]);
    if(!pending)return;
    const done=await this.db.one("UPDATE ota_deployments SET state='success',error=NULL WHERE id=$1 AND state NOT IN ('success','rolled_back','failed') RETURNING id",[pending.id]);
    if(done)this.log(deviceId,'info',`Firmware-update ${pending.version}: draait na de herstart en is verbonden (geslaagd).`);
  }
  // Release pending personal mail: 'short' = oldest, 'double'/'all' = everything waiting.
  async release(tx,device,mode,source) {
    if(!deviceReady(device)){this.log(device.id,'warn',`${source}: niet geprint, printer is ${!deviceAvailable(device)?'offline':device.state.paper==='out'?'zonder papier':'bezig'}.`);return 0;}
    if(await this.activeJob(tx,device.id)){this.log(device.id,'info',`${source}: genegeerd, er wordt al geprint.`);return 0;}
    if(await this.otaRunning(tx,device.id)){this.log(device.id,'info',`${source}: genegeerd, firmware-update bezig.`);return 0;}
    const messages=mode==='short'
      ?[await tx.one("SELECT * FROM messages WHERE device_id=$1 AND kind='personal' AND state='pending' ORDER BY position LIMIT 1",[device.id])].filter(Boolean)
      :await tx.rows("SELECT * FROM messages WHERE device_id=$1 AND kind='personal' AND state='pending' ORDER BY position",[device.id]);
    if(!messages.length){this.log(device.id,'info',`${source}: geen post in de wachtrij.`);return 0;}
    const batch=randomUUID();
    await tx.query('INSERT INTO batches(id,device_id,kind,created_at) VALUES($1,$2,$3,$4)',[batch,device.id,mode,now()]);
    for(const message of messages)await this.makeJob(tx,message,batch);
    await this.audit(tx,device.id,`release_${mode}`,batch);
    await this.led(tx,device.id);
    this.log(device.id,'info',`${source}: ${messages.length} bericht${messages.length===1?'':'en'} naar de printer.`);
    return messages.length;
  }
  async authorize(tx,device,event) {
    if(event.queued!==false || Number(event.age_ms)!==0)return;
    if(event.press==='long')return this.waveFromButton(tx,device);
    if(!['short','double'].includes(event.press))return;
    // Mail always comes first; with nothing waiting, a short press answers a wave.
    if(event.press==='short' && !(await tx.one("SELECT id FROM messages WHERE device_id=$1 AND kind='personal' AND state='pending' LIMIT 1",[device.id])) && await this.waveBack(tx,device))return;
    await this.release(tx,device,event.press,event.press==='short'?'Knop (kort)':'Knop (dubbel)');
  }
  // Auto-print: one message at a time, at most three automatic attempts per message.
  async autoAuthorize(tx,deviceId) {
    const d=await tx.one('SELECT * FROM devices WHERE id=$1',[deviceId]);
    if(!d?.auto_print || !d.owner_id || !deviceReady(d) || quietNow(d.prefs))return false;
    if(await this.activeJob(tx,deviceId) || await this.otaRunning(tx,deviceId))return false;
    const message=await tx.one("SELECT * FROM messages WHERE device_id=$1 AND kind='personal' AND state='pending' AND attempts<3 AND last_attempt_at<$2 ORDER BY position LIMIT 1",[deviceId,now()-30000]);
    if(!message)return false;
    const batch=randomUUID();
    await tx.query("INSERT INTO batches(id,device_id,kind,created_at) VALUES($1,$2,'auto',$3)",[batch,deviceId,now()]);
    await this.makeJob(tx,message,batch);
    await this.led(tx,deviceId);
    this.log(deviceId,'info',`Automatisch printen: bericht ${short(message.id)} (poging ${Number(message.attempts)+1}).`);
    return true;
  }
  // A failed attempt never blocks the printer. Personal mail goes back into the queue
  // (the LED stays on, the next press prints it again); setup slips are dropped.
  async stopBatch(tx,job,error,uncertain=false) {
    await tx.query("UPDATE commands SET state='cancelled',error=$2 WHERE job_id=$1 AND state IN ('queued','sending')",[job.id,error]);
    await tx.query("UPDATE jobs SET state='failed',error=$2 WHERE id=$1",[job.id,error]);
    const message=await tx.one('SELECT * FROM messages WHERE id=$1',[job.message_id]);
    if(message && !['printed','discarded'].includes(message.state)){
      if(message.kind==='personal')await tx.query("UPDATE messages SET state='pending',error=$2 WHERE id=$1",[message.id,error]);
      else{await tx.query("UPDATE messages SET state='discarded',error=$2 WHERE id=$1",[message.id,error]);await this.scheduleDelete(tx,message.render_id);}
    }
    if(job.batch_id) {
      await tx.query("UPDATE batches SET state='stopped' WHERE id=$1",[job.batch_id]);
      const rest=await tx.rows("UPDATE jobs SET state='cancelled' WHERE batch_id=$1 AND state='authorized' RETURNING id,message_id",[job.batch_id]);
      for(const row of rest)await tx.query("UPDATE messages SET state='pending' WHERE id=$1 AND state='authorized'",[row.message_id]);
    }
    const what=message?.kind==='claim'?'Claimbon':message?.kind==='calibration'?'Testbon':'Bericht';
    this.log(job.device_id,uncertain?'warn':'error',`${what} ${short(job.id)} mislukt: ${error}${uncertain?' (mogelijk deels geprint)':''}${message?.kind==='personal'?' — staat weer in de wachtrij':message?.kind==='claim'?' — druk op de knop voor een nieuwe bon':''}`);
    await this.led(tx,job.device_id);
  }
  async discardTx(tx,message,reason='discarded') {
    requireThat(!printingStates.includes(message.state),409,'Dit bericht wordt nu geprint. Wacht even.');
    const jobs=await tx.rows("SELECT * FROM jobs WHERE message_id=$1 AND state='authorized'",[message.id]);
    for(const job of jobs){
      await tx.query("UPDATE jobs SET state='cancelled',error=$2 WHERE id=$1",[job.id,reason]);
      await tx.query("UPDATE commands SET state='cancelled',error=$2 WHERE job_id=$1 AND state IN ('queued','sending')",[job.id,reason]);
    }
    await tx.query("UPDATE messages SET state='discarded',error=$2 WHERE id=$1",[message.id,reason]);
    if(reason==='withdrawn')await tx.query('DELETE FROM message_previews WHERE message_id=$1',[message.id]);
    await this.scheduleDelete(tx,message.render_id);
    await this.led(tx,message.device_id);
  }
  // The print file of a channel issue is shared: it goes once everybody is done with it.
  async scheduleDelete(tx,renderId) {
    if(!renderId)return;
    await tx.query(`INSERT INTO deletions(render_id,created_at) SELECT $1::text,$2::bigint WHERE NOT EXISTS(SELECT 1 FROM renders r WHERE r.id=$1 AND r.purpose='issue' AND (
      EXISTS(SELECT 1 FROM channel_issues i WHERE i.render_id=r.id AND i.state='sending') OR EXISTS(SELECT 1 FROM messages m WHERE m.render_id=r.id AND m.state NOT IN ('printed','discarded')))) ON CONFLICT DO NOTHING`,[renderId,now()]);
  }
  // The firmware reports printed: trust it, also for an attempt that already timed out.
  async complete(tx,job) {
    if(job.state==='printed')return;
    await tx.query("UPDATE jobs SET state='printed',error=NULL WHERE id=$1",[job.id]);
    const message=await tx.one("UPDATE messages SET state='printed',printed_at=$2,error=NULL WHERE id=$1 RETURNING *",[job.message_id,now()]);
    await tx.query("UPDATE commands SET payload=payload-'bitmap',state='completed' WHERE job_id=$1",[job.id]);
    if(message){
      await this.scheduleDelete(tx,message.render_id);
      if(message.kind==='personal' && !message.issue_id)await this.notify(tx,message.sender_id,'device_reported_printed');
    }
    if(job.batch_id && !(await tx.one("SELECT id FROM jobs WHERE batch_id=$1 AND state='authorized'",[job.batch_id])))await tx.query("UPDATE batches SET state='complete' WHERE id=$1",[job.batch_id]);
    this.log(job.device_id,'info',`${message?.kind==='claim'?'Claimbon':message?.kind==='calibration'?'Testbon':'Bericht'} ${short(job.id)} geprint.`);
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
        if(context.httpBootId&&payload.led?.effect&&!ledDeclared({state:payload})){
          const [effect,color=GREEN]=String(d.desired_led||'off').split('|');
          // The state snapshot can trail the commands by a second or two, so a mismatch only
          // counts once no LED command is queued or was sent in the last 10 seconds.
          const mismatch=payload.led.effect!==effect || (effect!=='off' && payload.led.color && String(payload.led.color).toUpperCase()!==color);
          if(mismatch && !(await tx.one("SELECT id FROM commands WHERE device_id=$1 AND type='led' AND (state='queued' OR (state IN ('sending','acked') AND sent_at>$2)) LIMIT 1",[deviceId,now()-10000]))){
            // LED operations are idempotent and can be reconciled after a lost response.
            await tx.query("UPDATE commands SET state='cancelled',error='led_reconciled' WHERE device_id=$1 AND type='led' AND state IN ('queued','sending')",[deviceId]);
            await tx.query('UPDATE devices SET last_led=NULL WHERE id=$1',[deviceId]);
          }
        }
        const reboot=!context.httpBootId && payload.uptime_ms+2000<Number(d.last_uptime);
        await tx.query('UPDATE devices SET state=$2,state_at=$3,last_uptime=$4,boot_epoch=boot_epoch+$5 WHERE id=$1',[deviceId,JSON.stringify(payload),now(),payload.uptime_ms,reboot?1:0]);
        if(Number(d.state_at)===0 || reboot){
          const reason=resetReasons[payload.reset_reason]??payload.reset_reason??'?';
          this.log(deviceId,payload.reset_reason===9||payload.reset_reason===4?'warn':'info',`Online: firmware ${payload.fw||'?'} (${payload.board||'?'}), herstart door ${reason}, wifi "${payload.ssid||'?'}" ${payload.rssi??'?'} dBm, ${Math.round((payload.free_heap||0)/1024)} kB vrij, papier ${payload.paper}, CTS ${payload.printer_cts||'?'}.`);
          if(payload.reset_reason===9)this.log(deviceId,'warn','Brown-out: de voeding zakte in. Gebruik een sterkere 5V-voeding (2A+).');
        }else if(d.state?.paper && d.state.paper!==payload.paper)this.log(deviceId,payload.paper==='out'?'warn':'info',`Papier: ${d.state.paper} → ${payload.paper}`);
        if(reboot){
          const jobs=await tx.rows("SELECT * FROM jobs WHERE device_id=$1 AND state IN ('dispatched','accepted','printing')",[deviceId]);
          for(const j of jobs)await this.stopBatch(tx,j,'device_rebooted',true);
        }
        // Power saving (ESC 7) is unknown to the EM5820, which prints it as "dx" above every slip.
        // The site can no longer switch it on; a printer that still has it gets it switched off.
        const heat=payload.settings?.heat;
        if(heat?.enabled && Number(heat.dots)<=3 && payload.printer==='idle' && !(await this.activeJob(tx,deviceId)) && !(await tx.one("SELECT id FROM commands WHERE device_id=$1 AND type='config' AND (state='queued' OR created_at>$2) LIMIT 1",[deviceId,now()-3600000]))){
          await this.addCommand(tx,deviceId,'config',{heat:{enabled:false,dots:11,time:120,interval:40}});
          this.log(deviceId,'info','Zuinig printen gaat vanzelf uit: deze printer kent het niet en drukt er "dx" door af.');
        }
        await this.led(tx,deviceId);
      });
      return;
    }
    if(topic!=='event' || retained || !['button','job','ack','ota'].includes(payload.type) || !Number.isSafeInteger(payload.seq) || payload.seq<1 || !Number.isSafeInteger(payload.uptime_ms) || payload.uptime_ms<0)return;
    let unclaimedPress=false;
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
        if(!device.owner_id){
          this.log(deviceId,'info',`Knop (${payload.press}) op printer zonder eigenaar.`);
          unclaimedPress=payload.queued===false && payload.age_ms===0 && ['short','double'].includes(payload.press);
          return;
        }
        await this.authorize(tx,device,payload);
      } else if(payload.type==='ack') {
        const command=await tx.one('SELECT * FROM commands WHERE id=$1 AND device_id=$2',[payload.cmd_id,deviceId]);
        if(!command || ['completed','acked','rejected'].includes(command.state))return;
        await tx.query('UPDATE commands SET state=$2,ack_at=$3,error=$4 WHERE id=$1',[command.id,payload.ok?'acked':'rejected',now(),payload.ok?null:String(payload.error||'rejected').slice(0,100)]);
        if(command.type==='led' && !payload.ok)await tx.query('UPDATE devices SET last_led=NULL WHERE id=$1',[deviceId]);
        // A refused update (busy, board mismatch) ends now instead of blocking the next one for 10 minutes.
        if(command.type==='ota' && !payload.ok)await tx.query("UPDATE ota_deployments SET state='failed',error=$2 WHERE command_id=$1 AND state NOT IN ('success','rolled_back','failed','uncertain')",[command.id,String(payload.error||'rejected').slice(0,100)]);
        if(!payload.ok)this.log(deviceId,'warn',`Commando ${command.type} geweigerd: ${payload.error||'onbekend'}`);
        else if(command.type!=='led')this.log(deviceId,'info',`Commando ${command.type} ontvangen${payload.note?` (${payload.note})`:''}.`);
        if(command.job_id){
          const job=await tx.one('SELECT * FROM jobs WHERE id=$1',[command.job_id]);
          if(!job || job.state==='printed')return;
          if(!payload.ok){if(printingStates.includes(job.state))await this.stopBatch(tx,job,String(payload.error||'rejected').slice(0,100));}
          // A duplicate ack is always followed by the firmware's own job events.
          else if(payload.note!=='duplicate' && job.state==='dispatched'){
            await tx.query("UPDATE jobs SET state='accepted' WHERE id=$1",[job.id]);
            await tx.query("UPDATE messages SET state='accepted' WHERE id=$1 AND state='dispatched'",[job.message_id]);
          }
        }
      } else if(payload.type==='job') {
        const job=await tx.one('SELECT * FROM jobs WHERE id=$1 AND device_id=$2',[payload.job_id,deviceId]);
        if(!job || job.state==='printed')return;
        if(payload.status==='printed')await this.complete(tx,job);
        else if(payload.status==='printing' && ['dispatched','accepted'].includes(job.state)) {
          await tx.query("UPDATE jobs SET state='printing' WHERE id=$1",[job.id]);
          await tx.query("UPDATE messages SET state='printing' WHERE id=$1",[job.message_id]);
          this.log(deviceId,'info',`Printen begonnen: ${short(job.id)}.`);
        } else if(payload.status==='failed' && printingStates.includes(job.state))await this.stopBatch(tx,job,String(payload.error||'unknown_error').slice(0,100),['download_incomplete','printer_busy'].includes(payload.error));
      } else if(payload.type==='ota') {
        if(!['downloading','verifying','rebooting','success','rolled_back','failed'].includes(payload.status))return;
        this.log(deviceId,['failed','rolled_back'].includes(payload.status)?'error':'info',`Firmware-update ${payload.version||''}: ${payload.status}${payload.error?` (${payload.error})`:''}`);
        if(context.httpBootId)await tx.query("UPDATE ota_deployments SET state=$2,error=$3 WHERE device_id=$1 AND state NOT IN ('success','rolled_back','failed') AND release_id IN (SELECT id FROM releases WHERE version=$4 AND board=$5)",[deviceId,payload.status,payload.error?String(payload.error).slice(0,100):null,payload.version||'',payload.board||'']);
        else await tx.query("UPDATE ota_deployments SET state=$2,error=$3 WHERE device_id=$1 AND state NOT IN ('success','rolled_back','failed')",[deviceId,payload.status,payload.error?String(payload.error).slice(0,100):null]);
      }
    });
    if(unclaimedPress)await this.issueClaim(deviceId,'button');
  }
  async dispatchCandidates(deviceId=null,bootId=null) {
    return this.db.tx(async tx=>{
      const stale=await tx.rows("SELECT * FROM jobs WHERE state IN ('dispatched','accepted','printing') AND deadline<$1",[now()]);
      for(const j of stale)await this.stopBatch(tx,j,'terminal_event_timeout',true);
      const devices=deviceId?await tx.rows('SELECT * FROM devices WHERE online=TRUE AND id=$1',[deviceId]):await tx.rows('SELECT * FROM devices WHERE online=TRUE');
      if(bootId)requireThat(devices[0]?.http_boot_id===bootId,403,'Device-boot gewijzigd.');
      for(const d of devices) {
        if(d.auto_print)await this.autoAuthorize(tx,d.id);
        if(!deviceReady(d) || await tx.one("SELECT id FROM jobs WHERE device_id=$1 AND state IN ('dispatched','accepted','printing')",[d.id]))continue;
        if(await this.otaRunning(tx,d.id))continue;
        const job=await tx.one("SELECT j.*,m.render_id,m.height,m.sender_id,m.recipient_id,m.group_id,m.issue_id,m.channel_id,m.kind,m.position FROM jobs j JOIN messages m ON m.id=j.message_id JOIN batches b ON b.id=j.batch_id WHERE j.device_id=$1 AND j.state='authorized' AND b.state='active' ORDER BY m.position LIMIT 1",[d.id]);
        if(!job)continue;
        if(job.kind==='personal'){
          const allowed=job.issue_id?await this.mayPrintIssue(tx,job):await this.mayMail(tx,job.sender_id,job.recipient_id,job.group_id);
          if(!allowed){await this.discardTx(tx,{id:job.message_id,device_id:d.id,render_id:job.render_id,state:'authorized'},job.issue_id?'unsubscribed':'friendship_revoked');continue;}
        }
        try {validateBitmap(p.bitmap_width_px,job.height,await this.storage.get(job.render_id));}
        catch {await this.stopBatch(tx,job,'bitmap_missing_or_invalid');continue;}
        const expires=now()+30*60000;
        const url=`${this.config.publicUrl}/files/${job.render_id}.bin?e=${expires}&s=${signature(this.config.downloadSecret,job.render_id,expires)}`;
        await tx.query("UPDATE jobs SET state='dispatched',dispatched_at=$2,deadline=$3 WHERE id=$1",[job.id,now(),now()+Math.ceil(job.height*.08+60)*1000]);
        await tx.query("UPDATE messages SET state='dispatched' WHERE id=$1",[job.message_id]);
        // The blank lines to tear off go as plain LFs in `text`: the EM5820 ignores ESC d
        // (what feed_lines sends), so slips ended right at the head. Every firmware prints text after the bitmap.
        const commandId=await this.addCommand(tx,d.id,'print',{job_id:job.id,bitmap:{url,width:p.bitmap_width_px,height:job.height},text:'\n'.repeat(p.feed_lines),feed_lines:0},job.id);
        await tx.query("INSERT INTO attempts(id,job_id,command_id,created_at,state) VALUES($1,$2,$3,$4,'dispatch_intent')",[randomUUID(),job.id,commandId,now()]);
        this.log(d.id,'info',`Printopdracht verstuurd: ${job.kind==='claim'?'claimbon':job.kind==='calibration'?'testbon':'bericht'} ${short(job.id)} (${job.height} rijen, ~${Math.round(estimatedLength(job.height))} mm).`);
        await this.led(tx,d.id);
      }
      const commands=await tx.rows("SELECT c.* FROM commands c JOIN devices d ON d.id=c.device_id WHERE c.state='queued' AND d.online=TRUE"+(deviceId?' AND c.device_id=$1':'')+" ORDER BY CASE WHEN c.type='print' THEN 0 ELSE 1 END,c.created_at,c.id",deviceId?[deviceId]:[]);
      const selected=[], counts=new Map();
      for(const c of commands) {
        if(c.job_id){
          const eligible=await tx.one("SELECT j.id FROM jobs j JOIN batches b ON b.id=j.batch_id WHERE j.id=$1 AND j.state='dispatched' AND b.state='active'",[c.job_id]);
          if(!eligible){await tx.query("UPDATE commands SET state='cancelled',error='job_not_deliverable' WHERE id=$1",[c.id]);continue;}
        }
        const d=devices.find(d=>d.id===c.device_id);
        // A `led_state` printer gets its LED in the poll reply; the command is only a record.
        if(c.type==='led' && ledDeclared(d)){await tx.query("UPDATE commands SET state='completed',error='declared',sent_at=$2 WHERE id=$1",[c.id,now()]);continue;}
        const count=counts.get(c.device_id)||0;
        if(count>=4)continue;
        if(!deviceAvailable(d))continue;
        counts.set(c.device_id,count+1);
        // Persist before any network operation. Never replay a 'sending' print intent.
        await tx.query("UPDATE commands SET state='sending',sent_at=$2 WHERE id=$1",[c.id,now()]);
        if(!['led','print'].includes(c.type))this.log(c.device_id,'info',`Commando verstuurd: ${c.type}.`);
        selected.push(c);
      }
      return selected;
    });
  }
  // Recipient actions on their own queue, from the website.
  async resolve(userId,messageId,action,acceptRisk=false) {
    const result=await this.db.tx(async tx=>{
      const m=await tx.one("SELECT * FROM messages WHERE id=$1 AND recipient_id=$2 AND kind='personal'",[messageId,userId]);
      requireThat(m,404,'Post niet gevonden.');
      const job=await tx.one('SELECT * FROM jobs WHERE message_id=$1 ORDER BY created_at DESC LIMIT 1',[m.id]);
      if(action==='discard')await this.discardTx(tx,m);
      else if(action==='print'){
        requireThat(m.state==='pending',409,'Dit bericht wacht niet meer.');
        const d=await tx.one('SELECT * FROM devices WHERE id=$1',[m.device_id]);
        requireThat(deviceReady(d),409,'Je printer is niet klaar (offline, bezig of papier op).');
        requireThat(!(await this.activeJob(tx,d.id)),409,'Je printer is al aan het printen.');
        const batch=randomUUID();
        await tx.query("INSERT INTO batches(id,device_id,kind,created_at) VALUES($1,$2,'web',$3)",[batch,d.id,now()]);
        await this.makeJob(tx,m,batch);
        this.log(d.id,'info',`Printen via de website: bericht ${short(m.id)}.`);
      } else if(action==='printed') {
        requireThat(!['printed','discarded'].includes(m.state),409,'Dit bericht is al afgehandeld.');
        requireThat(acceptRisk,400,'Bevestig dat het op papier staat.');
        if(job && job.state!=='printed')await tx.query("UPDATE jobs SET state='cancelled',error='owner_confirmed_physical_output' WHERE id=$1",[job.id]);
        await tx.query("UPDATE messages SET state='discarded',error='owner_confirmed_physical_output',printed_at=$2 WHERE id=$1",[m.id,now()]);
        await this.scheduleDelete(tx,m.render_id);
      } else if(action==='retry') {
        requireThat(['failed','uncertain','pending'].includes(m.state),409,'Deze post wacht niet op herstel.');
        await tx.query("UPDATE messages SET state='pending',error=NULL WHERE id=$1",[m.id]);
      } else requireThat(false,400,'Ongeldige actie.');
      await this.audit(tx,userId,`message_${action}`,m.id);
      await this.led(tx,m.device_id);
      return {ok:true};
    });
    await this.flushLogs();
    return result;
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
      await tx.query('DELETE FROM device_logs WHERE at<$1',[now()-14*86400000]);
      await tx.query('DELETE FROM notifications WHERE created_at<$1',[now()-90*86400000]);
      await tx.query("UPDATE ota_deployments SET state='uncertain' WHERE state NOT IN ('success','rolled_back','failed','uncertain') AND created_at<$1",[now()-10*60000]);
      const historical=await tx.rows("SELECT id FROM messages WHERE state IN ('printed','discarded') AND render_id IS NULL AND created_at<$1",[now()-90*86400000]);
      for(const m of historical){
        await tx.query('DELETE FROM attempts WHERE job_id IN (SELECT id FROM jobs WHERE message_id=$1)',[m.id]);
        await tx.query('DELETE FROM commands WHERE job_id IN (SELECT id FROM jobs WHERE message_id=$1)',[m.id]);
        await tx.query('DELETE FROM jobs WHERE message_id=$1',[m.id]);
        await tx.query('DELETE FROM message_previews WHERE message_id=$1',[m.id]);
        await tx.query('DELETE FROM messages WHERE id=$1',[m.id]);
      }
      await tx.query("DELETE FROM channel_issues i WHERE i.state<>'sending' AND i.created_at<$1 AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.issue_id=i.id)",[now()-90*86400000]);
      await tx.query('DELETE FROM batches WHERE NOT EXISTS(SELECT 1 FROM jobs WHERE batch_id=batches.id) AND created_at<$1',[now()-86400000]);
      await tx.query('DELETE FROM claims WHERE expires<$1',[now()-86400000]);
      await tx.query("DELETE FROM commands WHERE job_id IS NULL AND state NOT IN ('queued','sending') AND created_at<$1 AND NOT EXISTS(SELECT 1 FROM ota_deployments WHERE command_id=commands.id)",[now()-30*86400000]);
    });
    await this.flushDeletions();
    await this.flushLogs();
    await this.storage.sweepOrphans(this.db);
  }
  async flushDeletions(){
    const deletions=await this.db.rows('SELECT * FROM deletions WHERE tries<20 LIMIT 100');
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
// Feature modules add their methods to the service; they share its database and helpers.
Object.assign(PostFaxService.prototype, waveMethods, groupMethods, channelMethods);
