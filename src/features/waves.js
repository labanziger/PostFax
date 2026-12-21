// Waves ("zwaai"): a friend's printer glows pink for a few minutes. Sent from the app, or
// with a long press on your own printer; a short press while it glows waves back.
//
// A feature module: its methods are added to PostFaxService (service.js), so `this` is the
// service, and its routes are registered by createApp (api.js).
import { randomUUID } from 'node:crypto';
import { requireThat } from '../security.js';
// Circular on purpose: service.js loads this module, and deviceAvailable is only used
// inside methods, after both modules have finished loading.
import { deviceAvailable } from '../service.js';

export const WAVE_GLOW_MS = 180000;
const WAVE = '#FF2E88';
const now = () => Date.now();
const pair = (a,b) => [a,b].sort();

export const waveMethods = {
  // A wave ("zwaai"): the friend's printer glows pink for a few minutes. Sent from the app,
  // or with a long press on your own printer; a short press while it glows waves back.
  // Pure LED commands, so it works on every firmware that speaks the HTTPS protocol.
  async waveTx(tx,fromId,toId,via) {
    const [a,b]=pair(fromId,toId);
    if(fromId===toId || !(await tx.one("SELECT a FROM relationships WHERE a=$1 AND b=$2 AND state='accepted'",[a,b])))return {ok:false,reason:'not_friends'};
    const recent=await tx.one('SELECT count(*) FILTER (WHERE created_at>$3)::int AS burst,count(*)::int AS hour FROM waves WHERE from_user=$1 AND to_user=$2 AND created_at>$4',[fromId,toId,now()-4000,now()-3600000]);
    if(recent.burst || recent.hour>=60)return {ok:false,reason:'too_fast'};
    const target=await tx.one('SELECT * FROM devices WHERE owner_id=$1 AND designated=TRUE ORDER BY created_at LIMIT 1',[toId]);
    const delivered=deviceAvailable(target);
    // Mail beats waves: while post waits or prints, the printer keeps showing green (and a
    // press prints). led() lights the glow once the base goes back to off.
    const later=delivered && String(target.desired_led||'off').split('|')[0]!=='off';
    if(delivered && !later)await this.addCommand(tx,target.id,'led',{effect:'breathe',color:WAVE,brightness:255,period_ms:1400,duration_ms:WAVE_GLOW_MS});
    // Answering ends the glow of their wave on your own printer: a short pink pulse replaces it.
    const glowing=await this.unansweredWave(tx,fromId,toId);
    await tx.query('UPDATE waves SET seen_at=$3 WHERE from_user=$1 AND to_user=$2 AND seen_at IS NULL',[toId,fromId,now()]);
    const own=await tx.one('SELECT * FROM devices WHERE owner_id=$1 AND designated=TRUE ORDER BY created_at LIMIT 1',[fromId]);
    if(deviceAvailable(own) && (glowing || via!=='app'))await this.addCommand(tx,own.id,'led',{effect:'pulse',color:WAVE,brightness:255,period_ms:1200,duration_ms:1200});
    const id=randomUUID();
    await tx.query('INSERT INTO waves(id,from_user,to_user,via,delivered,created_at) VALUES($1,$2,$3,$4,$5,$6)',[id,fromId,toId,via,delivered,now()]);
    const [from,to]=await Promise.all([tx.one('SELECT username FROM users WHERE id=$1',[fromId]),tx.one('SELECT username FROM users WHERE id=$1',[toId])]);
    if(target)this.log(target.id,'info',`Zwaai van @${from?.username||'?'}${delivered?'':' (printer offline: alleen in de app)'}.`);
    if(own && via!=='app')this.log(own.id,'info',`Knop: ${via==='button_reply'?'teruggezwaaid':'gezwaaid'} naar @${to?.username||'?'}${delivered?'':' (die printer is offline)'}.`);
    return {ok:true,id,delivered,later,printer:!!target};
  },
  async wave(fromId,toId) {
    const result=await this.db.tx(tx=>this.waveTx(tx,fromId,toId,'app'));
    await this.flushLogs();
    requireThat(result.reason!=='not_friends',403,'Je kunt alleen naar vrienden zwaaien.');
    requireThat(result.ok,429,'Rustig aan, je zwaaide net al.');
    return {delivered:result.delivered,later:result.later,printer:result.printer};
  },
  // Long press: wave to the friend you were most recently in touch with.
  // The owner can pick a fixed friend instead (Printer → Instellingen); that choice only
  // counts while they are still friends.
  async waveFromButton(tx,device) {
    if(!device.owner_id)return;
    const pick=device.prefs?.wave_to?String(device.prefs.wave_to):null;
    const chosen=pick?await tx.one(`SELECT u.id,u.username FROM relationships r JOIN users u ON u.id=$3
      WHERE r.a=$1 AND r.b=$2 AND r.state='accepted'`,[...pair(device.owner_id,pick),pick]):null;
    const friend=chosen||await tx.one(`SELECT u.id,u.username FROM relationships r JOIN users u ON u.id=CASE WHEN r.a=$1 THEN r.b ELSE r.a END
      WHERE (r.a=$1 OR r.b=$1) AND r.state='accepted'
      ORDER BY GREATEST(
        coalesce((SELECT max(m.created_at) FROM messages m WHERE m.kind='personal' AND ((m.sender_id=$1 AND m.recipient_id=u.id) OR (m.sender_id=u.id AND m.recipient_id=$1))),0),
        coalesce((SELECT max(w.created_at) FROM waves w WHERE (w.from_user=$1 AND w.to_user=u.id) OR (w.from_user=u.id AND w.to_user=$1)),0)) DESC,u.display_name LIMIT 1`,[device.owner_id]);
    if(!friend){this.log(device.id,'info','Knop lang: nog geen vrienden om naar te zwaaien.');return;}
    const result=await this.waveTx(tx,device.owner_id,friend.id,'button');
    if(!result.ok)this.log(device.id,'info',`Knop lang: zwaai naar @${friend.username} overgeslagen (net al gezwaaid).`);
  },
  // The newest wave to `userId` that still glows on their printer and was not answered.
  async unansweredWave(tx,userId,fromId=null) {
    return tx.one(`SELECT w.from_user,w.created_at FROM waves w WHERE w.to_user=$1 AND w.delivered=TRUE AND w.created_at>$2 AND ($3::text IS NULL OR w.from_user=$3)
      AND NOT EXISTS (SELECT 1 FROM waves r WHERE r.from_user=w.to_user AND r.to_user=w.from_user AND r.created_at>=w.created_at)
      ORDER BY w.created_at DESC LIMIT 1`,[userId,now()-WAVE_GLOW_MS,fromId]);
  },
  // Relight the glow of an unanswered wave for the time it has left.
  async glowWave(tx,device) {
    const wave=await this.unansweredWave(tx,device.owner_id);
    const left=wave?Number(wave.created_at)+WAVE_GLOW_MS-now():0;
    if(left<5000)return;
    await this.addCommand(tx,device.id,'led',{effect:'breathe',color:WAVE,brightness:255,period_ms:1400,duration_ms:left});
  },
  // Short press within the glow of an unanswered wave: wave back.
  async waveBack(tx,device) {
    if(!device.owner_id)return false;
    const wave=await this.unansweredWave(tx,device.owner_id);
    if(!wave)return false;
    return (await this.waveTx(tx,device.owner_id,wave.from_user,'button_reply')).ok;
  }
};

export function waveRoutes(app,{service,db,auth,requestLimiter,asyncRoute,uuid}) {
  const wavesOf=userId=>db.rows("SELECT w.id,w.via,w.delivered,w.created_at,w.seen_at,CASE WHEN w.to_user=$1 THEN 'in' ELSE 'out' END AS direction,u.id AS friend_id,u.username,u.display_name FROM waves w JOIN users u ON u.id=CASE WHEN w.to_user=$1 THEN w.from_user ELSE w.to_user END WHERE w.to_user=$1 OR w.from_user=$1 ORDER BY w.created_at DESC LIMIT 20",[userId]);
  app.post('/api/friends/:id/wave',auth,requestLimiter(120,3600000),asyncRoute(async(req,res)=>{uuid.parse(req.params.id);res.json(await service.wave(req.user.id,req.params.id));}));
  app.get('/api/waves',auth,asyncRoute(async(req,res)=>res.json(await wavesOf(req.user.id))));
  app.post('/api/waves/seen',auth,asyncRoute(async(req,res)=>{await db.query('UPDATE waves SET seen_at=$2 WHERE to_user=$1 AND seen_at IS NULL',[req.user.id,Date.now()]);res.json({ok:true});}));
  return {wavesOf};
}
