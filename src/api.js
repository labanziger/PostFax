import express from 'express';
import session from 'express-session';
import { Passport } from 'passport';
import { Strategy as LocalStrategy } from 'passport-local';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { writeFile,readFile,mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSessionStore } from './db.js';
import { passwordHash,passwordMatches,secret,hash,signature,verifySignature,cleanUser,requireThat,AppError } from './security.js';
import { printerProfile } from './profile.js';
import { decodeImage,calibrationRaster } from './raster.js';
import { deviceAvailable,deviceReady } from './service.js';
import { productionProblems } from './config.js';
import { SlipSimulator } from './simulator.js';
import {deviceHttpRouter} from './device-http.js';
import {maintenanceRouter} from './maintenance.js';
import {durableLimiter} from './rate-limit.js';

const username=z.string().regex(/^[a-z0-9_]{3,24}$/,'Gebruik 3–24 kleine letters, cijfers of underscores.');
const userInput=z.object({username,password:z.string().min(12).max(128),display_name:z.string().trim().min(1).max(48)});
const uuid=z.string().uuid();
const loopback=req=>['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress||'');
const asyncRoute=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
const limiter=(max,windowMs=60000)=>rateLimit({windowMs,limit:max,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'Even rustig aan. Probeer het zo opnieuw.'}});

export function createApp(service,config,simulators=new Map()) {
  const {db,storage}=service,app=express(),passport=new Passport();
  const requestLimiter=(max,windowMs=60000)=>config.serverless?durableLimiter(db,`browser:${max}:${windowMs}`,max,windowMs):limiter(max,windowMs);
  app.disable('x-powered-by');
  if(config.production)app.set('trust proxy',1);
  app.use(helmet({contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'"],styleSrc:["'self'"],imgSrc:["'self'",'data:','blob:'],connectSrc:["'self'"],fontSrc:["'self'"],upgradeInsecureRequests:config.production?[]:null}},strictTransportSecurity:config.production?undefined:false}));
  if(config.transport==='https-poll'){
    app.use('/api/device/v1',deviceHttpRouter(service));
    app.use('/api/internal',maintenanceRouter(service));
  }
  app.use(express.json({limit:config.serverless?4000000:'24mb'}));
  app.use(session({name:'postfax.sid',secret:config.sessionSecret,store:new DatabaseSessionStore(db),resave:false,saveUninitialized:false,cookie:{httpOnly:true,sameSite:'lax',secure:config.production,maxAge:7*86400000}}));
  app.use(passport.initialize());app.use(passport.session());
  passport.use(new LocalStrategy(async(name,password,done)=>{
    try {const u=await db.one('SELECT * FROM users WHERE username=$1',[String(name).toLowerCase()]);const valid=await passwordMatches(password,u?.password_hash);done(null,valid?u:false);}
    catch(e){done(e);}
  }));
  passport.serializeUser((user,done)=>done(null,user.id));
  passport.deserializeUser((id,done)=>db.one('SELECT * FROM users WHERE id=$1',[id]).then(user=>done(null,user||false),done));
  app.use('/api',(req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(['GET','HEAD','OPTIONS'].includes(req.method))return next();
    const origin=req.get('origin');
    const allowedOrigins=[new URL(config.publicUrl).origin];
    if(!config.production)allowedOrigins.push(`http://127.0.0.1:${config.port}`,`http://localhost:${config.port}`);
    if(origin && !allowedOrigins.includes(origin))return next(new AppError(403,'Ongeldige aanvraagherkomst.'));
    if(!req.session.csrf || req.get('x-csrf-token')!==req.session.csrf)return next(new AppError(403,'Beveiligingstoken ontbreekt. Vernieuw de pagina.'));
    next();
  });
  const auth=(req,res,next)=>req.user?next():next(new AppError(401,'Log eerst in.'));
  const admin=(req,res,next)=>req.user && config.adminUsernames.includes(req.user.username)?next():next(new AppError(403,'Alleen voor beheerders.'));
  const dev=(req,res,next)=>{
    if(!config.enableSimulator || config.production || !loopback(req))return next(new AppError(404,'Niet beschikbaar.'));
    next();
  };
  const owned=async(req)=>{
    const d=await db.one('SELECT * FROM devices WHERE id=$1 AND owner_id=$2',[req.params.id,req.user.id]);
    requireThat(d,404,'Printer niet gevonden.');return d;
  };
  const publicDevice=d=>({id:d.id,name:d.name,online:deviceAvailable(d),paper:d.state.paper||'unknown',printer:d.state.printer||'unknown',fw:d.state.fw||null,board:d.state.board||null,state_at:Number(d.state_at),desired_led:d.desired_led,designated:d.designated});
  const simOwned=async req=>{
    const sim=simulators.get(req.params.id);
    requireThat(sim && (sim.createdBy===req.user.id || (await db.one('SELECT id FROM devices WHERE id=$1 AND owner_id=$2',[sim.id,req.user.id]))),404,'Simulator niet gevonden.');return sim;
  };
  async function login(req,user){
    await new Promise((resolve,reject)=>req.session.regenerate(e=>e?reject(e):resolve()));
    await new Promise((resolve,reject)=>req.login(user,e=>e?reject(e):resolve()));
    req.session.csrf=secret(24);
    await new Promise((resolve,reject)=>req.session.save(e=>e?reject(e):resolve()));
    return {user:cleanUser(user),csrf:req.session.csrf};
  }
  app.get('/health',asyncRoute(async(req,res)=>{
    await db.one('SELECT 1');
    if(config.transport==='https-poll'){
      const migrated=!!(await db.one("SELECT id FROM schema_migrations WHERE id='002-retired-boots.sql'"));
      const privateStorage=await storage.health();const problems=productionProblems(config);
      return res.status(migrated&&privateStorage?200:503).set('Cache-Control','no-store').json({ok:migrated&&privateStorage,service:'postfax',database:true,storage:privateStorage,transport:'https-poll',pilot:config.pilotMode,launch_ready:!config.pilotMode&&problems.length===0,production:config.production});
    }
    const mqtt=service.isWorkerConnected?.()??false;res.status(mqtt?200:503).json({ok:mqtt,service:'postfax',database:true,mqtt,production:config.production});
  }));
  app.get('/internal/local-diagnostics',asyncRoute(async(req,res)=>{
    // Read-only operator access for a local CLI; never exposed to browsers or production.
    requireThat(!config.production && loopback(req),404,'Niet beschikbaar.');
    requireThat(req.get('x-postfax-operator')===signature(config.workerSecret,'local-diagnostics','v1'),403,'Alleen voor de lokale operator.');
    const devices=await db.rows('SELECT id,owner_id IS NOT NULL AS claimed,online,state,state_at,created_at FROM devices ORDER BY created_at DESC');
    const results=[];
    for(const d of devices){const counts=await db.rows("SELECT kind,state,count(*)::int AS count FROM messages WHERE device_id=$1 GROUP BY kind,state",[d.id]);results.push({id:d.id,claimed:d.claimed,online:d.online&&Date.now()-Number(d.state_at)<150000,fw:d.state.fw,board:d.state.board,paper:d.state.paper,printer:d.state.printer,printer_cts:d.state.printer_cts,state_at:Number(d.state_at),queue:counts});}
    res.set('Cache-Control','no-store').json({devices:results,mqtt:service.isWorkerConnected?.()??false});
  }));
  app.get('/api/session',asyncRoute(async(req,res)=>{
    req.session.csrf ||= secret(24);
    res.json({user:cleanUser(req.user),csrf:req.session.csrf,admin:!!req.user&&config.adminUsernames.includes(req.user.username),simulator:config.enableSimulator&&!config.production&&loopback(req),profile:printerProfile,broker_url:config.transport==='https-poll'?null:config.publicMqttUrl,transport:config.transport,invite_required:config.inviteRequired});
  }));
  app.post('/api/auth/register',requestLimiter(10,3600000),asyncRoute(async(req,res)=>{
    const data=userInput.parse(req.body),id=randomUUID(),digest=await passwordHash(data.password);
    let user;
    try{user=await db.tx(async tx=>{
      let invite;
      if(config.inviteRequired){
        requireThat(typeof req.body.invite_code==='string',403,'Gebruik een persoonlijke uitnodigingscode.');
        invite=await tx.one('SELECT token_hash FROM pilot_invites WHERE token_hash=$1 AND used_by IS NULL AND expires>$2',[hash(req.body.invite_code),Date.now()]);
        requireThat(invite,403,'Uitnodiging ongeldig of al gebruikt.');
        requireThat(Number((await tx.one('SELECT count(*)::int AS count FROM users')).count)<2,403,'Deze pilot heeft al twee accounts.');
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
  app.patch('/api/me',auth,requestLimiter(20),asyncRoute(async(req,res)=>{
    const data=z.object({display_name:z.string().trim().min(1).max(48),bio:z.string().max(280),discoverable:z.boolean(),avatar:z.string().nullable().optional()}).parse(req.body);
    let avatar=req.user.avatar;
    if(data.avatar===null)avatar=null;
    else if(data.avatar){const image=await sharp(decodeImage(data.avatar),{limitInputPixels:16000000}).rotate().resize(96,96,{fit:'cover'}).jpeg({quality:80}).toBuffer();avatar=`data:image/jpeg;base64,${image.toString('base64')}`;}
    const updated=await db.one('UPDATE users SET display_name=$2,bio=$3,discoverable=$4,avatar=$5 WHERE id=$1 RETURNING *',[req.user.id,data.display_name,data.bio,data.discoverable,avatar]);
    res.json(cleanUser(updated));
  }));
  app.post('/api/me/password',auth,requestLimiter(5),asyncRoute(async(req,res)=>{
    const data=z.object({current:z.string(),password:z.string().min(12).max(128)}).parse(req.body);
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
  app.get('/api/friends',auth,asyncRoute(async(req,res)=>{
    const rows=await db.rows("SELECT u.id,u.username,u.display_name,u.bio,u.avatar,r.state AS relationship,r.requester,r.blocked_by,(d.id IS NOT NULL) AS has_printer FROM relationships r JOIN users u ON u.id=CASE WHEN r.a=$1 THEN r.b ELSE r.a END LEFT JOIN devices d ON d.owner_id=u.id AND d.designated=TRUE WHERE r.a=$1 OR r.b=$1 ORDER BY u.username",[req.user.id]);res.json(rows);
  }));
  app.post('/api/friends/:id/:action',auth,requestLimiter(30,3600000),asyncRoute(async(req,res)=>{uuid.parse(req.params.id);res.json(await service.relationship(req.user.id,req.params.id,req.params.action));}));
  app.get('/api/devices',auth,asyncRoute(async(req,res)=>{
    const rows=await db.rows('SELECT * FROM devices WHERE owner_id=$1',[req.user.id]);
    const result=[];
    for(const d of rows){const queue=await db.rows("SELECT m.id,m.state,m.height,m.created_at,m.error,u.username AS sender FROM messages m LEFT JOIN users u ON u.id=m.sender_id WHERE m.device_id=$1 AND m.kind='personal' AND m.state NOT IN ('printed','discarded') ORDER BY m.position",[d.id]);result.push({...publicDevice(d),pending:queue.length,queue});}
    res.json(result);
  }));
  app.post('/api/devices/claim',auth,requestLimiter(12,15*60000),asyncRoute(async(req,res)=>{res.json(await service.claim(req.user.id,req.body.code));}));
  app.post('/api/devices/:id/action',auth,requestLimiter(15),asyncRoute(async(req,res)=>{
    const d=await owned(req),data=z.object({action:z.enum(['identify','ping','get_state','open_portal','reboot','reset_credentials','remove']),confirm:z.boolean().optional()}).parse(req.body);
    const action=data.action;
    if(['open_portal','reboot','reset_credentials','remove'].includes(action))requireThat(data.confirm,400,'Bevestig deze printeractie.');
    await db.tx(async tx=>{
      if(action==='reset_credentials'){
        requireThat(!(await tx.one("SELECT id FROM messages WHERE device_id=$1 AND state IN ('dispatched','accepted','printing','uncertain')",[d.id])),409,'Los actieve of onzekere prints eerst op.');
        await tx.query('UPDATE devices SET credential_hash=NULL,credential_reset_until=$2 WHERE id=$1',[d.id,Date.now()+10*60000]);
        await tx.query('DELETE FROM device_http_sessions WHERE device_id=$1',[d.id]);
      }else if(action==='remove'){
        requireThat(!(await tx.one("SELECT id FROM messages WHERE device_id=$1 AND state NOT IN ('printed','discarded')",[d.id])),409,'Rond de wachtrij eerst af of gooi wachtende post bewust weg.');
        await tx.query('UPDATE devices SET owner_id=NULL,claim_issued_at=0 WHERE id=$1',[d.id]);
        await tx.query('DELETE FROM claims WHERE device_id=$1',[d.id]);
      }else{
        requireThat(deviceAvailable(d),409,'Printer is niet bereikbaar.');
        if(['reboot','open_portal'].includes(action))requireThat(deviceReady(d) && !(await tx.one("SELECT id FROM jobs WHERE device_id=$1 AND state IN ('authorized','dispatched','accepted','printing','uncertain')",[d.id])),409,'Rond actieve prints eerst af.');
        await service.addCommand(tx,d.id,action);
      }
      await service.audit(tx,req.user.id,`device_${action}`,d.id);
    });
    res.json({ok:true});
  }));
  app.post('/api/renders',auth,requestLimiter(45),asyncRoute(async(req,res)=>{res.status(201).json(await service.createRender(req.user,req.body.blocks));}));
  app.get('/api/renders/:id/preview',auth,asyncRoute(async(req,res)=>{
    uuid.parse(req.params.id);
    const r=await db.one('SELECT r.* FROM renders r WHERE r.id=$1 AND r.user_id=$2 AND r.expires>$3 AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.render_id=r.id) AND NOT EXISTS(SELECT 1 FROM deletions d WHERE d.render_id=r.id)',[req.params.id,req.user.id,Date.now()]);
    requireThat(r,404,'Voorbeeld niet beschikbaar.');res.type('png').send(await storage.get(r.id,'png'));
  }));
  app.post('/api/messages',auth,requestLimiter(20),asyncRoute(async(req,res)=>{
    const data=z.object({recipient_id:uuid,render_id:uuid}).parse(req.body);
    res.status(201).json(await service.send(req.user.id,data.recipient_id,data.render_id));
  }));
  app.get('/api/dispatch',auth,asyncRoute(async(req,res)=>{
    res.json(await db.rows("SELECT m.id,m.state,m.created_at,m.printed_at,m.height,m.error,u.username AS recipient,u.display_name FROM messages m JOIN users u ON u.id=m.recipient_id WHERE m.sender_id=$1 AND m.kind='personal' ORDER BY m.position DESC LIMIT 100",[req.user.id]));
  }));
  app.post('/api/messages/:id/resolve',auth,requestLimiter(20),asyncRoute(async(req,res)=>{
    uuid.parse(req.params.id);const data=z.object({action:z.enum(['discard','retry','printed']),accept_risk:z.boolean().optional()}).parse(req.body);
    res.json(await service.resolve(req.user.id,req.params.id,data.action,data.accept_risk));
  }));
  app.get('/api/notifications',auth,asyncRoute(async(req,res)=>res.json(await db.rows('SELECT id,kind,created_at,seen FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20',[req.user.id]))));
  app.get('/api/snapshot',auth,asyncRoute(async(req,res)=>{
    const friends=await db.rows("SELECT u.id,u.username,u.display_name,u.bio,u.avatar,r.state AS relationship,r.requester,r.blocked_by,(d.id IS NOT NULL) AS has_printer FROM relationships r JOIN users u ON u.id=CASE WHEN r.a=$1 THEN r.b ELSE r.a END LEFT JOIN devices d ON d.owner_id=u.id AND d.designated=TRUE WHERE r.a=$1 OR r.b=$1 ORDER BY u.username",[req.user.id]);
    const deviceRows=await db.rows('SELECT * FROM devices WHERE owner_id=$1',[req.user.id]),devices=[];
    for(const device of deviceRows){const queue=await db.rows("SELECT m.id,m.state,m.height,m.created_at,m.error,u.username AS sender FROM messages m LEFT JOIN users u ON u.id=m.sender_id WHERE m.device_id=$1 AND m.kind='personal' AND m.state NOT IN ('printed','discarded') ORDER BY m.position",[device.id]);devices.push({...publicDevice(device),pending:queue.length,queue});}
    const dispatch=await db.rows("SELECT m.id,m.state,m.created_at,m.printed_at,m.height,m.error,u.username AS recipient,u.display_name FROM messages m JOIN users u ON u.id=m.recipient_id WHERE m.sender_id=$1 AND m.kind='personal' ORDER BY m.position DESC LIMIT 100",[req.user.id]);
    const notifications=await db.rows('SELECT id,kind,created_at,seen FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20',[req.user.id]);
    res.json({friends,devices,dispatch,notifications});
  }));
  app.post('/api/notifications/seen',auth,asyncRoute(async(req,res)=>{await db.query('UPDATE notifications SET seen=TRUE WHERE user_id=$1',[req.user.id]);res.json({ok:true});}));
  app.get('/files/:file',asyncRoute(async(req,res)=>{
    res.set('Cache-Control','no-store, private, no-transform');
    const match=/^([a-f0-9-]{36})\.bin$/.exec(req.params.file);requireThat(match,404,'Bestand niet gevonden.');
    const id=match[1];requireThat(verifySignature(config.downloadSecret,id,req.query.e,req.query.s),403,'Downloadlink ongeldig of verlopen.');
    const row=await db.one("SELECT r.* FROM renders r WHERE r.id=$1 AND NOT EXISTS(SELECT 1 FROM deletions d WHERE d.render_id=r.id) AND EXISTS(SELECT 1 FROM messages m WHERE m.render_id=r.id AND m.state IN ('dispatched','accepted','printing','uncertain','failed'))",[id]);
    requireThat(row,404,'Bestand niet meer beschikbaar.');
    const bytes=await storage.get(id);res.type('application/octet-stream').set('Content-Length',String(bytes.length)).send(bytes);
  }));
  app.get('/api/admin',auth,admin,asyncRoute(async(req,res)=>{
    const [devices,jobs,commands,audit,releases,ota]=await Promise.all([
      db.rows('SELECT id,owner_id,online,state,state_at,created_at FROM devices ORDER BY created_at DESC'),
      db.rows('SELECT id,device_id,state,error,created_at,deadline FROM jobs ORDER BY created_at DESC LIMIT 80'),
      db.rows('SELECT id,device_id,type,state,error,created_at FROM commands ORDER BY created_at DESC LIMIT 80'),
      db.rows('SELECT * FROM audit ORDER BY created_at DESC LIMIT 80'),
      db.rows('SELECT * FROM releases ORDER BY created_at DESC'),db.rows('SELECT * FROM ota_deployments ORDER BY created_at DESC LIMIT 40'),
    ]);res.json({devices,jobs,commands,audit,releases,ota,production_gates:productionProblems(config),profile:printerProfile});
  }));
  app.post('/api/admin/devices/:id/config',auth,admin,requestLimiter(10),asyncRoute(async(req,res)=>{
    const data=z.object({name:z.string().max(32).optional(),led_max:z.number().int().min(0).max(255).optional(),printer_baud:z.number().int().min(1200).max(921600).optional(),heat:z.object({enabled:z.boolean(),dots:z.number().int().min(0).max(255),time:z.number().int().min(0).max(255),interval:z.number().int().min(0).max(255)}).optional(),button_normally_closed:z.boolean().optional(),low_tx_power:z.boolean().optional(),confirm:z.literal(true)}).strict().parse(req.body);
    delete data.confirm;requireThat(Object.keys(data).length>0,400,'Geen instelling opgegeven.');
    await db.tx(async tx=>{const d=await tx.one('SELECT * FROM devices WHERE id=$1',[req.params.id]);requireThat(deviceReady(d),409,'Printer is niet beschikbaar.');await service.addCommand(tx,d.id,'config',data);await service.audit(tx,req.user.id,'expert_config',d.id);});res.json({ok:true});
  }));
  app.post('/api/admin/devices/:id/test-print',auth,admin,requestLimiter(3,3600000),asyncRoute(async(req,res)=>{
    const data=z.object({height:z.union([z.literal(96),z.literal(3900)]),confirm:z.literal(true)}).parse(req.body);
    const file=await storage.put(calibrationRaster(data.height));let kept=false;
    try{
      await db.tx(async tx=>{
        const d=await tx.one('SELECT * FROM devices WHERE id=$1',[req.params.id]);
        requireThat(deviceReady(d) && !(await tx.one("SELECT id FROM jobs WHERE device_id=$1 AND state IN ('authorized','dispatched','accepted','printing','uncertain')",[d?.id||''])),409,'Printer moet vrij en bereikbaar zijn.');
        await tx.query("INSERT INTO renders(id,device_id,height,digest,created_at,expires,purpose) VALUES($1,$2,$3,$4,$5,0,'calibration')",[file.id,d.id,file.height,file.digest,Date.now()]);
        const id=randomUUID(),batch=randomUUID();
        await tx.query("INSERT INTO messages(id,device_id,render_id,kind,state,height,created_at) VALUES($1,$2,$3,'calibration','authorized',$4,$5)",[id,d.id,file.id,file.height,Date.now()]);
        await tx.query("INSERT INTO batches(id,device_id,kind,created_at) VALUES($1,$2,'admin_test',$3)",[batch,d.id,Date.now()]);
        await service.makeJob(tx,{id,device_id:d.id},batch);await service.audit(tx,req.user.id,`calibration_${data.height}`,d.id);kept=true;
      });
    }finally{if(!kept)await storage.delete(file.id);}
    res.json({ok:true,height:file.height,bytes:file.height*printerProfile.bytes_per_row,feed_lines:printerProfile.feed_lines});
  }));
  app.post('/api/admin/releases',auth,admin,requestLimiter(5),asyncRoute(async(req,res)=>{
    const data=z.object({board:z.enum(['lolin_c3_mini','lolin_s3_mini']),version:z.string().regex(/^[a-zA-Z0-9.+_-]{1,32}$/),binary:z.string().min(16).max(12*1024*1024)}).parse(req.body);
    requireThat(/^[A-Za-z0-9+/=]+$/.test(data.binary),400,'Ongeldige binaire encoding.');
    const bytes=Buffer.from(data.binary,'base64');requireThat(bytes.length>100 && bytes.length<=8*1024*1024 && bytes[0]===0xe9,400,'Geen ondersteund ESP-firmwarebestand.');
    const id=randomUUID();
    if(storage.putFirmware)await storage.putFirmware(id,bytes);
    else{await mkdir(path.join(config.dataDir,'firmware'),{recursive:true});await writeFile(path.join(config.dataDir,'firmware',`${id}.bin`),bytes,{mode:0o600});}
    const r=await db.one('INSERT INTO releases(id,board,version,sha256,size,created_at) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',[id,data.board,data.version,hash(bytes),bytes.length,Date.now()]);res.status(201).json(r);
  }));
  app.post('/api/admin/ota',auth,admin,requestLimiter(5),asyncRoute(async(req,res)=>{
    const data=z.object({device_id:z.string(),release_id:uuid,confirm:z.literal(true)}).parse(req.body);
    if(config.production)requireThat(productionProblems(config).length===0,403,'Productie-TLS is niet geverifieerd.');
    await db.tx(async tx=>{
      const d=await tx.one('SELECT * FROM devices WHERE id=$1',[data.device_id]),r=await tx.one('SELECT * FROM releases WHERE id=$1',[data.release_id]);
      requireThat(d && r && d.state.board===r.board,400,'Board van firmware en printer verschilt.');
      requireThat(d.state.fw!==r.version,400,'Deze versie draait al.');
      requireThat(deviceReady(d) && !(await tx.one("SELECT id FROM jobs WHERE device_id=$1 AND state IN ('authorized','dispatched','accepted','printing','uncertain')",[d.id])),409,'Printer is niet vrij voor OTA.');
      requireThat(!(await tx.one("SELECT id FROM ota_deployments WHERE device_id=$1 AND state NOT IN ('success','rolled_back','failed','uncertain')",[d.id])),409,'Er loopt al een update.');
      const e=Date.now()+30*60000,url=`${config.publicUrl}/firmware/${r.id}.bin?e=${e}&s=${signature(config.downloadSecret,`firmware:${r.id}`,e)}`;
      const command=await service.addCommand(tx,d.id,'ota',{board:r.board,version:r.version,url,sha256:r.sha256,size:r.size,force:false});
      await tx.query("INSERT INTO ota_deployments(id,device_id,release_id,command_id,state,created_at) VALUES($1,$2,$3,$4,'queued',$5)",[randomUUID(),d.id,r.id,command,Date.now()]);
      await service.audit(tx,req.user.id,'ota_dispatched',d.id);
    });res.json({ok:true});
  }));
  app.get('/firmware/:file',asyncRoute(async(req,res)=>{
    const match=/^([a-f0-9-]{36})\.bin$/.exec(req.params.file);requireThat(match,404,'Firmware niet gevonden.');
    requireThat(verifySignature(config.downloadSecret,`firmware:${match[1]}`,req.query.e,req.query.s),403,'Downloadlink ongeldig.');
    const r=await db.one('SELECT id FROM releases WHERE id=$1',[match[1]]);requireThat(r,404,'Firmware niet gevonden.');
    res.set('Cache-Control','no-store, no-transform').type('application/octet-stream').send(storage.getFirmware?await storage.getFirmware(r.id):await readFile(path.join(config.dataDir,'firmware',`${r.id}.bin`)));
  }));
  app.get('/api/dev/sim',auth,dev,asyncRoute(async(req,res)=>{
    const list=[];for(const sim of simulators.values())if(sim.createdBy===req.user.id)list.push(sim.snapshot());res.json(list);
  }));
  app.post('/api/dev/sim',auth,dev,requestLimiter(8,3600000),asyncRoute(async(req,res)=>{
    const id=`slip-${secret(6)}`,sim=await SlipSimulator.create(config,{id,createdBy:req.user.id,name:z.string().max(32).parse(req.body.name||'Papieren proefprinter')});
    simulators.set(id,sim);await sim.connect();res.status(201).json(sim.snapshot());
  }));
  app.get('/api/dev/sim/:id',auth,dev,asyncRoute(async(req,res)=>res.json((await simOwned(req)).snapshot())));
  app.post('/api/dev/sim/:id/control',auth,dev,requestLimiter(60),asyncRoute(async(req,res)=>{
    const sim=await simOwned(req),data=z.object({action:z.enum(['short','double','long','offline','online','paper_ok','paper_out','paper_unknown','lose_terminal','partial_download','printer_busy','reboot','normal_speed','fast_speed'])}).parse(req.body);
    await sim.control(data.action);res.json(sim.snapshot());
  }));
  app.get('/api/dev/sim/:id/paper/:job',auth,dev,asyncRoute(async(req,res)=>{
    const sim=await simOwned(req),paper=sim.printed.find(p=>p.job_id===req.params.job);requireThat(paper,404,'Proefafdruk niet beschikbaar.');
    res.type('png').send(paper.png);
  }));
  app.use('/api',(req,res)=>res.status(404).json({error:'API-endpoint niet gevonden.'}));
  const publicDir=fileURLToPath(new URL('../public/',import.meta.url));
  app.use(express.static(publicDir,{etag:true,maxAge:0}));
  app.get(['/','/printing-room','/friends','/dispatch','/press','/account','/claim','/simulator','/admin'],(req,res)=>res.sendFile(path.join(publicDir,'index.html')));
  app.use((err,req,res,next)=>{
    if(res.headersSent)return next(err);
    let status=err.status||500,message=err.message;
    if(err instanceof z.ZodError){status=400;message=err.issues[0]?.message||'Ongeldige invoer.';}
    if(err.code==='ENOENT'){status=404;message='Bestand niet beschikbaar.';}
    if(status>=500){console.error('API-fout:',err.code||err.name);message='De drukpers hapert. Probeer het opnieuw.';}
    res.status(status).json({error:message,code:err.type==='entity.too.large'?'PAYLOAD_TOO_LARGE':status>=500?'SERVICE_UNAVAILABLE':'REQUEST_REJECTED'});
  });
  return app;
}
