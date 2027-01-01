import express from 'express';
import session from 'express-session';
import { Passport } from 'passport';
import { Strategy as LocalStrategy } from 'passport-local';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import sharp from 'sharp';
import { randomUUID, randomInt } from 'node:crypto';
import { writeFile,readFile,mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSessionStore } from './db.js';
import { passwordHash,passwordMatches,secret,hash,signature,verifySignature,cleanUser,requireThat,AppError } from './security.js';
import { printerProfile } from './profile.js';
import { decodeImage,calibrationRaster } from './raster.js';
import { deviceAvailable,deviceReady,resetReasons,mailColor,quietNow } from './service.js';
import { productionProblems } from './config.js';
import { DevPrinter } from './dev-printer.js';
import {deviceHttpRouter} from './device-http.js';
import {maintenanceRouter,upkeep} from './maintenance.js';
import {waveRoutes} from './features/waves.js';
import { groupRoutes } from './features/groups.js';
import { channelRoutes,channelPostRouter,isMaker } from './features/channels.js';
import {durableLimiter} from './rate-limit.js';

const username=z.string().trim().toLowerCase().pipe(z.string().regex(/^[a-z0-9_]{3,24}$/,'Gebruik 3–24 kleine letters, cijfers of underscores.'));
const userInput=z.object({username,password:z.string().min(8,'Kies een wachtwoord van minimaal 8 tekens.').max(128),display_name:z.string().trim().min(1).max(48)});
const uuid=z.string().uuid();
const deviceIdSchema=z.string().regex(/^slip-[a-f0-9]{12}$/);
const loopback=req=>['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress||'');
const asyncRoute=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
const limiter=(max,windowMs=60000)=>rateLimit({windowMs,limit:max,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'Even rustig aan. Probeer het zo opnieuw.'}});
const anyAdmin='EXISTS(SELECT 1 FROM users a WHERE a.is_admin) AS any_admin';
const BOARDS={5:'lolin_c3_mini',9:'lolin_s3_mini'};
const INVITE_ALPHABET='ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const clockText=minutes=>`${String(Math.floor(minutes/60)).padStart(2,'0')}:${String(minutes%60).padStart(2,'0')}`;

// Firmware 0.3+ embeds "POSTFAX-FW|<version>|<board>|"; the ESP image header names the chip.
export function inspectFirmware(bytes){
  const marker=bytes.indexOf('POSTFAX-FW|');
  let version=null,board=null;
  if(marker>=0){const [v,b]=bytes.subarray(marker+11,marker+80).toString('latin1').split('|');if(/^[a-zA-Z0-9.+_-]{1,32}$/.test(v||''))version=v;if(/^lolin_(c3|s3)_mini$/.test(b||''))board=b;}
  const chip=bytes.length>14?bytes.readUInt16LE(12):-1;
  return {version,board:board||BOARDS[chip]||null,chip};
}

export function createApp(service,config,simulators=new Map()) {
  const {db,storage}=service,app=express(),passport=new Passport();
  const requestLimiter=(max,windowMs=60000)=>config.serverless?durableLimiter(db,`browser:${max}:${windowMs}`,max,windowMs):limiter(max,windowMs);
  app.disable('x-powered-by');
  if(config.production)app.set('trust proxy',1);
  app.use(helmet({contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'"],styleSrc:["'self'"],styleSrcAttr:["'unsafe-inline'"],imgSrc:["'self'",'data:','blob:'],connectSrc:["'self'"],fontSrc:["'self'"],workerSrc:["'self'"],manifestSrc:["'self'"],upgradeInsecureRequests:config.production?[]:null}},strictTransportSecurity:config.production?undefined:false}));
  app.use('/api/device/v1',deviceHttpRouter(service));
  app.use('/api/internal',maintenanceRouter(service));
  app.use('/api/post',channelPostRouter(service));
  app.use(express.json({limit:config.serverless?4000000:'24mb'}));
  app.use(session({name:'postfax.sid',secret:config.sessionSecret,store:new DatabaseSessionStore(db),resave:false,saveUninitialized:false,rolling:true,cookie:{httpOnly:true,sameSite:'lax',secure:config.production,maxAge:30*86400000}}));
  app.use(passport.initialize());app.use(passport.session());
  passport.use(new LocalStrategy(async(name,password,done)=>{
    try {const u=await db.one('SELECT * FROM users WHERE username=$1',[String(name).trim().toLowerCase()]);const valid=await passwordMatches(password,u?.password_hash);done(null,valid?u:false);}
    catch(e){done(e);}
  }));
  const loadUser=id=>db.one(`SELECT u.*,${anyAdmin} FROM users u WHERE u.id=$1`,[id]);
  passport.serializeUser((user,done)=>done(null,user.id));
  passport.deserializeUser((id,done)=>loadUser(id).then(user=>done(null,user||false),done));
  // Command-line access (scripts/pfx.js): a key made in Beheer, sent as a Bearer token.
  // It only opens /api/admin and acts as the admin who made it. No cookie, so no CSRF.
  app.use(asyncRoute(async(req,res,next)=>{
    const match=/^Bearer (pfx_[A-Za-z0-9_-]{20,100})$/.exec(req.get('authorization')||'');
    if(!match)return next();
    requireThat(/^\/api\/admin(\/|$)/.test(req.path),403,'Een sleutel werkt alleen voor /api/admin.');
    const row=await db.one('SELECT t.id AS token_id,t.last_used_at,u.*,'+anyAdmin+' FROM api_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=$1',[hash(match[1])]);
    requireThat(row,401,'Sleutel onbekend of ingetrokken.');
    const {token_id,last_used_at,...user}=row;
    requireThat(isAdmin(user),403,'Alleen voor beheerders.');
    req.user=user;req.viaToken=true;
    if(Date.now()-Number(last_used_at||0)>60000)await db.query('UPDATE api_tokens SET last_used_at=$2 WHERE id=$1',[token_id,Date.now()]);
    next();
  }));
  app.use('/api',(req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(['GET','HEAD','OPTIONS'].includes(req.method) || req.viaToken)return next();
    const origin=req.get('origin');
    const allowedOrigins=[new URL(config.publicUrl).origin];
    if(!config.production)allowedOrigins.push(`http://127.0.0.1:${config.port}`,`http://localhost:${config.port}`);
    if(origin && !allowedOrigins.includes(origin))return next(new AppError(403,'Ongeldige aanvraagherkomst.'));
    if(!req.session.csrf || req.get('x-csrf-token')!==req.session.csrf)return next(new AppError(403,'Je sessie is verlopen. Vernieuw de pagina.'));
    next();
  });
  // Every response that may have produced device log lines writes them before finishing.
  app.use((req,res,next)=>{const json=res.json.bind(res);res.json=body=>{if(!service.logBuffer?.length)return json(body);service.flushLogs().finally(()=>json(body));return res;};next();});
  // Switched on in Beheer, or named in ADMIN_USERNAMES. Only while nobody is an admin yet can
  // every account open Beheer, unless ADMIN_MODE=restricted. Needs a user from loadUser.
  const openToAll=user=>config.everyoneAdmin && user.any_admin===false;
  const isAdmin=user=>!!user && (!!user.is_admin || config.adminUsernames.includes(user.username) || openToAll(user));
  const auth=(req,res,next)=>req.user?next():next(new AppError(401,'Log eerst in.'));
  const admin=(req,res,next)=>isAdmin(req.user)?next():next(new AppError(403,'Alleen voor beheerders.'));
  const dev=(req,res,next)=>{
    if(!config.enableSimulator || config.production || !loopback(req))return next(new AppError(404,'Niet beschikbaar.'));
    next();
  };
  const owned=async(req)=>{
    const d=await db.one('SELECT * FROM devices WHERE id=$1 AND owner_id=$2',[req.params.id,req.user.id]);
    requireThat(d,404,'Printer niet gevonden.');return d;
  };
  const publicDevice=d=>({id:d.id,name:d.name,online:deviceAvailable(d),ready:deviceReady(d),paper:d.state.paper||'unknown',printer:d.state.printer||'unknown',fw:d.state.fw||null,board:d.state.board||null,rssi:d.state.rssi??null,ssid:d.state.ssid||null,state_at:Number(d.state_at),desired_led:d.desired_led,designated:d.designated,auto_print:!!d.auto_print});
  // What the owner sees and sets on the printer page. Brightness and heat live on the printer
  // (state.settings, as it last reported them); the rest is kept by the server (prefs).
  const ownerView=d=>{
    const s=d.state||{},set=s.settings||{},prefs=d.prefs||{},heat=set.heat||{};
    return {
      settings:{led_max:Number.isInteger(set.led_max)?set.led_max:null,power_save:!!(heat.enabled&&Number(heat.dots)<=3),
        mail_color:mailColor(prefs.mail_color)||'#00CC66',mail_effect:prefs.mail_effect==='breathe'?'breathe':'solid',
        quiet:{on:!!prefs.quiet?.on,from:prefs.quiet?.from??1380,to:prefs.quiet?.to??420},wave_to:prefs.wave_to||null},
      quiet_now:quietNow(prefs),
      info:{mac:s.mac||null,ip:s.ip||null,chip:s.chip||null,uptime_ms:s.uptime_ms??null,free_heap:s.free_heap??null,reset_label:resetReasons[s.reset_reason]??null,connected_at:Number(d.connected_at||0),created_at:Number(d.created_at||0)},
    };
  };
  const queueOf=deviceId=>db.rows("SELECT m.id,m.state,m.height,m.created_at,m.error,m.attempts,m.group_name,m.channel_name,u.username AS sender,u.display_name AS sender_name FROM messages m LEFT JOIN users u ON u.id=m.sender_id WHERE m.device_id=$1 AND m.kind='personal' AND m.state NOT IN ('printed','discarded') ORDER BY m.position",[deviceId]);
  const numbers=(row,...keys)=>{for(const key of keys)if(row[key]!=null)row[key]=Number(row[key]);return row;};
  const logsOf=(deviceId,limit=20,before=null)=>db.rows(`SELECT id,at,source,level,message FROM device_logs WHERE device_id=$1${before?' AND id<$3':''} ORDER BY id DESC LIMIT $2`,before?[deviceId,limit,before]:[deviceId,limit]).catch(()=>[]);
  const myDevices=async userId=>{
    const rows=await db.rows('SELECT * FROM devices WHERE owner_id=$1 ORDER BY designated DESC,created_at',[userId]),result=[];
    for(const d of rows){const queue=await queueOf(d.id);result.push({...publicDevice(d),...ownerView(d),pending:queue.length,queue,logs:await logsOf(d.id,15)});}
    return result;
  };
  // Printers without an owner that talked to the cloud in the last 15 minutes.
  const unclaimedDevices=async()=>(await db.rows('SELECT * FROM devices WHERE owner_id IS NULL AND state_at>$1 ORDER BY state_at DESC',[Date.now()-15*60000])).map(publicDevice);
  const simOwned=async req=>{
    const sim=simulators.get(req.params.id);
    requireThat(sim && (!sim.createdBy || sim.createdBy===req.user.id || (await db.one('SELECT id FROM devices WHERE id=$1 AND owner_id=$2',[sim.id,req.user.id]))),404,'Simulator niet gevonden.');return sim;
  };
  async function login(req,user){
    user=await loadUser(user.id);
    await new Promise((resolve,reject)=>req.session.regenerate(e=>e?reject(e):resolve()));
    await new Promise((resolve,reject)=>req.login(user,e=>e?reject(e):resolve()));
    req.session.csrf=secret(24);
    await new Promise((resolve,reject)=>req.session.save(e=>e?reject(e):resolve()));
    return {user:cleanUser(user),csrf:req.session.csrf,admin:isAdmin(user)};
  }
  app.get('/health',asyncRoute(async(req,res)=>{
    await db.one('SELECT 1');
    const commit=(process.env.VERCEL_GIT_COMMIT_SHA||'').slice(0,7)||null;
    const migrations=(await db.rows('SELECT id FROM schema_migrations ORDER BY id')).map(row=>row.id);
    const migrated=migrations.includes('002-retired-boots.sql');
    const privateStorage=await storage.health();
    res.status(migrated&&privateStorage?200:503).set('Cache-Control','no-store').json({ok:migrated&&privateStorage,service:'postfax',database:true,storage:privateStorage,transport:'https-poll',migration:migrations.at(-1)||null,commit,production:config.production});
  }));
  app.get('/internal/local-diagnostics',asyncRoute(async(req,res)=>{
    // Read-only operator access for a local CLI; never exposed to browsers or production.
    requireThat(!config.production && loopback(req),404,'Niet beschikbaar.');
    requireThat(req.get('x-postfax-operator')===signature(config.workerSecret,'local-diagnostics','v1'),403,'Alleen voor de lokale operator.');
    const devices=await db.rows('SELECT id,owner_id IS NOT NULL AS claimed,online,state,state_at,created_at FROM devices ORDER BY created_at DESC');
    const results=[];
    for(const d of devices){const counts=await db.rows("SELECT kind,state,count(*)::int AS count FROM messages WHERE device_id=$1 GROUP BY kind,state",[d.id]);results.push({id:d.id,claimed:d.claimed,online:d.online&&Date.now()-Number(d.state_at)<150000,fw:d.state.fw,board:d.state.board,paper:d.state.paper,printer:d.state.printer,printer_cts:d.state.printer_cts,state_at:Number(d.state_at),queue:counts});}
    res.set('Cache-Control','no-store').json({devices:results});
  }));
  app.get('/api/session',asyncRoute(async(req,res)=>{
    req.session.csrf ||= secret(24);
    res.json({user:cleanUser(req.user),csrf:req.session.csrf,admin:isAdmin(req.user),simulator:config.enableSimulator&&!config.production&&loopback(req),profile:printerProfile,transport:'https-poll',invite_required:config.inviteRequired,public_url:config.publicUrl});
  }));
  app.post('/api/auth/register',requestLimiter(10,3600000),asyncRoute(async(req,res)=>{
    const data=userInput.parse(req.body),id=randomUUID(),digest=await passwordHash(data.password);
    let user;
    try{user=await db.tx(async tx=>{
      let invite;
      if(config.inviteRequired){
        const code=typeof req.body.invite_code==='string'?req.body.invite_code.trim():'';
        requireThat(code,403,'Vul je uitnodigingscode in. Vraag er een aan een beheerder van PostFax.');
        invite=await tx.one('SELECT token_hash FROM pilot_invites WHERE token_hash IN ($1,$2) AND used_by IS NULL AND expires>$3',[hash(code),hash(code.toUpperCase().replace(/[^A-Z0-9]/g,'')),Date.now()]);
        requireThat(invite,403,'Uitnodiging ongeldig of al gebruikt.');
      }
      const result=await tx.one('INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES($1,$2,$3,$4,$5) RETURNING *',[id,data.username,data.display_name,digest,Date.now()]);
      if(invite)await tx.query('UPDATE pilot_invites SET used_by=$2 WHERE token_hash=$1',[invite.token_hash,id]);
      return result;
    });}
    catch(e){if(e.code==='23505')throw new AppError(409,'Deze gebruikersnaam is al bezet.');throw e;}
    res.status(201).json(await login(req,user));
  }));
  app.post('/api/auth/login',requestLimiter(20,15*60000),(req,res,next)=>passport.authenticate('local',(err,user)=>{
    if(err)return next(err);if(!user)return next(new AppError(401,'Gebruikersnaam of wachtwoord klopt niet.'));
    login(req,user).then(data=>res.json(data),next);
  })(req,res,next));
  app.post('/api/auth/logout',auth,asyncRoute(async(req,res)=>{
    await new Promise((resolve,reject)=>req.logout(e=>e?reject(e):resolve()));
    await new Promise((resolve,reject)=>req.session.destroy(e=>e?reject(e):resolve()));
    res.clearCookie('postfax.sid');res.json({ok:true});
  }));
  app.patch('/api/me',auth,asyncRoute(async(req,res)=>{
    const data=z.object({display_name:z.string().trim().min(1).max(48),bio:z.string().max(280),discoverable:z.boolean(),avatar:z.string().nullable().optional()}).parse(req.body);
    let avatar=req.user.avatar;
    if(data.avatar===null)avatar=null;
    else if(data.avatar){const image=await sharp(decodeImage(data.avatar),{limitInputPixels:16000000}).rotate().resize(96,96,{fit:'cover'}).jpeg({quality:80}).toBuffer();avatar=`data:image/jpeg;base64,${image.toString('base64')}`;}
    const updated=await db.one('UPDATE users SET display_name=$2,bio=$3,discoverable=$4,avatar=$5 WHERE id=$1 RETURNING *',[req.user.id,data.display_name,data.bio,data.discoverable,avatar]);
    res.json(cleanUser(updated));
  }));
  app.post('/api/me/password',auth,requestLimiter(5),asyncRoute(async(req,res)=>{
    const data=z.object({current:z.string(),password:z.string().min(8).max(128)}).parse(req.body);
    requireThat(await passwordMatches(data.current,req.user.password_hash),403,'Huidig wachtwoord onjuist.');
    await db.query('UPDATE users SET password_hash=$2 WHERE id=$1',[req.user.id,await passwordHash(data.password)]);
    await db.query("DELETE FROM sessions WHERE data->'passport'->>'user'=$1 AND sid<>$2",[req.user.id,req.sessionID]);
    res.json({ok:true});
  }));
  app.get('/api/users',auth,asyncRoute(async(req,res)=>{
    const q=String(req.query.q||'').slice(0,48);
    const rows=await db.rows("SELECT u.id,u.username,u.display_name,u.bio,u.avatar,r.state AS relationship,r.requester,r.blocked_by FROM users u LEFT JOIN relationships r ON (r.a=$1 AND r.b=u.id) OR (r.b=$1 AND r.a=u.id) WHERE u.id<>$1 AND u.discoverable=TRUE AND (u.username ILIKE $2 OR u.display_name ILIKE $2) AND (r.state IS NULL OR r.state<>'blocked' OR r.blocked_by=$1) ORDER BY u.username LIMIT 40",[req.user.id,`%${q}%`]);
    res.json(rows);
  }));
  const friendsOf=userId=>db.rows("SELECT u.id,u.username,u.display_name,u.bio,u.avatar,r.state AS relationship,r.requester,r.blocked_by,(d.id IS NOT NULL) AS has_printer,coalesce(d.online AND d.state_at>$2,false) AS printer_online FROM relationships r JOIN users u ON u.id=CASE WHEN r.a=$1 THEN r.b ELSE r.a END LEFT JOIN devices d ON d.owner_id=u.id AND d.designated=TRUE WHERE r.a=$1 OR r.b=$1 ORDER BY u.display_name",[userId,Date.now()-150000]);
  app.get('/api/friends',auth,asyncRoute(async(req,res)=>res.json(await friendsOf(req.user.id))));
  // Waves: registered before the generic friend actions below.
  const {wavesOf}=waveRoutes(app,{service,db,auth,asyncRoute,uuid});
  const {groupsOf}=groupRoutes(app,{service,db,auth,asyncRoute,uuid,onlineSince:()=>Date.now()-150000});
  const {subscriptionsOf,newsroomOf}=channelRoutes(app,{service,db,auth,admin,asyncRoute,uuid});
  app.post('/api/friends/:id/:action',auth,asyncRoute(async(req,res)=>{uuid.parse(req.params.id);res.json(await service.relationship(req.user.id,req.params.id,req.params.action));}));
  app.get('/api/devices',auth,asyncRoute(async(req,res)=>res.json(await myDevices(req.user.id))));
  app.get('/api/devices/unclaimed',auth,asyncRoute(async(req,res)=>res.json(await unclaimedDevices())));
  app.post('/api/devices/claim',auth,requestLimiter(20,15*60000),asyncRoute(async(req,res)=>{res.json(await service.claim(req.user.id,req.body.code));}));
  app.post('/api/devices/:id/adopt',auth,asyncRoute(async(req,res)=>{deviceIdSchema.parse(req.params.id);res.json(await service.adopt(req.user.id,req.params.id));}));
  app.post('/api/devices/:id/action',auth,asyncRoute(async(req,res)=>{
    const d=await owned(req),data=z.object({action:z.enum(['identify','ping','get_state','open_portal','reboot','reset_credentials','remove','print_all','auto_print','rename','discard_all']),confirm:z.boolean().optional(),enabled:z.boolean().optional(),name:z.string().trim().min(1).max(32).optional()}).parse(req.body);
    const action=data.action;
    if(['open_portal','reboot','remove','discard_all'].includes(action))requireThat(data.confirm,400,'Bevestig deze printeractie.');
    let result={ok:true};
    await db.tx(async tx=>{
      if(action==='reset_credentials'){
        await tx.query('UPDATE devices SET credential_hash=NULL,credential_reset_until=$2 WHERE id=$1',[d.id,Date.now()+10*60000]);
        await tx.query('DELETE FROM device_http_sessions WHERE device_id=$1',[d.id]);
      }else if(action==='remove'){
        requireThat(!(await tx.one("SELECT id FROM messages WHERE device_id=$1 AND state IN ('dispatched','accepted','printing')",[d.id])),409,'Wacht tot de huidige print klaar is.');
        const waiting=await tx.rows("SELECT * FROM messages WHERE device_id=$1 AND state NOT IN ('printed','discarded')",[d.id]);
        for(const m of waiting)await service.discardTx(tx,m,'printer_removed');
        await tx.query('UPDATE devices SET owner_id=NULL,claim_issued_at=0,designated=TRUE,auto_print=FALSE WHERE id=$1',[d.id]);
        await tx.query('DELETE FROM claims WHERE device_id=$1',[d.id]);
        // Promote another printer of this account, if any, to receive mail.
        await tx.query('UPDATE devices SET designated=TRUE WHERE id=(SELECT id FROM devices WHERE owner_id=$1 ORDER BY created_at LIMIT 1)',[req.user.id]);
        await service.led(tx,d.id);
        service.log(d.id,'info',`Ontkoppeld door @${req.user.username}.`);
      }else if(action==='print_all'){
        const count=await service.release(tx,d,'all','Website (alles printen)');
        requireThat(count>0,409,deviceReady(d)?'Er wacht geen post, of er wordt al geprint.':'Je printer is niet klaar (offline, bezig of papier op).');
        result={ok:true,count};
      }else if(action==='discard_all'){
        const waiting=await tx.rows("SELECT * FROM messages WHERE device_id=$1 AND kind='personal' AND state IN ('pending','authorized','failed','uncertain')",[d.id]);
        for(const m of waiting)await service.discardTx(tx,m,'discarded');
        result={ok:true,count:waiting.length};
      }else if(action==='auto_print'){
        await tx.query('UPDATE devices SET auto_print=$2 WHERE id=$1',[d.id,!!data.enabled]);
        service.log(d.id,'info',`Automatisch printen ${data.enabled?'aan':'uit'} (door @${req.user.username}).`);
        if(data.enabled)await service.autoAuthorize(tx,d.id);
      }else if(action==='rename'){
        requireThat(data.name,400,'Geef je printer een naam.');
        await tx.query('UPDATE devices SET name=$2 WHERE id=$1',[d.id,data.name]);
      }else{
        requireThat(deviceAvailable(d),409,'Printer is offline.');
        if(['reboot','open_portal'].includes(action))requireThat(!(await tx.one("SELECT id FROM jobs WHERE device_id=$1 AND state IN ('dispatched','accepted','printing')",[d.id])),409,'Wacht tot de huidige print klaar is.');
        await service.addCommand(tx,d.id,action);
      }
      await service.audit(tx,req.user.id,`device_${action}`,d.id);
    });
    res.json(result);
  }));
  // Printer settings for its owner. Brightness and power-saving printing go to the printer as
  // one `config` command; colour, night rest and the long-press friend are kept here.
  const hhmm=z.number().int().min(0).max(1439);
  app.post('/api/devices/:id/settings',auth,asyncRoute(async(req,res)=>{
    const d=await owned(req),data=z.object({
      led_max:z.number().int().min(8).max(255).optional(),power_save:z.boolean().optional(),
      mail_color:z.string().regex(/^#[0-9a-fA-F]{6}$/,'Kies een kleur.').refine(c=>mailColor(c),'Die kleur is te donker: de led lijkt dan uit.').transform(c=>c.toUpperCase()).optional(),mail_effect:z.enum(['solid','breathe']).optional(),
      quiet:z.object({on:z.boolean(),from:hhmm,to:hhmm}).optional(),wave_to:z.string().uuid().nullable().optional(),
    }).strict().parse(req.body);
    requireThat(Object.keys(data).length>0,400,'Geen instelling opgegeven.');
    const changed=[];
    await db.tx(async tx=>{
      const config={};
      if(data.led_max!==undefined){config.led_max=data.led_max;changed.push(`helderheid ${data.led_max}`);}
      // Only off: the EM5820 does not know ESC 7 and prints its values 100 and 120 as "dx" above every slip.
      if(data.power_save!==undefined){requireThat(!data.power_save,400,'Deze printer kent zuinig printen niet. Gebruik een adapter van minstens 2 A.');config.heat={enabled:false,dots:11,time:120,interval:40};changed.push('zuinig printen uit');}
      if(Object.keys(config).length){
        requireThat(deviceAvailable(d),409,'Je printer is offline. Licht en zuinig printen stel je in als hij online is.');
        requireThat(!(await service.activeJob(tx,d.id)),409,'Wacht tot de printer klaar is met printen.');
        await service.addCommand(tx,d.id,'config',config);
      }
      const prefs={};
      if(data.mail_color)prefs.mail_color=data.mail_color;
      if(data.mail_effect)prefs.mail_effect=data.mail_effect;
      if(data.quiet)prefs.quiet=data.quiet;
      if(data.wave_to!==undefined){
        if(data.wave_to){const [a,b]=[req.user.id,data.wave_to].sort();requireThat(await tx.one("SELECT a FROM relationships WHERE a=$1 AND b=$2 AND state='accepted'",[a,b]),400,'Kies een vriend.');}
        prefs.wave_to=data.wave_to;
      }
      if(Object.keys(prefs).length){
        await tx.query('UPDATE devices SET prefs=prefs||$2::jsonb WHERE id=$1',[d.id,JSON.stringify(prefs)]);
        if(prefs.mail_color||prefs.mail_effect)changed.push(`ledkleur ${prefs.mail_color||''} ${prefs.mail_effect||''}`.replace(/\s+/g,' ').trim());
        if(prefs.quiet)changed.push(prefs.quiet.on?`nachtrust ${clockText(prefs.quiet.from)}–${clockText(prefs.quiet.to)}`:'nachtrust uit');
        if('wave_to' in prefs)changed.push(prefs.wave_to?'vaste zwaaivriend':'zwaaien naar laatste contact');
        await service.led(tx,d.id);
        if(prefs.quiet && d.auto_print)await service.autoAuthorize(tx,d.id);
      }
      await service.audit(tx,req.user.id,'device_settings',d.id);
    });
    service.log(d.id,'info',`Instellingen door @${req.user.username}: ${changed.join(', ')}.`);
    res.json({ok:true});
  }));
  // The owner's own log, for "Logboek exporteren".
  app.get('/api/devices/:id/logs',auth,asyncRoute(async(req,res)=>{
    const d=await owned(req),limit=Math.min(1000,Math.max(1,Number(req.query.limit)||500));
    res.json((await logsOf(d.id,limit)).map(row=>numbers(row,'id','at')));
  }));
  app.post('/api/renders',auth,asyncRoute(async(req,res)=>{res.status(201).json(await service.createRender(req.user,req.body.blocks));}));
  app.get('/api/renders/:id/preview',auth,asyncRoute(async(req,res)=>{
    uuid.parse(req.params.id);
    const r=await db.one('SELECT r.* FROM renders r WHERE r.id=$1 AND r.user_id=$2 AND r.expires>$3 AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.render_id=r.id) AND NOT EXISTS(SELECT 1 FROM deletions d WHERE d.render_id=r.id)',[req.params.id,req.user.id,Date.now()]);
    requireThat(r,404,'Voorbeeld niet beschikbaar.');res.type('png').send(await storage.get(r.id,'png'));
  }));
  // To people, groups, or both. `only` repeats a send for the few it failed for.
  // `recipient_id` is the older form, for one person.
  app.post('/api/messages',auth,asyncRoute(async(req,res)=>{
    const picture={bitmap:z.string().min(8).max(260000),height:z.number().int()},ids=z.array(uuid).default([]);
    const data=z.union([
      z.object({recipient_id:uuid,...picture}),
      z.object({recipient_id:uuid,render_id:uuid}),
      z.object({recipient_ids:ids,group_ids:ids,only:z.array(uuid).optional(),...picture}).refine(d=>d.recipient_ids.length+d.group_ids.length>0,'Kies eerst aan wie je het stuurt.'),
    ]).parse(req.body);
    if(data.render_id){res.status(201).json(await service.send(req.user.id,data.recipient_id,data.render_id));return;}
    const {results}=await service.sendBitmap(req.user,{recipientIds:[...new Set(data.recipient_id?[data.recipient_id]:data.recipient_ids)],groupIds:[...new Set(data.group_ids)],only:data.only},data.bitmap,data.height);
    res.status(201).json(data.recipient_id?results[0]:{results});
  }));
  const dispatchOf=userId=>db.rows("SELECT m.id,m.state,m.created_at,m.printed_at,m.height,m.error,m.attempts,m.group_name,coalesce(m.send_id,m.id) AS send_id,u.username AS recipient,u.display_name,EXISTS(SELECT 1 FROM message_previews p WHERE p.message_id=m.id) AS preview FROM messages m JOIN users u ON u.id=m.recipient_id WHERE m.sender_id=$1 AND m.kind='personal' AND m.issue_id IS NULL ORDER BY m.position DESC LIMIT 300",[userId]);
  // What you sent, as an image. Only for the sender; a preview never changes, so it may be cached.
  app.get('/api/messages/:id/preview.png',auth,asyncRoute(async(req,res)=>{
    uuid.parse(req.params.id);
    const row=await db.one('SELECT p.png FROM message_previews p JOIN messages m ON m.id=p.message_id WHERE m.id=$1 AND m.sender_id=$2',[req.params.id,req.user.id]);
    requireThat(row,404,'Voorbeeld niet beschikbaar.');
    res.set('Cache-Control','private, max-age=604800').type('png').send(Buffer.from(row.png));
  }));
  app.get('/api/dispatch',auth,asyncRoute(async(req,res)=>res.json(await dispatchOf(req.user.id))));
  app.post('/api/messages/:id/resolve',auth,asyncRoute(async(req,res)=>{
    uuid.parse(req.params.id);const data=z.object({action:z.enum(['discard','retry','printed','print']),accept_risk:z.boolean().optional()}).parse(req.body);
    res.json(await service.resolve(req.user.id,req.params.id,data.action,data.accept_risk));
  }));
  // Sender may withdraw mail that has not reached the printer yet.
  app.post('/api/messages/:id/withdraw',auth,asyncRoute(async(req,res)=>{
    uuid.parse(req.params.id);
    await db.tx(async tx=>{
      const m=await tx.one("SELECT * FROM messages WHERE id=$1 AND sender_id=$2 AND kind='personal' AND issue_id IS NULL",[req.params.id,req.user.id]);
      requireThat(m,404,'Bericht niet gevonden.');
      requireThat(['pending','authorized','failed','uncertain'].includes(m.state),409,'Dit bericht is al geprint of onderweg naar de printer.');
      await service.discardTx(tx,m,'withdrawn');
    });
    res.json({ok:true});
  }));
  app.get('/api/notifications',auth,asyncRoute(async(req,res)=>res.json(await db.rows('SELECT id,kind,created_at,seen FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20',[req.user.id]))));
  app.get('/api/snapshot',auth,asyncRoute(async(req,res)=>{
    await upkeep(service);
    const [friends,devices,dispatch,notifications,unclaimed,waves,groups,channels,newsroom]=await Promise.all([friendsOf(req.user.id),myDevices(req.user.id),dispatchOf(req.user.id),db.rows('SELECT id,kind,created_at,seen FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20',[req.user.id]),unclaimedDevices(),wavesOf(req.user.id),groupsOf(req.user.id),subscriptionsOf(req.user.id),newsroomOf(req.user)]);
    res.json({admin:isAdmin(req.user),maker:isMaker(config,req.user),friends,devices,dispatch,notifications,unclaimed,waves,groups,channels,newsroom});
  }));
  app.post('/api/notifications/seen',auth,asyncRoute(async(req,res)=>{await db.query('UPDATE notifications SET seen=TRUE WHERE user_id=$1',[req.user.id]);res.json({ok:true});}));
  // Bitmap downloads for printers. Range requests let firmware 0.3+ fetch a message in
  // short chunks instead of holding one TLS stream open while the printer works.
  // A printer fetches one message in several Range requests. Keep the last few files in
  // memory so each chunk does not fetch the whole file from storage again. The database
  // check below still runs for every chunk, so a deleted file is never served.
  const recentFiles=new Map();
  const fileBytes=async id=>{
    const hit=recentFiles.get(id);
    if(hit&&Date.now()-hit.at<300000){recentFiles.delete(id);recentFiles.set(id,hit);return hit.bytes;}
    const bytes=await storage.get(id);
    recentFiles.set(id,{bytes,at:Date.now()});
    for(const key of recentFiles.keys()){if(recentFiles.size<=6)break;recentFiles.delete(key);}
    return bytes;
  };
  app.get('/files/:file',asyncRoute(async(req,res)=>{
    res.set('Cache-Control','no-store, private, no-transform');
    const match=/^([a-f0-9-]{36})\.bin$/.exec(req.params.file);requireThat(match,404,'Bestand niet gevonden.');
    const id=match[1];requireThat(verifySignature(config.downloadSecret,id,req.query.e,req.query.s),403,'Downloadlink ongeldig of verlopen.');
    const row=await db.one("SELECT r.* FROM renders r WHERE r.id=$1 AND NOT EXISTS(SELECT 1 FROM deletions d WHERE d.render_id=r.id) AND EXISTS(SELECT 1 FROM messages m WHERE m.render_id=r.id AND m.state IN ('authorized','dispatched','accepted','printing','uncertain','failed','pending'))",[id]);
    requireThat(row,404,'Bestand niet meer beschikbaar.');
    const bytes=await fileBytes(id),range=/^bytes=(\d+)-(\d*)$/.exec(req.get('range')||'');
    res.type('application/octet-stream').set('Accept-Ranges','bytes');
    if(range){
      const start=Number(range[1]),end=Math.min(bytes.length-1,range[2]?Number(range[2]):bytes.length-1);
      if(start>end||start>=bytes.length)return res.status(416).set('Content-Range',`bytes */${bytes.length}`).end();
      return res.status(206).set('Content-Range',`bytes ${start}-${end}/${bytes.length}`).set('Content-Length',String(end-start+1)).end(bytes.subarray(start,end+1));
    }
    res.set('Content-Length',String(bytes.length)).end(bytes);
  }));

  // ---------- Admin portal ----------
  const adminDevice=async d=>{
    const [owner,counts,job,ota,last]=await Promise.all([
      d.owner_id?db.one('SELECT username,display_name FROM users WHERE id=$1',[d.owner_id]):null,
      db.one("SELECT count(*) FILTER (WHERE kind='personal' AND state NOT IN ('printed','discarded'))::int AS waiting,count(*) FILTER (WHERE kind='personal' AND state='printed' AND printed_at>$2)::int AS printed_week FROM messages WHERE device_id=$1",[d.id,Date.now()-7*86400000]),
      db.one("SELECT j.id,j.state,j.error,j.dispatched_at,m.kind,m.height FROM jobs j JOIN messages m ON m.id=j.message_id WHERE j.device_id=$1 AND j.state IN ('authorized','dispatched','accepted','printing') ORDER BY j.created_at DESC LIMIT 1",[d.id]),
      db.one("SELECT o.state,o.error,o.created_at,r.version FROM ota_deployments o JOIN releases r ON r.id=o.release_id WHERE o.device_id=$1 ORDER BY o.created_at DESC LIMIT 1",[d.id]),
      logsOf(d.id,1),
    ]);
    const s=d.state||{};
    return {...publicDevice(d),owner:owner?{id:d.owner_id,username:owner.username,display_name:owner.display_name}:null,created_at:Number(d.created_at),connected_at:Number(d.connected_at),uptime_ms:s.uptime_ms??null,free_heap:s.free_heap??null,max_alloc:s.max_alloc??null,ip:s.ip||null,mac:s.mac||null,chip:s.chip||null,printer_cts:s.printer_cts||null,reset_reason:s.reset_reason??null,reset_label:resetReasons[s.reset_reason]??null,settings:s.settings||null,led:s.led||null,caps:Array.isArray(s.caps)?s.caps:[],watch_until:Number(d.watch_until||0),waiting:counts.waiting,printed_week:counts.printed_week,active_job:job||null,ota:ota||null,last_log:last[0]||null};
  };
  app.get('/api/admin',auth,admin,asyncRoute(async(req,res)=>{
    const deviceRows=await db.rows('SELECT * FROM devices ORDER BY state_at DESC,created_at DESC');
    const [devices,users,releases,ota,invites,jobs,tokens]=await Promise.all([
      Promise.all(deviceRows.map(adminDevice)),
      db.rows('SELECT id,username,display_name,created_at,channel_maker,is_admin FROM users ORDER BY created_at').then(rows=>rows.map(u=>({...u,named_admin:config.adminUsernames.includes(u.username)}))),
      db.rows('SELECT id,board,version,sha256,size,created_at,notes FROM releases ORDER BY created_at DESC'),
      db.rows('SELECT o.*,r.version,r.board FROM ota_deployments o LEFT JOIN releases r ON r.id=o.release_id ORDER BY o.created_at DESC LIMIT 30'),
      db.one('SELECT count(*) FILTER (WHERE used_by IS NULL AND expires>$1)::int AS open,count(*)::int AS total FROM pilot_invites',[Date.now()]),
      db.rows("SELECT j.id,j.device_id,j.state,j.error,j.created_at,j.dispatched_at,m.kind,m.height,m.attempts FROM jobs j JOIN messages m ON m.id=j.message_id ORDER BY j.created_at DESC LIMIT 40"),
      db.rows('SELECT t.id,t.label,t.created_at,t.last_used_at,u.username FROM api_tokens t JOIN users u ON u.id=t.user_id ORDER BY t.created_at DESC').catch(()=>[]),
    ]);
    res.json({devices,users,releases,ota,invites,jobs,tokens:tokens.map(t=>numbers(t,'created_at','last_used_at')),checks:productionProblems(config),profile:printerProfile,commit:(process.env.VERCEL_GIT_COMMIT_SHA||'').slice(0,7)||null,public_url:config.publicUrl});
  }));
  // Newest first; with ?after=<id> oldest first, for following a log as it grows.
  app.get('/api/admin/devices/:id/logs',auth,admin,asyncRoute(async(req,res)=>{
    deviceIdSchema.parse(req.params.id);
    const limit=Math.min(500,Math.max(1,Number(req.query.limit)||200)),where=['device_id=$1'],params=[req.params.id];
    const filter=(key,clause)=>{if(req.query[key]===undefined)return;const value=Number(req.query[key]);if(Number.isSafeInteger(value)&&value>=0){params.push(value);where.push(`${clause}$${params.length}`);}};
    filter('before','id<');filter('after','id>');filter('since','at>=');
    params.push(limit);
    const rows=await db.rows(`SELECT id,at,source,level,message FROM device_logs WHERE ${where.join(' AND ')} ORDER BY id ${req.query.after?'ASC':'DESC'} LIMIT $${params.length}`,params).catch(()=>[]);
    res.json(rows.map(row=>numbers(row,'id','at')));
  }));
  // One printer in full: raw state, recent commands (to see if one was acked), updates and jobs.
  app.get('/api/admin/devices/:id',auth,admin,asyncRoute(async(req,res)=>{
    deviceIdSchema.parse(req.params.id);
    const d=await db.one('SELECT * FROM devices WHERE id=$1',[req.params.id]);requireThat(d,404,'Printer niet gevonden.');
    const [base,commands,ota,jobs]=await Promise.all([
      adminDevice(d),
      db.rows("SELECT id,type,state,error,created_at,sent_at,ack_at FROM commands WHERE device_id=$1 AND type<>'led' ORDER BY created_at DESC LIMIT 20",[d.id]),
      db.rows('SELECT o.id,o.state,o.error,o.created_at,o.command_id,r.version,r.board FROM ota_deployments o LEFT JOIN releases r ON r.id=o.release_id WHERE o.device_id=$1 ORDER BY o.created_at DESC LIMIT 10',[d.id]),
      db.rows("SELECT j.id,j.state,j.error,j.created_at,j.dispatched_at,m.kind,m.height,m.attempts FROM jobs j JOIN messages m ON m.id=j.message_id WHERE j.device_id=$1 ORDER BY j.created_at DESC LIMIT 10",[d.id]),
    ]);
    res.json({...base,state:d.state,watch_until:Number(d.watch_until||0),server_time:Date.now(),
      commands:commands.map(c=>numbers(c,'created_at','sent_at','ack_at')),ota_history:ota.map(o=>numbers(o,'created_at')),jobs:jobs.map(j=>numbers(j,'created_at','dispatched_at','attempts'))});
  }));
  // Keys for scripts/pfx.js. A key is shown once; only its hash is kept.
  app.get('/api/admin/tokens',auth,admin,asyncRoute(async(req,res)=>{
    res.json((await db.rows('SELECT t.id,t.label,t.created_at,t.last_used_at,u.username FROM api_tokens t JOIN users u ON u.id=t.user_id ORDER BY t.created_at DESC')).map(t=>numbers(t,'created_at','last_used_at')));
  }));
  app.post('/api/admin/tokens',auth,admin,requestLimiter(10,3600000),asyncRoute(async(req,res)=>{
    requireThat(!req.viaToken,403,'Maak een sleutel in de browser.');
    const label=z.string().trim().min(1).max(40).parse(req.body?.label||'cli'),id=randomUUID(),token=`pfx_${secret(24)}`;
    await db.query('INSERT INTO api_tokens(id,user_id,token_hash,label,created_at) VALUES($1,$2,$3,$4,$5)',[id,req.user.id,hash(token),label,Date.now()]);
    await db.tx(tx=>service.audit(tx,req.user.id,'api_token_created',id));
    res.status(201).json({id,label,token});
  }));
  app.delete('/api/admin/tokens/:id',auth,admin,asyncRoute(async(req,res)=>{
    uuid.parse(req.params.id);
    await db.query('DELETE FROM api_tokens WHERE id=$1',[req.params.id]);
    await db.tx(tx=>service.audit(tx,req.user.id,'api_token_revoked',req.params.id));
    res.json({ok:true});
  }));
  app.post('/api/admin/devices/:id/action',auth,admin,requestLimiter(30),asyncRoute(async(req,res)=>{
    deviceIdSchema.parse(req.params.id);
    const data=z.object({action:z.enum(['identify','ping','get_state','reboot','open_portal','print_claim','clear_jobs','unclaim','assign','test_print','auto_print','power_save','reset_credentials','forget','watch']),user_id:z.string().optional(),enabled:z.boolean().optional(),minutes:z.number().int().min(0).max(30).optional()}).parse(req.body);
    // Remove, re-key or forget a printer only in the browser, where the dialog asks first.
    requireThat(!req.viaToken||!['unclaim','assign','reset_credentials','forget'].includes(data.action),403,'Doe dit in de browser (Beheer).');
    const d=await db.one('SELECT * FROM devices WHERE id=$1',[req.params.id]);requireThat(d,404,'Printer niet gevonden.');
    const who=`@${req.user.username}`;let result={ok:true};
    if(data.action==='print_claim'){
      requireThat(!d.owner_id,409,'Deze printer is al gekoppeld. Ontkoppel hem eerst.');
      requireThat(deviceReady(d),409,'Printer is offline, bezig of heeft geen papier.');
      requireThat(await service.issueClaim(d.id,'admin'),409,'Claimbon kon niet worden gemaakt; zie het logboek.');
      return res.json(result);
    }
    if(data.action==='test_print'){
      const file=await storage.put(calibrationRaster(96));let kept=false;
      try{await db.tx(async tx=>{
        requireThat(deviceReady(d) && !(await service.activeJob(tx,d.id)),409,'Printer moet online en vrij zijn.');
        await tx.query("INSERT INTO renders(id,device_id,height,digest,created_at,expires,purpose) VALUES($1,$2,$3,$4,$5,0,'calibration')",[file.id,d.id,file.height,file.digest,Date.now()]);
        const id=randomUUID(),batch=randomUUID();
        await tx.query("INSERT INTO messages(id,device_id,render_id,kind,state,height,created_at) VALUES($1,$2,$3,'calibration','authorized',$4,$5)",[id,d.id,file.id,file.height,Date.now()]);
        await tx.query("INSERT INTO batches(id,device_id,kind,created_at) VALUES($1,$2,'admin_test',$3)",[batch,d.id,Date.now()]);
        await service.makeJob(tx,{id,device_id:d.id},batch);await service.audit(tx,req.user.id,'test_print',d.id);
        service.log(d.id,'info',`Testbon aangevraagd door ${who}.`);kept=true;
      });}finally{if(!kept)await storage.delete(file.id).catch(()=>{});}
      return res.json(result);
    }
    await db.tx(async tx=>{
      if(data.action==='clear_jobs'){
        const jobs=await tx.rows("SELECT * FROM jobs WHERE device_id=$1 AND state IN ('authorized','dispatched','accepted','printing','uncertain')",[d.id]);
        for(const job of jobs)await service.stopBatch(tx,job,'cleared_by_admin');
        await tx.query("UPDATE commands SET state='cancelled',error='cleared_by_admin' WHERE device_id=$1 AND state IN ('queued','sending')",[d.id]);
        await tx.query("UPDATE ota_deployments SET state='failed',error='cleared_by_admin' WHERE device_id=$1 AND state NOT IN ('success','rolled_back','failed','uncertain')",[d.id]);
        await tx.query('UPDATE devices SET last_led=NULL WHERE id=$1',[d.id]);
        service.log(d.id,'warn',`Wachtrij vrijgemaakt door ${who} (${jobs.length} opdracht${jobs.length===1?'':'en'}).`);
        result={ok:true,count:jobs.length};
      }else if(data.action==='unclaim'){
        requireThat(!(await tx.one("SELECT id FROM jobs WHERE device_id=$1 AND state IN ('dispatched','accepted','printing')",[d.id])),409,'Wacht tot de huidige print klaar is.');
        const waiting=await tx.rows("SELECT * FROM messages WHERE device_id=$1 AND state NOT IN ('printed','discarded')",[d.id]);
        for(const m of waiting)await service.discardTx(tx,m,'printer_removed');
        await tx.query('UPDATE devices SET owner_id=NULL,claim_issued_at=0,designated=TRUE,auto_print=FALSE WHERE id=$1',[d.id]);
        await tx.query('DELETE FROM claims WHERE device_id=$1',[d.id]);
        await service.led(tx,d.id);
        service.log(d.id,'info',`Ontkoppeld door ${who}.`);
      }else if(data.action==='assign'){
        uuid.parse(data.user_id);
        requireThat(await tx.one('SELECT id FROM users WHERE id=$1',[data.user_id]),404,'Gebruiker niet gevonden.');
        requireThat(!d.owner_id || d.owner_id===data.user_id,409,'Ontkoppel de printer eerst.');
        await service.attach(tx,data.user_id,d.id,`via beheer door ${who}`);
      }else if(data.action==='watch'){
        const minutes=data.minutes??10,until=minutes?Date.now()+minutes*60000:0;
        await tx.query('UPDATE devices SET watch_until=$2 WHERE id=$1',[d.id,until]);
        service.log(d.id,'info',minutes?`Meekijken ${minutes} min door ${who}: de printer pollt elke 2 s.`:`Meekijken gestopt door ${who}.`);
        result={ok:true,watch_until:until};
      }else if(data.action==='auto_print'){
        await tx.query('UPDATE devices SET auto_print=$2 WHERE id=$1',[d.id,!!data.enabled]);
        service.log(d.id,'info',`Automatisch printen ${data.enabled?'aan':'uit'} (door ${who}).`);
      }else if(data.action==='power_save'){
        // Only off: the EM5820 does not know ESC 7 and prints its values as text ("dx").
        requireThat(!data.enabled,400,'Deze printer kent zuinig printen niet. Gebruik een adapter van minstens 2 A.');
        requireThat(deviceAvailable(d),409,'Printer is offline.');
        result.command_id=await service.addCommand(tx,d.id,'config',{heat:{enabled:false,dots:11,time:120,interval:40}});
        service.log(d.id,'info',`Zuinige printstand uit (door ${who}).`);
      }else if(data.action==='reset_credentials'){
        await tx.query('UPDATE devices SET credential_hash=NULL,credential_reset_until=$2 WHERE id=$1',[d.id,Date.now()+10*60000]);
        await tx.query('DELETE FROM device_http_sessions WHERE device_id=$1',[d.id]);
        service.log(d.id,'warn',`Device-sleutel gewist door ${who}; de volgende aanmelding zet een nieuwe.`);
      }else if(data.action==='forget'){
        requireThat(!d.owner_id && !deviceAvailable(d),409,'Alleen offline printers zonder eigenaar kunnen worden vergeten.');
        for(const table of ['device_http_sessions','device_http_requests','device_retired_boots','events'])await tx.query(`DELETE FROM ${table} WHERE device_id=$1`,[d.id]);
        const msgs=await tx.rows('SELECT id,render_id FROM messages WHERE device_id=$1',[d.id]);
        for(const m of msgs){await tx.query('DELETE FROM attempts WHERE job_id IN (SELECT id FROM jobs WHERE message_id=$1)',[m.id]);await tx.query('UPDATE ota_deployments SET command_id=NULL WHERE command_id IN (SELECT id FROM commands WHERE job_id IN (SELECT id FROM jobs WHERE message_id=$1))',[m.id]);await tx.query('DELETE FROM commands WHERE job_id IN (SELECT id FROM jobs WHERE message_id=$1)',[m.id]);await tx.query('DELETE FROM jobs WHERE message_id=$1',[m.id]);await service.scheduleDelete(tx,m.render_id);}
        await tx.query('DELETE FROM ota_deployments WHERE device_id=$1',[d.id]);
        await tx.query('DELETE FROM commands WHERE device_id=$1',[d.id]);
        await tx.query('DELETE FROM batches WHERE device_id=$1 AND NOT EXISTS(SELECT 1 FROM jobs WHERE batch_id=batches.id)',[d.id]);
        await tx.query('DELETE FROM claims WHERE device_id=$1',[d.id]);
        await tx.query('UPDATE messages SET render_id=NULL WHERE device_id=$1',[d.id]);
        await tx.query('DELETE FROM messages WHERE device_id=$1',[d.id]);
        await tx.query('UPDATE renders SET device_id=NULL WHERE device_id=$1',[d.id]);
        await tx.query('DELETE FROM device_logs WHERE device_id=$1',[d.id]);
        await tx.query('DELETE FROM devices WHERE id=$1',[d.id]);
      }else{
        requireThat(deviceAvailable(d),409,'Printer is offline.');
        if(['reboot','open_portal'].includes(data.action))requireThat(!(await tx.one("SELECT id FROM jobs WHERE device_id=$1 AND state IN ('dispatched','accepted','printing')",[d.id])),409,'Wacht tot de huidige print klaar is.');
        result.command_id=await service.addCommand(tx,d.id,data.action);
        service.log(d.id,'info',`Beheer: ${data.action} door ${who}.`);
      }
      await service.audit(tx,req.user.id,`admin_${data.action}`,d.id);
    });
    res.json(result);
  }));
  app.post('/api/admin/devices/:id/config',auth,admin,requestLimiter(10),asyncRoute(async(req,res)=>{
    const data=z.object({name:z.string().max(32).optional(),led_max:z.number().int().min(0).max(255).optional(),printer_baud:z.number().int().min(1200).max(921600).optional(),printer_speed:z.union([25,30,37,50,56,62].map(v=>z.literal(v))).optional(),heat:z.object({enabled:z.boolean(),dots:z.number().int().min(0).max(255),time:z.number().int().min(0).max(255),interval:z.number().int().min(0).max(255)}).optional(),button_normally_closed:z.boolean().optional(),low_tx_power:z.boolean().optional(),
      // Firmware 0.4+: move the printer to another server (an https origin, same rules as the firmware).
      server_url:z.string().max(200).regex(/^https:\/\/[^/?#@\\\s]+$/).optional(),
      print_low_priority:z.boolean().optional(),print_prefetch:z.boolean().optional(),
      confirm:z.literal(true).optional()}).strict().parse(req.body);
    const confirmed=data.confirm===true;delete data.confirm;requireThat(Object.keys(data).length>0,400,'Geen instelling opgegeven.');
    requireThat(!data.server_url||confirmed,400,'Bevestig het wisselen van server.');
    let commandId=null;
    await db.tx(async tx=>{const d=await tx.one('SELECT * FROM devices WHERE id=$1',[req.params.id]);requireThat(deviceAvailable(d),409,'Printer is offline.');
      // Older firmware acks unknown keys without acting on them: refuse instead of a false "ok".
      const caps=Array.isArray(d.state?.caps)?d.state.caps:[];
      requireThat(!data.server_url||caps.includes('server_url'),409,'Deze firmware kan nog niet van server wisselen (0.4 of nieuwer nodig).');
      requireThat((data.print_low_priority===undefined&&data.print_prefetch===undefined)||caps.includes('print_tuning'),409,'Deze firmware kent deze printinstellingen nog niet (0.4 of nieuwer nodig).');commandId=await service.addCommand(tx,d.id,'config',data);await service.audit(tx,req.user.id,'expert_config',d.id);service.log(d.id,'info',`Instellingen gewijzigd door @${req.user.username}: ${JSON.stringify(data)}`);});res.json({ok:true,command_id:commandId});
  }));
  app.post('/api/admin/firmware/inspect',auth,admin,requestLimiter(20),asyncRoute(async(req,res)=>{
    const data=z.object({head:z.string().max(400000)}).parse(req.body);
    res.json(inspectFirmware(Buffer.from(data.head,'base64')));
  }));
  app.post('/api/admin/releases',auth,admin,requestLimiter(10),asyncRoute(async(req,res)=>{
    const data=z.object({board:z.enum(['lolin_c3_mini','lolin_s3_mini']).optional(),version:z.string().regex(/^[a-zA-Z0-9.+_-]{1,32}$/).optional(),notes:z.string().max(500).optional(),binary:z.string().min(16).max(12*1024*1024)}).parse(req.body);
    requireThat(/^[A-Za-z0-9+/=]+$/.test(data.binary),400,'Ongeldige binaire encoding.');
    const bytes=Buffer.from(data.binary,'base64');requireThat(bytes.length>100 && bytes.length<=1966080 && bytes[0]===0xe9,400,'Geen ESP32-applicatiebestand (firmware.bin), of groter dan het OTA-slot.');
    const found=inspectFirmware(bytes),board=data.board||found.board,version=data.version||found.version;
    requireThat(board,400,'Kies het board (C3 of S3).');requireThat(version,400,'Vul de versie in.');
    if(found.board)requireThat(found.board===board,400,`Dit bestand is voor ${found.board}, niet voor ${board}.`);
    // The same file twice is one release, so a script can upload before every update.
    const same=await db.one('SELECT id,board,version,sha256,size,created_at,notes FROM releases WHERE sha256=$1 AND board=$2',[hash(bytes),board]);
    if(same)return res.json({...numbers(same,'created_at','size'),existing:true});
    const id=randomUUID();
    if(storage.putFirmware)await storage.putFirmware(id,bytes);
    else{await mkdir(path.join(config.dataDir,'firmware'),{recursive:true});await writeFile(path.join(config.dataDir,'firmware',`${id}.bin`),bytes,{mode:0o600});}
    const r=await db.one('INSERT INTO releases(id,board,version,sha256,size,created_at,notes) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,board,version,sha256,size,created_at,notes',[id,board,version,hash(bytes),bytes.length,Date.now(),data.notes||null]);res.status(201).json(r);
  }));
  app.delete('/api/admin/releases/:id',auth,admin,asyncRoute(async(req,res)=>{
    uuid.parse(req.params.id);
    await db.tx(async tx=>{
      requireThat(!(await tx.one("SELECT id FROM ota_deployments WHERE release_id=$1 AND state NOT IN ('success','rolled_back','failed','uncertain')",[req.params.id])),409,'Deze release wordt nu geïnstalleerd.');
      await tx.query('UPDATE ota_deployments SET release_id=NULL WHERE release_id=$1',[req.params.id]);
      await tx.query('DELETE FROM releases WHERE id=$1',[req.params.id]);
    });
    if(storage.deleteFirmware)await storage.deleteFirmware(req.params.id).catch(()=>{});
    res.json({ok:true});
  }));
  app.post('/api/admin/ota',auth,admin,requestLimiter(20),asyncRoute(async(req,res)=>{
    const data=z.object({device_id:z.string(),release_id:uuid,force:z.boolean().optional()}).parse(req.body);
    const result={ok:true,deployment_id:randomUUID(),command_id:null};
    await db.tx(async tx=>{
      const d=await tx.one('SELECT * FROM devices WHERE id=$1',[data.device_id]),r=await tx.one('SELECT * FROM releases WHERE id=$1',[data.release_id]);
      requireThat(d && r,404,'Printer of release niet gevonden.');
      requireThat(!d.state.board || d.state.board===r.board,400,`Deze firmware is voor ${r.board}; de printer is ${d.state.board}.`);
      requireThat(data.force || d.state.fw!==r.version,400,'Deze versie draait al. Kies "Toch installeren" om opnieuw te flashen.');
      requireThat(deviceReady(d),409,'Printer is offline, bezig of heeft geen papier.');
      requireThat(!(await tx.one("SELECT id FROM jobs WHERE device_id=$1 AND state IN ('dispatched','accepted','printing')",[d.id])),409,'Wacht tot de huidige print klaar is.');
      requireThat(!(await service.otaRunning(tx,d.id)),409,'Er loopt al een update.');
      const e=Date.now()+30*60000,url=`${config.publicUrl}/firmware/${r.id}.bin?e=${e}&s=${signature(config.downloadSecret,`firmware:${r.id}`,e)}`;
      const command=await service.addCommand(tx,d.id,'ota',{board:r.board,version:r.version,url,sha256:r.sha256,size:r.size,force:!!data.force});
      await tx.query("INSERT INTO ota_deployments(id,device_id,release_id,command_id,state,created_at) VALUES($1,$2,$3,$4,'queued',$5)",[result.deployment_id,d.id,r.id,command,Date.now()]);
      result.command_id=command;
      await service.audit(tx,req.user.id,'ota_dispatched',d.id);
      service.log(d.id,'info',`Firmware-update naar ${r.version} klaargezet door @${req.user.username}.`);
    });res.json(result);
  }));
  // Who may open Beheer. Nobody switches themselves off, so there is always an admin left.
  app.post('/api/admin/users/:id/admin',auth,admin,asyncRoute(async(req,res)=>{
    uuid.parse(req.params.id);requireThat(!req.viaToken,403,'Doe dit in de browser (Beheer).');
    const {enabled}=z.object({enabled:z.boolean()}).parse(req.body);
    await db.tx(async tx=>{
      const me=await tx.one(`SELECT u.*,${anyAdmin} FROM users u WHERE u.id=$1`,[req.user.id]);
      requireThat(isAdmin(me),403,'Alleen voor beheerders.');
      requireThat(enabled||req.params.id!==me.id,400,'Jezelf kun je niet uitzetten. Vraag het een andere beheerder.');
      requireThat(await tx.one('UPDATE users SET is_admin=$2 WHERE id=$1 RETURNING id',[req.params.id,enabled]),404,'Gebruiker niet gevonden.');
      // The first choice closes Beheer for everybody else: whoever makes it stays in.
      if(enabled && openToAll(me))await tx.query('UPDATE users SET is_admin=TRUE WHERE id=$1',[me.id]);
      await service.audit(tx,me.id,enabled?'admin_on':'admin_off',req.params.id);
    });
    res.json({ok:true});
  }));
  // Who may run channels (the Redactie).
  app.post('/api/admin/users/:id/maker',auth,admin,asyncRoute(async(req,res)=>{
    uuid.parse(req.params.id);requireThat(!req.viaToken,403,'Doe dit in de browser (Beheer).');
    const {enabled}=z.object({enabled:z.boolean()}).parse(req.body);
    await db.tx(async tx=>{
      requireThat(await tx.one('UPDATE users SET channel_maker=$2 WHERE id=$1 RETURNING id',[req.params.id,enabled]),404,'Gebruiker niet gevonden.');
      await service.audit(tx,req.user.id,enabled?'maker_on':'maker_off',req.params.id);
    });
    res.json({ok:true});
  }));
  app.post('/api/admin/invites',auth,admin,requestLimiter(20,3600000),asyncRoute(async(req,res)=>{
    const code=Array.from({length:10},()=>INVITE_ALPHABET[randomInt(INVITE_ALPHABET.length)]).join('');
    await db.query('INSERT INTO pilot_invites(token_hash,expires,created_at) VALUES($1,$2,$3)',[hash(code),Date.now()+30*86400000,Date.now()]);
    await db.tx(tx=>service.audit(tx,req.user.id,'invite_created',null));
    res.status(201).json({code,expires:Date.now()+30*86400000});
  }));
  app.get('/firmware/:file',asyncRoute(async(req,res)=>{
    const match=/^([a-f0-9-]{36})\.bin$/.exec(req.params.file);requireThat(match,404,'Firmware niet gevonden.');
    requireThat(verifySignature(config.downloadSecret,`firmware:${match[1]}`,req.query.e,req.query.s),403,'Downloadlink ongeldig.');
    const r=await db.one('SELECT id FROM releases WHERE id=$1',[match[1]]);requireThat(r,404,'Firmware niet gevonden.');
    const bytes=storage.getFirmware?await storage.getFirmware(r.id):await readFile(path.join(config.dataDir,'firmware',`${r.id}.bin`));
    res.set('Cache-Control','no-store, no-transform').type('application/octet-stream').set('Content-Length',String(bytes.length)).end(bytes);
  }));
  app.get('/api/dev/sim',auth,dev,asyncRoute(async(req,res)=>{
    const list=[];for(const sim of simulators.values())if(!sim.createdBy||sim.createdBy===req.user.id)list.push(sim.snapshot());res.json(list);
  }));
  app.post('/api/dev/sim',auth,dev,requestLimiter(8,3600000),asyncRoute(async(req,res)=>{
    const sim=await DevPrinter.create(config,{createdBy:req.user.id,name:z.string().max(32).parse(req.body.name||'Papieren proefprinter')});
    simulators.set(sim.id,sim);sim.connect();res.status(201).json(sim.snapshot());
  }));
  app.get('/api/dev/sim/:id',auth,dev,asyncRoute(async(req,res)=>res.json((await simOwned(req)).snapshot())));
  app.post('/api/dev/sim/:id/control',auth,dev,requestLimiter(60),asyncRoute(async(req,res)=>{
    const sim=await simOwned(req),data=z.object({action:z.enum(['short','double','long','offline','online','paper_ok','paper_out','paper_unknown','lose_terminal','partial_download','printer_busy','reboot','normal_speed','fast_speed','ota_rollback','crash'])}).parse(req.body);
    await sim.control(data.action);res.json(sim.snapshot());
  }));
  app.get('/api/dev/sim/:id/paper/:job',auth,dev,asyncRoute(async(req,res)=>{
    const sim=await simOwned(req),paper=sim.printed.find(p=>p.job_id===req.params.job);requireThat(paper,404,'Proefafdruk niet beschikbaar.');
    res.type('png').send(paper.png);
  }));
  app.use('/api',(req,res)=>res.status(404).json({error:'API-endpoint niet gevonden.'}));
  const publicDir=fileURLToPath(new URL('../public/',import.meta.url));
  app.get('/sw.js',(req,res,next)=>{res.set('Cache-Control','no-cache');next();});
  app.use(express.static(publicDir,{etag:true,maxAge:0}));
  app.get(['/','/send','/printing-room','/friends','/groep/:code','/abonnement/:code','/redactie','/redactie/:id','/dispatch','/sent','/press','/printer','/account','/claim','/simulator','/handleiding','/admin','/admin/*splat'],(req,res)=>res.sendFile(path.join(publicDir,'index.html')));
  app.use((err,req,res,next)=>{
    if(res.headersSent)return next(err);
    let status=err.status||500,message=err.message;
    if(err instanceof z.ZodError){status=400;message=err.issues[0]?.message||'Ongeldige invoer.';}
    if(err.code==='ENOENT'){status=404;message='Bestand niet beschikbaar.';}
    if(err.type==='entity.too.large'){status=413;message='Te groot. Gebruik een kleinere afbeelding of minder blokken.';}
    if(status>=500){console.error('API-fout:',err.code||err.name,err.message);message='Er ging iets mis op de server. Probeer het opnieuw.';}
    const send=()=>res.status(status).json({error:message,code:err.type==='entity.too.large'?'PAYLOAD_TOO_LARGE':status>=500?'SERVICE_UNAVAILABLE':'REQUEST_REJECTED'});
    if(service.logBuffer?.length)service.flushLogs().finally(send);else send();
  });
  return app;
}
