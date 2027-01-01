// Channels ("abonnementen" on the site, run from the "Redactie"): people subscribe, and what an
// editor posts comes out of every subscriber's printer. Posting works from the editor on the
// site, or from a script with a key that fits one channel (channelPostRouter).
//
// A feature module like groups.js: `this` in the methods is the service (service.js).
import express from 'express';
import sharp from 'sharp';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError, hash, requireThat, secret } from '../security.js';
import { printerProfile as p } from '../profile.js';
import { threshold, pack } from '../../public/raster-core.js';

const now = () => Date.now();
const DAY = 86400000;
const linkCode = () => randomBytes(12).toString('hex');
const stoppable = "('pending','authorized','failed','uncertain')";
// Blocked either way: these two never get each other's post.
const blocked = (a,b) => `EXISTS(SELECT 1 FROM relationships r WHERE r.state='blocked' AND ((r.a=${a} AND r.b=${b}) OR (r.a=${b} AND r.b=${a})))`;
// Subscribers per transaction. Every transaction holds the database-wide lock, so printers
// must get their turn in between.
const CHUNK = 20;

// A finished slip: 384 px wide, printed pixel for pixel. Never scaled, turned or dithered.
// Grey pixels become black or white; `exact` tells the sender whether there were any.
export async function readSlip(bytes) {
  requireThat(Buffer.isBuffer(bytes) && bytes.length,400,'Stuur de PNG zelf mee, met Content-Type: image/png.');
  let meta;
  try{meta=await sharp(bytes).metadata();}catch{meta=null;}
  requireThat(meta?.format==='png',400,'Dit is geen leesbare PNG.');
  requireThat(meta.width===p.bitmap_width_px,400,`De PNG moet precies ${p.bitmap_width_px} pixels breed zijn (deze is ${meta.width}).`);
  requireThat(meta.height<=p.max_bitmap_height_px,400,`De PNG mag hoogstens ${p.max_bitmap_height_px} pixels hoog zijn (deze is ${meta.height}).`);
  let raw;
  try{raw=await sharp(bytes).flatten({background:'white'}).toColourspace('b-w').raw().toBuffer({resolveWithObject:true});}
  catch{throw new AppError(400,'De PNG is beschadigd.');}
  const {data,info}=raw,gray=info.channels===1?data:data.filter((_,i)=>i%info.channels===0);
  return {bytes:Buffer.from(pack(threshold(gray),info.width,info.height).buffer),height:info.height,exact:gray.every(v=>v===0||v===255)};
}

// Who may run channels. While everyone is an admin (ADMIN_MODE is not 'restricted'), being
// one says nothing, so then only the switch in Beheer and ADMIN_USERNAMES count.
export const isMaker = (config,user) => !!user && (!!user.channel_maker || config.adminUsernames.includes(user.username));

export const channelMethods = {
  async channelEditor(tx,channelId,userId,{owner=false}={}) {
    const channel=await tx.one('SELECT c.* FROM channels c JOIN channel_editors e ON e.channel_id=c.id WHERE c.id=$1 AND e.user_id=$2',[channelId,userId]);
    requireThat(channel,404,'Abonnement niet gevonden.');
    requireThat(isMaker(this.config,await tx.one('SELECT username,channel_maker FROM users WHERE id=$1',[userId])),403,'De redactie is alleen voor makers.');
    if(owner)requireThat(channel.owner_id===userId,403,'Alleen de eigenaar van het abonnement kan dit.');
    return channel;
  },
  // What anyone with the link (or, for a public one, the search) may see.
  async channelByCode(tx,code,userId) {
    const channel=await tx.one(`SELECT c.*,u.display_name AS owner_name FROM channels c JOIN users u ON u.id=c.owner_id WHERE c.code=$1
      AND (c.suspended_at IS NULL OR c.owner_id=$2) AND NOT ${blocked('c.owner_id','$2')}`,[String(code),userId]);
    requireThat(channel,404,'Dit abonnement bestaat niet (meer). Vraag om een nieuwe link.');
    return channel;
  },
  async createChannel(userId,{name,description,isPublic,keepDays}) {
    return this.db.tx(async tx=>{
      const id=randomUUID();
      await tx.query('INSERT INTO channels(id,name,description,owner_id,public,code,keep_days,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id,name,description,userId,isPublic,linkCode(),keepDays,now()]);
      await tx.query('INSERT INTO channel_editors(channel_id,user_id,created_at) VALUES($1,$2,$3)',[id,userId,now()]);
      await this.audit(tx,userId,'channel_create',id);
      return {id};
    });
  },
  async subscribe(userId,code) {
    return this.db.tx(async tx=>{
      const c=await this.channelByCode(tx,code,userId);
      requireThat(!c.suspended_at,409,'Dit abonnement staat stil.');
      await tx.query('INSERT INTO channel_subscribers(channel_id,user_id,named,created_at) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[c.id,userId,!c.public,now()]);
      return {id:c.id,name:c.name};
    });
  },
  // Ending a subscription also throws away what still waits. A slip that is printing finishes.
  async unsubscribeTx(tx,channelId,userId) {
    await tx.query('DELETE FROM channel_subscribers WHERE channel_id=$1 AND user_id=$2',[channelId,userId]);
    await this.dropIssues(tx,'m.channel_id=$1 AND m.recipient_id=$2',[channelId,userId],'unsubscribed');
  },
  async dropIssues(tx,where,params,reason,states=stoppable) {
    const rows=await tx.rows(`SELECT m.* FROM messages m WHERE m.issue_id IS NOT NULL AND ${where} AND m.state IN ${states}`,params);
    for(const m of rows)await this.discardTx(tx,m,reason);
    return rows.length;
  },
  // A block between two people also ends their subscriptions to each other's channels.
  async blockChannels(tx,a,b) {
    for(const [reader,owner] of [[a,b],[b,a]])
      for(const s of await tx.rows('SELECT c.id FROM channels c JOIN channel_subscribers s ON s.channel_id=c.id WHERE c.owner_id=$1 AND s.user_id=$2',[owner,reader]))
        await this.unsubscribeTx(tx,s.id,reader);
  },
  // Checked again right before printing: still subscribed, and nobody blocked anybody.
  async mayPrintIssue(tx,message) {
    return !!(await tx.one(`SELECT 1 AS ok FROM channel_subscribers s JOIN channels c ON c.id=s.channel_id
      WHERE s.channel_id=$1 AND s.user_id=$2 AND c.suspended_at IS NULL AND NOT ${blocked('c.owner_id','$2')} AND NOT ${blocked('$3::text','$2')}`,[message.channel_id,message.recipient_id,message.sender_id]));
  },
  // Post one issue. `ref` is the sender's own id: the same ref again returns the first issue
  // (and finishes it, if it stopped halfway) instead of printing twice.
  async publish(channelId,authorId,{bytes,height,ref=null,title='',budgetMs=20000}) {
    requireThat(Number.isInteger(height) && height>=1 && height<=p.max_bitmap_height_px,400,`De bon is te lang (maximaal ${p.max_bitmap_height_px} rijen).`);
    requireThat(bytes.length===height*p.bytes_per_row,400,'Onjuiste afdrukgrootte.');
    const digest=hash(bytes);
    const known=async tx=>{
      const before=ref && await tx.one('SELECT id,digest FROM channel_issues WHERE channel_id=$1 AND ref=$2',[channelId,ref]);
      if(before)requireThat(before.digest===digest,409,`Met id "${ref}" is al een andere bon geplaatst. Gebruik voor een nieuwe bon een nieuw id.`);
      return before;
    };
    let issue=await known(this.db),duplicate=!!issue;
    if(!issue){
      const png=await this.smallPreview(bytes,height),file=await this.storage.put({bytes,height});
      let kept=false;
      try{
        issue=await this.db.tx(async tx=>{
          const c=await tx.one('SELECT * FROM channels WHERE id=$1',[channelId]);
          requireThat(c,404,'Abonnement niet gevonden.');
          requireThat(!c.suspended_at,403,'Dit abonnement is stilgezet door de beheerder van PostFax.');
          const before=await known(tx);
          if(before){duplicate=true;return before;}
          const id=randomUUID(),t=now();
          await tx.query("INSERT INTO renders(id,user_id,height,digest,created_at,expires,purpose) VALUES($1,$2,$3,$4,$5,0,'issue')",[file.id,authorId,height,digest,t]);
          await tx.query("INSERT INTO channel_issues(id,channel_id,author_id,ref,title,digest,height,state,public,render_id,png,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,'sending',$8,$9,$10,$11,$12)",[id,channelId,authorId,ref,title,digest,height,c.public,file.id,png,t,c.keep_days?t+c.keep_days*DAY:null]);
          await this.audit(tx,authorId,'channel_post',id);
          kept=true;
          return {id};
        });
      }finally{if(!kept)await this.storage.delete(file.id).catch(()=>{});}
    }
    // The issue is saved: trouble from here on is not a refusal. Maintenance finishes it.
    try{await this.deliverIssues({channelId,budgetMs});}
    catch(error){console.error('Abonnement bezorgen stopte halverwege:',error.code||error.name);}
    await this.flushLogs();
    return {...await this.issueStatus(issue.id),duplicate};
  },
  // Hand out issues, oldest first, a few subscribers at a time, until done or out of time.
  // Oldest first within a channel keeps slips in the order they were posted.
  async deliverIssues({channelId=null,budgetMs=800}={}) {
    const stop=now()+budgetMs;
    while(now()<stop){
      const issue=await this.db.one("SELECT id FROM channel_issues WHERE state='sending' AND ($1::text IS NULL OR channel_id=$1) ORDER BY seq LIMIT 1",[channelId]);
      if(!issue)return true;
      await this.db.tx(tx=>this.deliverChunk(tx,issue.id));
    }
    return false;
  },
  async deliverChunk(tx,issueId) {
    const i=await tx.one("SELECT i.*,c.name,c.owner_id,c.suspended_at FROM channel_issues i JOIN channels c ON c.id=i.channel_id WHERE i.id=$1 AND i.state='sending'",[issueId]);
    if(!i)return;
    const rows=i.suspended_at?[]:await tx.rows(`SELECT s.user_id,d.id AS device_id,d.auto_print FROM channel_subscribers s JOIN devices d ON d.owner_id=s.user_id AND d.designated=TRUE
      WHERE s.channel_id=$1 AND NOT s.paused AND s.created_at<=$2 AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.issue_id=$3 AND m.recipient_id=s.user_id)
      AND NOT ${blocked('s.user_id','$4::text')} AND NOT ${blocked('s.user_id','$5::text')} ORDER BY s.created_at,s.user_id LIMIT ${CHUNK}`,[i.channel_id,i.created_at,i.id,i.author_id,i.owner_id]);
    for(const r of rows){
      const id=randomUUID();
      await tx.query("INSERT INTO messages(id,sender_id,recipient_id,device_id,render_id,state,height,created_at,send_id,issue_id,channel_id,channel_name) VALUES($1,$2,$3,$4,$5,'pending',$6,$7,$8,$8,$9,$10)",[id,i.author_id,r.user_id,r.device_id,i.render_id,i.height,now(),i.id,i.channel_id,i.name]);
      await this.led(tx,r.device_id,true);
      await this.notify(tx,r.user_id,'mail_waiting');
      this.log(r.device_id,'info',`Nieuwe bon van abonnement "${i.name}" (${i.height} rijen).`);
      if(r.auto_print)await this.autoAuthorize(tx,r.device_id);
    }
    if(rows.length<CHUNK){
      await tx.query("UPDATE channel_issues SET state='sent' WHERE id=$1",[i.id]);
      await this.scheduleDelete(tx,i.render_id);
    }
  },
  async expireIssues() {
    await this.db.tx(tx=>this.dropIssues(tx,'m.issue_id IN (SELECT id FROM channel_issues WHERE expires_at<$1)',[now()],'expired',"('pending')"));
  },
  async withdrawIssue(tx,issue,actor) {
    await tx.query("UPDATE channel_issues SET state='withdrawn',png=NULL WHERE id=$1",[issue.id]);
    const stopped=await this.dropIssues(tx,'m.issue_id=$1',[issue.id],'withdrawn');
    await this.scheduleDelete(tx,issue.render_id);
    await this.audit(tx,actor,'channel_withdraw',issue.id);
    return stopped;
  },
  async removeEditorTx(tx,channel,userId) {
    requireThat(userId!==channel.owner_id,400,'Draag het abonnement eerst over, of hef het op.');
    await tx.query('DELETE FROM channel_editors WHERE channel_id=$1 AND user_id=$2',[channel.id,userId]);
    await tx.query('DELETE FROM channel_keys WHERE channel_id=$1 AND user_id=$2',[channel.id,userId]);
  },
  // Close for good (`remove`), or stop it as an admin until it is restored.
  async stopChannel(tx,channel,{remove=false}={}) {
    if(!remove)await tx.query('UPDATE channels SET suspended_at=$2 WHERE id=$1',[channel.id,now()]);
    const files=await tx.rows("UPDATE channel_issues SET state='sent' WHERE channel_id=$1 AND state='sending' RETURNING render_id",[channel.id]);
    await this.dropIssues(tx,'m.channel_id=$1',[channel.id],'channel_stopped');
    for(const f of files)await this.scheduleDelete(tx,f.render_id);
    if(remove)await tx.query('DELETE FROM channels WHERE id=$1',[channel.id]);
  },
  // Numbers only: a sender never learns whose printer it was.
  async issueStatus(id) {
    const i=await this.db.one(`SELECT i.id,i.channel_id,i.ref,i.title,i.state,i.height,i.created_at,i.expires_at,
      count(m.id)::int AS total,count(m.id) FILTER (WHERE m.state='printed' OR m.error='owner_confirmed_physical_output')::int AS printed,
      count(m.id) FILTER (WHERE m.state NOT IN ('printed','discarded'))::int AS waiting
      FROM channel_issues i LEFT JOIN messages m ON m.issue_id=i.id WHERE i.id=$1 GROUP BY i.id`,[id]);
    requireThat(i,404,'Deze bon is niet gevonden.');
    return issueView(i);
  },
};
// The length is counted like everywhere on the site (paperMm in public/app.js).
const issueView=i=>({id:i.id,ref:i.ref,title:i.title,state:i.state,height:i.height,length_mm:Math.round(i.height/p.rows_per_mm+12.5),created_at:Number(i.created_at),expires_at:i.expires_at==null?null:Number(i.expires_at),
  printers:{total:i.total,printed:i.printed,waiting:i.waiting,stopped:i.total-i.printed-i.waiting}});

const title=z.string().trim().max(80,'Houd de titel onder de 80 tekens.').default('');
const ref=z.string().trim().min(1).max(200,'Houd het id onder de 200 tekens.').optional();

// POST, GET and DELETE /api/post: for scripts. The key says which channel, so there is no
// cookie, session or CSRF here, and a key opens nothing else.
export function channelPostRouter(service) {
  const {db}=service,router=express.Router();
  const route=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
  router.use(route(async(req,res,next)=>{
    res.set('Cache-Control','no-store');
    const match=/^Bearer (pfk_[a-f0-9]{48})$/.exec(req.get('authorization')||'');
    requireThat(match,401,'Stuur de sleutel van je abonnement mee: Authorization: Bearer pfk_…');
    req.key=await db.one('SELECT * FROM channel_keys WHERE token_hash=$1',[hash(match[1])]);
    requireThat(req.key,401,'Sleutel onbekend of ingetrokken.');
    requireThat(isMaker(service.config,await db.one('SELECT username,channel_maker FROM users WHERE id=$1',[req.key.user_id])),403,'Wie deze sleutel maakte, mag geen bonnen meer plaatsen.');
    if(now()-Number(req.key.last_used_at||0)>60000)await db.query('UPDATE channel_keys SET last_used_at=$2 WHERE id=$1',[req.key.id,now()]);
    next();
  }));
  const find=async(tx,req)=>{
    const {id}=z.object({id:z.string({error:'Geef het id van de bon mee (?id=…).'}).min(1)}).parse(req.query);
    const issue=await tx.one('SELECT * FROM channel_issues WHERE channel_id=$1 AND (ref=$2 OR id=$2) ORDER BY (ref IS NOT DISTINCT FROM $2) DESC LIMIT 1',[req.key.channel_id,id]);
    requireThat(issue,404,'Deze bon is niet gevonden.');
    return issue;
  };
  router.post('/',express.raw({type:()=>true,limit:4000000}),route(async(req,res)=>{
    const q=z.object({id:ref,title}).parse(req.query),slip=await readSlip(req.body);
    const result=await service.publish(req.key.channel_id,req.key.user_id,{...slip,ref:q.id??null,title:q.title});
    res.status(result.duplicate?200:201).json({...result,exact:slip.exact});
  }));
  router.get('/',route(async(req,res)=>res.json(await service.issueStatus((await find(db,req)).id))));
  router.delete('/',route(async(req,res)=>{
    const id=await db.tx(async tx=>{const issue=await find(tx,req);if(issue.state!=='withdrawn')await service.withdrawIssue(tx,issue,req.key.user_id);return issue.id;});
    await service.flushLogs();
    res.json(await service.issueStatus(id));
  }));
  return router;
}

export function channelRoutes(app,{service,db,auth,asyncRoute,uuid,admin}) {
  const name=z.string().trim().min(1,'Geef het abonnement een naam.').max(40,'Kies een kortere naam (hoogstens 40 tekens).');
  const settings=z.object({name,description:z.string().trim().max(280,'Houd de omschrijving onder de 280 tekens.').default(''),public:z.boolean(),
    keep_days:z.number({error:'Vul een aantal dagen in.'}).int('Vul hele dagen in.').min(1,'Kies minstens 1 dag.').max(365,'Kies hoogstens 365 dagen.').nullable()});
  // How often and how long, over the last 30 days: what a subscription costs in paper.
  const rhythm=`(SELECT json_build_object('count',count(*),'avg_height',coalesce(round(avg(i.height)),0),'first_at',min(i.created_at),'last_at',max(i.created_at))
    FROM channel_issues i WHERE i.channel_id=c.id AND i.state<>'withdrawn' AND i.created_at>${'$2'}) AS rhythm`;
  const month=()=>now()-30*DAY;
  const readers='(SELECT count(*)::int FROM channel_subscribers s WHERE s.channel_id=c.id) AS subscribers';
  const subscriptionsOf=userId=>db.rows(`SELECT c.id,c.name,c.description,c.code,c.public,c.keep_days,c.suspended_at IS NOT NULL AS suspended,u.display_name AS owner_name,s.paused,${rhythm}
    FROM channel_subscribers s JOIN channels c ON c.id=s.channel_id JOIN users u ON u.id=c.owner_id WHERE s.user_id=$1 ORDER BY c.name,c.created_at`,[userId,month()]);
  // The channels you edit, also the ones you can pick in the editor. `reach`: printers.
  const newsroomOf=async user=>!isMaker(service.config,user)?[]:db.rows(`SELECT c.id,c.name,c.description,c.code,c.public,c.keep_days,c.owner_id,c.suspended_at IS NOT NULL AS suspended,${readers},${rhythm},
    (SELECT count(*)::int FROM channel_subscribers s JOIN devices d ON d.owner_id=s.user_id AND d.designated=TRUE WHERE s.channel_id=c.id AND NOT s.paused) AS reach
    FROM channel_editors e JOIN channels c ON c.id=e.channel_id WHERE e.user_id=$1 ORDER BY c.name,c.created_at`,[user.id,month()]);
  const issuesOf=async(channelId,onlyPublic,limit)=>(await db.rows(`SELECT i.id,i.ref,i.title,i.state,i.height,i.created_at,i.expires_at,u.display_name AS author,
    count(m.id)::int AS total,count(m.id) FILTER (WHERE m.state='printed' OR m.error='owner_confirmed_physical_output')::int AS printed,count(m.id) FILTER (WHERE m.state NOT IN ('printed','discarded'))::int AS waiting
    FROM channel_issues i JOIN users u ON u.id=i.author_id LEFT JOIN messages m ON m.issue_id=i.id WHERE i.channel_id=$1 AND ($2=FALSE OR (i.public AND i.state<>'withdrawn')) GROUP BY i.id,u.display_name ORDER BY i.seq DESC LIMIT $3`,[channelId,onlyPublic,limit]))
    .map(i=>({...issueView(i),author:i.author}));
  const route=(method,path,handler)=>app[method](path,auth,asyncRoute(async(req,res)=>{
    for(const key of ['id','item'])if(req.params[key])uuid.parse(req.params[key]);
    const result=await handler(req,res);
    if(!res.headersSent)res.json(result||{ok:true});
  }));

  // ---------- reading ----------
  route('get','/api/channels/search',req=>{
    const q=String(req.query.q||'').trim().slice(0,48).replace(/[\\%_]/g,'\\$&');
    return db.rows(`SELECT c.id,c.name,c.description,c.code,u.display_name AS owner_name,${readers},${rhythm} FROM channels c JOIN users u ON u.id=c.owner_id
      WHERE c.public AND c.suspended_at IS NULL AND (c.name ILIKE $3 OR c.description ILIKE $3 OR u.display_name ILIKE $3) AND NOT ${blocked('c.owner_id','$1')}
      AND NOT EXISTS(SELECT 1 FROM channel_subscribers s WHERE s.channel_id=c.id AND s.user_id=$1) ORDER BY subscribers DESC,c.name LIMIT 40`,[req.user.id,month(),`%${q}%`]);
  });
  route('get','/api/channels/by-code/:code',async req=>{
    const c=await service.channelByCode(db,req.params.code,req.user.id);
    const [mine,editor,more]=await Promise.all([
      db.one('SELECT paused FROM channel_subscribers WHERE channel_id=$1 AND user_id=$2',[c.id,req.user.id]),
      db.one('SELECT user_id FROM channel_editors WHERE channel_id=$1 AND user_id=$2',[c.id,req.user.id]),
      db.one(`SELECT ${readers},${rhythm} FROM channels c WHERE c.id=$1`,[c.id,month()]),
    ]);
    // Of a private channel, only subscribers and editors see earlier slips. What was posted
    // while it was private stays private when it goes public.
    const inside=!!mine||!!editor,maker=isMaker(service.config,req.user),issues=c.public||inside?(await issuesOf(c.id,!inside,12)).filter(i=>i.state!=='withdrawn'):[];
    return {id:c.id,name:c.name,description:c.description,code:c.code,public:c.public,keep_days:c.keep_days,suspended:!!c.suspended_at,owner_name:c.owner_name,...more,
      subscribed:!!mine,paused:!!mine?.paused,editor:!!editor&&maker,issues:issues.map(({id,title,height,length_mm,created_at})=>({id,title,height,length_mm,created_at}))};
  });
  route('get','/api/channels/:id/issues/:item/preview.png',async(req,res)=>{
    const row=await db.one(`SELECT i.png FROM channel_issues i JOIN channels c ON c.id=i.channel_id WHERE i.id=$1 AND c.id=$2 AND i.png IS NOT NULL AND (
      EXISTS(SELECT 1 FROM channel_editors e WHERE e.channel_id=c.id AND e.user_id=$3)
      OR (c.suspended_at IS NULL AND ((c.public AND i.public AND NOT ${blocked('c.owner_id','$3')}) OR EXISTS(SELECT 1 FROM channel_subscribers s WHERE s.channel_id=c.id AND s.user_id=$3))))`,[req.params.item,req.params.id,req.user.id]);
    requireThat(row,404,'Voorbeeld niet beschikbaar.');
    res.set('Cache-Control','private, max-age=3600').type('png').send(Buffer.from(row.png));
  });

  // ---------- subscribing ----------
  route('post','/api/channels/by-code/:code/subscribe',req=>service.subscribe(req.user.id,req.params.code));
  route('post','/api/channels/:id/unsubscribe',req=>db.tx(tx=>service.unsubscribeTx(tx,req.params.id,req.user.id)));
  route('post','/api/channels/:id/pause',async req=>{
    const {paused}=z.object({paused:z.boolean()}).parse(req.body);
    requireThat(await db.one('UPDATE channel_subscribers SET paused=$3 WHERE channel_id=$1 AND user_id=$2 RETURNING user_id',[req.params.id,req.user.id,paused]),404,'Je hebt dit abonnement niet.');
  });
  route('post','/api/channels/by-code/:code/report',async req=>{
    const {reason}=z.object({reason:z.string().trim().min(1,'Vertel kort wat er mis is.').max(500)}).parse(req.body),c=await service.channelByCode(db,req.params.code,req.user.id);
    await db.query('INSERT INTO channel_reports(channel_id,user_id,reason,created_at) VALUES($1,$2,$3,$4) ON CONFLICT(channel_id,user_id) DO UPDATE SET reason=$3,created_at=$4',[c.id,req.user.id,reason,now()]);
  });

  // ---------- the newsroom ----------
  route('post','/api/channels',req=>{requireThat(isMaker(service.config,req.user),403,'De redactie is alleen voor makers.');const d=settings.parse(req.body);return service.createChannel(req.user.id,{name:d.name,description:d.description,isPublic:d.public,keepDays:d.keep_days});});
  route('get','/api/channels/:id',async req=>{
    const c=await service.channelEditor(db,req.params.id,req.user.id);
    const [overview,editors,keys,people,friends,issues]=await Promise.all([
      newsroomOf(req.user),
      db.rows('SELECT u.id,u.username,u.display_name,u.avatar FROM channel_editors e JOIN users u ON u.id=e.user_id WHERE e.channel_id=$1 ORDER BY e.created_at',[c.id]),
      db.rows('SELECT k.id,k.label,k.created_at,k.last_used_at,u.display_name AS made_by FROM channel_keys k JOIN users u ON u.id=k.user_id WHERE k.channel_id=$1 ORDER BY k.created_at',[c.id]),
      c.public?[]:db.rows('SELECT u.id,u.username,u.display_name,u.avatar,s.paused,(d.id IS NOT NULL) AS has_printer FROM channel_subscribers s JOIN users u ON u.id=s.user_id LEFT JOIN devices d ON d.owner_id=u.id AND d.designated=TRUE WHERE s.channel_id=$1 AND s.named ORDER BY u.display_name',[c.id]),
      db.rows(`SELECT u.id,u.username,u.display_name,u.avatar,u.channel_maker FROM relationships r JOIN users u ON u.id=CASE WHEN r.a=$1 THEN r.b ELSE r.a END
        WHERE (r.a=$1 OR r.b=$1) AND r.state='accepted' AND NOT EXISTS(SELECT 1 FROM channel_editors e WHERE e.channel_id=$2 AND e.user_id=u.id) ORDER BY u.display_name`,[req.user.id,c.id]),
      issuesOf(c.id,false,60),
    ]);
    return {...overview.find(x=>x.id===c.id),editors,keys,people,candidates:friends.filter(f=>isMaker(service.config,f)).map(({channel_maker,...f})=>f),issues};
  });
  // Posting from the editor on the site: the exact pixels that were on screen.
  route('post','/api/channels/:id/issues',async(req,res)=>{
    const d=z.object({bitmap:z.string().min(8).max(260000).regex(/^[A-Za-z0-9+/=]+$/,'Ongeldige afdruk.'),height:z.number().int(),id:ref,title}).parse(req.body);
    const c=await service.channelEditor(db,req.params.id,req.user.id);
    const result=await service.publish(c.id,req.user.id,{bytes:Buffer.from(d.bitmap,'base64'),height:d.height,ref:d.id??null,title:d.title});
    res.status(result.duplicate?200:201).json(result);
  });
  const manage=(path,handler,{owner=false}={})=>route('post',`/api/channels/:id/${path}`,req=>db.tx(async tx=>{
    const c=await service.channelEditor(tx,req.params.id,req.user.id,{owner});
    const result=await handler(tx,c,req);
    await service.audit(tx,req.user.id,`channel_${path.split('/')[0]}`,c.id);
    return result;
  }));
  const person=req=>z.object({user_id:uuid}).parse(req.body).user_id;
  const newLink=(tx,c)=>tx.query('UPDATE channels SET code=$2 WHERE id=$1',[c.id,linkCode()]).then(()=>{});
  manage('issues/:item/withdraw',async(tx,c,req)=>{
    const issue=await tx.one("SELECT * FROM channel_issues WHERE id=$1 AND channel_id=$2 AND state<>'withdrawn'",[req.params.item,c.id]);
    requireThat(issue,404,'Deze bon is niet gevonden.');
    return {stopped:await service.withdrawIssue(tx,issue,req.user.id)};
  });
  manage('keys',async(tx,c,req)=>{
    const label=z.string().trim().min(1,'Geef de sleutel een naam.').max(40).parse(req.body?.label),id=randomUUID(),token=`pfk_${secret(24)}`;
    await tx.query('INSERT INTO channel_keys(id,channel_id,user_id,label,token_hash,created_at) VALUES($1,$2,$3,$4,$5,$6)',[id,c.id,req.user.id,label,hash(token),now()]);
    return {id,label,token};
  });
  manage('keys/:item/revoke',(tx,c,req)=>tx.query('DELETE FROM channel_keys WHERE id=$1 AND channel_id=$2',[req.params.item,c.id]).then(()=>{}));
  manage('leave',(tx,c,req)=>service.removeEditorTx(tx,c,req.user.id));
  manage('settings',async(tx,c,req)=>{
    const d=settings.parse(req.body);
    await tx.query('UPDATE channels SET name=$2,description=$3,public=$4,keep_days=$5 WHERE id=$1',[c.id,d.name,d.description,d.public,d.keep_days]);
  },{owner:true});
  manage('link',newLink,{owner:true});
  manage('editors',async(tx,c,req)=>{
    const id=person(req),[a,b]=[req.user.id,id].sort();
    requireThat(await tx.one("SELECT a FROM relationships WHERE a=$1 AND b=$2 AND state='accepted'",[a,b]),403,'Alleen een vriend kan mee in de redactie.');
    requireThat(isMaker(service.config,await tx.one('SELECT username,channel_maker FROM users WHERE id=$1',[id])),403,'Deze vriend is nog geen maker. Een beheerder zet dat aan in Beheer.');
    await tx.query('INSERT INTO channel_editors(channel_id,user_id,created_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[c.id,id,now()]);
    await service.notify(tx,id,'channel_editor');
  },{owner:true});
  manage('editors/remove',(tx,c,req)=>service.removeEditorTx(tx,c,person(req)),{owner:true});
  manage('owner',async(tx,c,req)=>{
    const id=person(req);
    requireThat(await tx.one('SELECT user_id FROM channel_editors WHERE channel_id=$1 AND user_id=$2',[c.id,id]),404,'Kies iemand uit de redactie.');
    await tx.query('UPDATE channels SET owner_id=$2 WHERE id=$1',[c.id,id]);
  },{owner:true});
  manage('subscribers/remove',async(tx,c,req)=>{
    requireThat(!c.public,409,'Van een openbaar abonnement zie je niet wie abonnee is.');
    await service.unsubscribeTx(tx,c.id,person(req));
    // Otherwise the old link would let them straight back in.
    await newLink(tx,c);
  },{owner:true});
  manage('delete',(tx,c)=>service.stopChannel(tx,c,{remove:true}),{owner:true});

  // ---------- Beheer: public channels, and any that were reported ----------
  app.get('/api/admin/channels',auth,admin,asyncRoute(async(req,res)=>{
    const rows=await db.rows(`SELECT c.id,c.name,c.description,c.code,c.public,c.suspended_at,u.username AS owner,${readers} FROM channels c JOIN users u ON u.id=c.owner_id
      WHERE c.public OR c.suspended_at IS NOT NULL OR EXISTS(SELECT 1 FROM channel_reports r WHERE r.channel_id=c.id) ORDER BY c.name`);
    const reports=await db.rows('SELECT r.channel_id,r.reason,r.created_at,u.username FROM channel_reports r JOIN users u ON u.id=r.user_id ORDER BY r.created_at DESC');
    res.json(rows.map(c=>({...c,reports:reports.filter(r=>r.channel_id===c.id)})));
  }));
  app.post('/api/admin/channels/:id/:action',auth,admin,asyncRoute(async(req,res)=>{
    uuid.parse(req.params.id);const action=z.enum(['suspend','restore']).parse(req.params.action);
    await db.tx(async tx=>{
      const c=await tx.one('SELECT * FROM channels WHERE id=$1',[req.params.id]);requireThat(c,404,'Abonnement niet gevonden.');
      if(action==='suspend')await service.stopChannel(tx,c);
      else{await tx.query('UPDATE channels SET suspended_at=NULL WHERE id=$1',[c.id]);await tx.query('DELETE FROM channel_reports WHERE channel_id=$1',[c.id]);}
      await service.audit(tx,req.user.id,`channel_${action}`,c.id);
    });
    res.json({ok:true});
  }));
  return {subscriptionsOf,newsroomOf};
}
