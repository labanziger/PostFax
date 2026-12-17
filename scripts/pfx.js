#!/usr/bin/env node
// pfx: look at and debug PostFax printers from the command line. Made so a coding agent
// (or a person) can read logs, send commands and install firmware over the air.
// Needs POSTFAX_TOKEN, a key from Beheer → Sleutels. Run: npm run -s pfx -- <command>
import {readFile,copyFile,mkdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';

const HELP=`pfx: debug PostFax printers from the command line.

Setup: make a key in Beheer → Sleutels and put it in PostFax/.env:
  POSTFAX_TOKEN=pfx_...
  POSTFAX_URL=https://post-fax.vercel.app   (the default; http://127.0.0.1:3100 for npm run dev)
Run:   npm run -s pfx -- <command>

Look
  health                           server commit, last migration, storage
  devices                          every printer on one line
  show <printer>                   state, settings, recent commands, updates and jobs
  doctor [printer]                 findings: offline, bad resets, weak wifi, low memory,
                                   stuck jobs or updates, recent warnings and errors
  logs <printer> [-n 40] [--since 2h] [--level warn|error] [--source device|server]
       [--follow [--for 5m] [--until <regex>]]
  crash <printer> [--elf file.elf] the last crash (firmware 0.5+): reason, and its code
                                   addresses as functions and source lines
Act
  watch <printer> [minutes|off]    the printer polls every 2 s (max 30 min): logs and
                                   commands arrive within seconds
  do <printer> <action> [--wait]   identify, ping, get_state, test_print, print_claim,
                                   auto_print on|off, power_save on|off,
                                   reboot, open_portal, clear_jobs (these three need --yes)
  config <printer> key=value...    e.g. led_max=64 or 'heat={"enabled":true,"dots":3,"time":100,"interval":120}'
                                   [--wait]; server_url needs --yes
Firmware
  releases                         uploaded firmware
  release <file.bin> [--notes ..]  upload; the same file twice is one release
  ota <printer> <file.bin|version|release-id|latest> --yes [--force] [--timeout 8m] [--no-follow]
                                   install over the air and follow until the printer runs it
  ship <printer> --yes [--env c3|s3] [--force] [--verbose]
                                   build with PlatformIO, then ota the new firmware.bin

<printer> is a printer id (or part of it), its name, or its owner's username.
--json prints JSON (logs: one object per line). --url overrides POSTFAX_URL.
Exit codes: 0 ok, 1 failed or timed out, 2 usage or access, 3 server unreachable.`;

const BOOLEAN=new Set(['json','yes','follow','force','wait','help','no-follow','verbose']);
const VALUE=new Set(['url','n','since','level','source','for','until','notes','timeout','env','elf']);
const SHORT={'-n':'n','-f':'follow','-y':'yes','-h':'help'};
const root=fileURLToPath(new URL('..',import.meta.url));
const BAD_RESETS={4:'crash',5:'interrupt watchdog',6:'task watchdog',7:'watchdog',9:'brown-out',14:'power glitch',15:'CPU lockup'};
const TERMINAL_COMMAND=['acked','rejected','cancelled','completed'];
const TERMINAL_OTA=['success','rolled_back','failed','uncertain'];
const ENVS={lolin_c3_mini:'c3',lolin_s3_mini:'s3'};
// Firmware 0.5+ reports a crash at the next start in two lines (src/logbuf.cpp).
const CRASH=/^(?:\(voor herstart\) )?Crash-adressen \(([^)]*)\): ([0-9a-f ]+)$/i;
const CRASH_REASON=/^(?:\(voor herstart\) )?Crash vorige start \(Slip [^)]*\): (.*)$/;

class Exit extends Error{constructor(message,code){super(message);this.code=code;}}
const fail=(message,code=1)=>{throw new Exit(message,code);};

function parse(argv){
  const args=[],opts={};
  for(let i=0;i<argv.length;i++){
    const arg=argv[i];
    const name=SHORT[arg]||(arg.startsWith('--')?arg.slice(2).split('=')[0]:null);
    if(!name){args.push(arg);continue;}
    if(BOOLEAN.has(name))opts[name]=true;
    else if(VALUE.has(name)){
      const inline=arg.includes('=')&&arg.startsWith('--')?arg.slice(arg.indexOf('=')+1):undefined;
      opts[name]=inline??argv[++i];
      if(opts[name]===undefined)fail(`--${name} needs a value.`,2);
    }else fail(`Unknown option ${arg}. See: pfx help`,2);
  }
  return {args,opts};
}

// ---------- output ----------
const pad=n=>String(n).padStart(2,'0');
function time(ms){
  if(!ms)return '—';
  const d=new Date(Number(ms)),today=d.toDateString()===new Date().toDateString();
  return `${today?'':`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} `}${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function ago(ms){
  if(!ms)return 'never';
  const s=Math.round((Date.now()-Number(ms))/1000);
  return s<0?'just now':s<90?`${s}s ago`:s<5400?`${Math.round(s/60)}m ago`:s<129600?`${Math.round(s/3600)}h ago`:`${Math.round(s/86400)}d ago`;
}
function duration(text){
  const m=/^(\d+)(s|m|h|d)?$/.exec(String(text??''));
  if(!m)fail(`Bad duration "${text}": use 30s, 10m, 2h or 1d.`,2);
  return Number(m[1])*{s:1e3,m:6e4,h:36e5,d:864e5}[m[2]||'s'];
}
const kb=n=>n==null?'?':`${Math.round(n/1024)} kB`;
const uptime=ms=>{if(ms==null)return '?';const m=Math.floor(ms/60000);return m<60?`${m}m`:m<1440?`${Math.floor(m/60)}h ${m%60}m`:`${Math.floor(m/1440)}d ${Math.floor(m%1440/60)}h`;};
const commitText=health=>'commit' in health?`commit ${health.commit??'(local, not on Vercel)'}`:'old deployment (no commit field): no keys, no device logs';
const COMMANDS=['health','devices','releases','release','doctor','show','logs','crash','watch','do','config','ota','ship'];
const say=(...lines)=>console.log(lines.join('\n'));
const note=text=>console.error(text);

// ---------- server ----------
function client(opts){
  const base=String(opts.url||process.env.POSTFAX_URL||'https://post-fax.vercel.app').replace(/\/+$/,'');
  const token=process.env.POSTFAX_TOKEN;
  async function request(method,pathname,body,{auth=true}={}){
    if(auth&&!token)fail(`POSTFAX_TOKEN is not set. Make a key in ${base}/admin (Sleutels) and put POSTFAX_TOKEN=... in PostFax/.env.`,2);
    let response;
    try{
      response=await fetch(base+pathname,{method,headers:{...(auth?{authorization:`Bearer ${token}`}:{}),...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(90000)});
    }catch(error){fail(`Cannot reach ${base}: ${error.cause?.code||error.cause?.message||error.message}`,3);}
    const text=await response.text();
    let data;try{data=JSON.parse(text);}catch{data={error:text.slice(0,200)||response.statusText};}
    if(response.ok)return data;
    // An old deployment ignores the key and asks for a browser login.
    if(response.status===401&&data.error==='Log eerst in.')fail(`${base} does not accept keys yet: it runs code from before scripts/pfx.js. Redeploy main on Vercel first (check: pfx health).`,2);
    if(response.status===401)fail(`Key refused by ${base}: ${data.error}. Make a new one in Beheer → Sleutels.`,2);
    fail(`${method} ${pathname}: ${response.status} ${data.error||response.statusText}`,response.status===403?2:1);
  }
  return {base,get:(p,o)=>request('GET',p,undefined,o),post:(p,b)=>request('POST',p,b||{})};
}

function pick(devices,query){
  if(!query)fail('Name a printer: its id (or part of it), its name or its owner. See: pfx devices',2);
  const q=String(query).toLowerCase().replace(/^@/,'');
  const exact=devices.filter(d=>d.id===q||d.id===`slip-${q}`);
  if(exact.length===1)return exact[0];
  const owned=devices.filter(d=>d.owner?.username===q);
  if(owned.length===1)return owned[0];
  const hits=devices.filter(d=>d.id.includes(q)||String(d.name||'').toLowerCase().includes(q));
  if(hits.length===1)return hits[0];
  const many=hits.length?hits:owned;
  fail(many.length?`"${query}" matches ${many.length} printers: ${many.map(d=>`${d.id} (${d.name})`).join(', ')}`:`No printer matches "${query}". See: pfx devices`,2);
}

// ---------- logs ----------
const levelOk=(opts,line)=>(!opts.level||(opts.level==='error'?line.level==='error':line.level!=='info'))&&(!opts.source||line.source===opts.source);
function printLog(opts,line){
  if(opts.json)return say(JSON.stringify(line));
  say(`${time(line.at)} ${line.source==='device'?'device':'server'} ${line.level==='info'?'     ':line.level.toUpperCase().padEnd(5)} ${line.message}`);
}
async function latestLogId(api,id){return (await api.get(`/api/admin/devices/${id}/logs?limit=1`))[0]?.id||0;}
// Prints every line after `after`; returns the new cursor and whether `until` matched.
async function streamLogs(api,opts,id,after,until=null){
  let matched=false;
  for(;;){
    const rows=await api.get(`/api/admin/devices/${id}/logs?after=${after}&limit=500`);
    for(const line of rows){after=line.id;if(levelOk(opts,line))printLog(opts,line);if(until&&until.test(line.message))matched=true;}
    if(rows.length<500)return {after,matched};
  }
}

// ---------- device views ----------
function deviceLine(d){
  const bits=[d.id.padEnd(17),`"${d.name}"`,d.owner?`@${d.owner.username}`:'unclaimed',d.online?`online ${ago(d.state_at)}`:`OFFLINE since ${ago(d.state_at)}`,`fw ${d.fw||'?'}`,(d.board||'?').replace(/^lolin_|_mini$/g,'')];
  if(d.rssi!=null)bits.push(`${d.rssi} dBm`);
  if(d.free_heap!=null)bits.push(`heap ${kb(d.free_heap)}`);
  if(d.paper&&d.paper!=='ok')bits.push(`paper ${d.paper}`);
  if(d.waiting)bits.push(`${d.waiting} waiting`);
  if(BAD_RESETS[d.reset_reason])bits.push(`last reset: ${BAD_RESETS[d.reset_reason]}`);
  if(d.ota&&!TERMINAL_OTA.includes(d.ota.state))bits.push(`updating to ${d.ota.version} (${d.ota.state})`);
  if(d.watch_until>Date.now())bits.push(`watched until ${time(d.watch_until)}`);
  return bits.join('  ');
}
function deviceDetail(d){
  const lines=[`${d.id}  "${d.name}"  ${d.owner?`@${d.owner.username}`:'unclaimed'}`,
    `status    ${d.online?'online':'OFFLINE'}, last heard ${ago(d.state_at)} (${time(d.state_at)}), connected since ${time(d.connected_at)}, uptime ${uptime(d.uptime_ms)}`,
    `reset     ${d.reset_label||'?'}${BAD_RESETS[d.reset_reason]?'  <- not a normal restart':''}`,
    `firmware  ${d.fw||'?'} on ${d.board||'?'}${d.caps?.length?`, caps ${d.caps.join(' ')}`:''}`,
    `wifi      "${d.ssid||'?'}" ${d.rssi??'?'} dBm, ip ${d.ip||'?'}, mac ${d.mac||'?'}`,
    `memory    free ${kb(d.free_heap)}, largest block ${kb(d.max_alloc)}${d.max_alloc!=null&&d.max_alloc<45000?'  <- tight for TLS':''}`,
    `printer   ${d.printer}, paper ${d.paper}, cts ${d.printer_cts||'?'}, auto-print ${d.auto_print?'on':'off'}`,
    `mail      ${d.waiting} waiting, ${d.printed_week} printed this week${d.active_job?`; active job ${d.active_job.kind} ${d.active_job.state}${d.active_job.error?` (${d.active_job.error})`:''}`:''}`,
    `watch     ${d.watch_until>Date.now()?`on until ${time(d.watch_until)} (2 s polls)`:'off'}`];
  if(d.settings)lines.push(`settings  ${JSON.stringify(d.settings)}`);
  if(d.commands?.length){lines.push('commands  (newest first)');for(const c of d.commands)lines.push(`  ${time(c.created_at)}  ${c.type.padEnd(11)} ${c.state}${c.error?` (${c.error})`:''}${c.ack_at?`, answered after ${Math.round((c.ack_at-(c.sent_at||c.created_at))/1000)}s`:''}  ${c.id.slice(0,8)}`);}
  if(d.ota_history?.length){lines.push('updates');for(const o of d.ota_history)lines.push(`  ${time(o.created_at)}  ${String(o.version||'?').padEnd(11)} ${o.state}${o.error?` (${o.error})`:''}`);}
  if(d.jobs?.length){lines.push('jobs');for(const j of d.jobs)lines.push(`  ${time(j.created_at)}  ${j.kind.padEnd(11)} ${j.state}${j.error?` (${j.error})`:''}, ${j.height} rows${j.attempts>1?`, attempt ${j.attempts}`:''}`);}
  return lines.join('\n');
}

// ---------- waiting ----------
async function waitCommand(api,opts,d,commandId,cursor,{timeout,after}={}){
  const end=Date.now()+timeout;let shown='queued';
  while(Date.now()<end){
    await sleep(1500);
    ({after:cursor}=await streamLogs(api,{...opts,json:false},d.id,cursor));
    const detail=await api.get(`/api/admin/devices/${d.id}`),command=detail.commands.find(c=>c.id===commandId);
    if(command&&command.state!==shown&&!TERMINAL_COMMAND.includes(command.state)){shown=command.state;note(`-> ${command.type} ${command.state}`);}
    if(command&&TERMINAL_COMMAND.includes(command.state)){
      const ok=command.state==='acked'||command.state==='completed';
      note(`-> ${command.type} ${command.state}${command.error?` (${command.error})`:''}${command.ack_at?` after ${Math.round((command.ack_at-(command.sent_at||command.created_at))/1000)}s`:''}`);
      if(!ok)fail(`The printer refused ${command.type}${command.error?`: ${command.error}`:''}.`,1);
      if(after)await after(detail,end,cursor);
      return detail;
    }
  }
  fail(`No answer to the command within ${Math.round(timeout/1000)}s. Is the printer polling? (pfx show, pfx watch)`,1);
}
async function waitReboot(api,opts,d,since,end,cursor){
  note('-> waiting for the printer to come back');
  while(Date.now()<end){
    await sleep(2000);
    ({after:cursor}=await streamLogs(api,{...opts,json:false},d.id,cursor));
    const detail=await api.get(`/api/admin/devices/${d.id}`);
    if(detail.connected_at>since&&detail.online){note(`-> back online after ${Math.round((detail.connected_at-since)/1000)}s, fw ${detail.fw}, reset: ${detail.reset_label||'?'}`);return detail;}
  }
  fail('The printer did not come back in time.',1);
}
async function waitJob(api,opts,d,since,cursor,timeout){
  const end=Date.now()+timeout;let shown=null;
  while(Date.now()<end){
    await sleep(2000);
    ({after:cursor}=await streamLogs(api,{...opts,json:false},d.id,cursor));
    const detail=await api.get(`/api/admin/devices/${d.id}`),job=detail.jobs.find(j=>j.created_at>=since-2000&&j.kind!=='personal');
    if(job&&job.state!==shown){shown=job.state;note(`-> ${job.kind} ${job.state}${job.error?` (${job.error})`:''}`);}
    if(job?.state==='printed')return detail;
    if(job&&['failed','cancelled','uncertain','stopped'].includes(job.state))fail(`The ${job.kind} slip did not print: ${job.state}${job.error?` (${job.error})`:''}.`,1);
  }
  fail(`Nothing printed within ${Math.round(timeout/1000)}s.`,1);
}

// ---------- commands ----------
const ACTIONS={identify:{},ping:{},get_state:{},test_print:{job:true},print_claim:{job:true},auto_print:{toggle:true},power_save:{toggle:true},reboot:{confirm:true},open_portal:{confirm:true},clear_jobs:{confirm:true}};

async function upload(api,opts,file){
  const bytes=await readFile(file).catch(()=>fail(`Cannot read ${file}.`,2));
  if(bytes[0]!==0xe9)fail(`${file} is not an ESP32 app image. Use .pio/build/<env>/firmware.bin, not bootloader.bin or firmware.elf.`,2);
  const release=await api.post('/api/admin/releases',{binary:bytes.toString('base64'),...(opts.notes?{notes:opts.notes}:{})});
  note(`${release.existing?'Already uploaded':'Uploaded'}: ${release.version} for ${release.board}, ${kb(release.size)}, sha ${release.sha256.slice(0,12)} (release ${release.id})`);
  return release;
}

async function ota(api,opts,data,d,target){
  if(!target)fail('Usage: pfx ota <printer> <file.bin|version|release-id|latest> --yes',2);
  let release;
  if(/\.bin$/i.test(target)){
    if(!opts.yes)fail(`Installing ${target} restarts ${d.id} ("${d.name}"). Add --yes.`,2);
    release=await upload(api,opts,target);
  }else{
    const mine=data.releases.filter(r=>!d.board||r.board===d.board);
    release=target==='latest'?mine[0]:mine.find(r=>r.id===target)||mine.find(r=>r.version===target);
    if(!release)fail(`No release "${target}" for ${d.board||'this board'}. Upload one: pfx release <file.bin>`,2);
    if(!opts.yes)fail(`Installing ${release.version} restarts ${d.id} ("${d.name}"). Add --yes.`,2);
  }
  if(d.board&&release.board!==d.board)fail(`${release.version} is for ${release.board}; ${d.id} is ${d.board}.`,2);
  if(d.fw===release.version&&!opts.force)fail(`${d.id} already runs ${release.version}. Add --force to install it again.`,2);
  let cursor=await latestLogId(api,d.id);
  const started=await api.post('/api/admin/ota',{device_id:d.id,release_id:release.id,force:!!opts.force});
  note(`Update to ${release.version} queued for ${d.id}. The printer picks it up at its next poll.`);
  if(opts['no-follow'])return {release,deployment_id:started.deployment_id};
  const end=Date.now()+duration(opts.timeout||'8m');let shown='queued',succeeded=false;
  while(Date.now()<end){
    await sleep(2000);
    ({after:cursor}=await streamLogs(api,{...opts,json:false},d.id,cursor));
    const detail=await api.get(`/api/admin/devices/${d.id}`),deployment=detail.ota_history.find(o=>o.id===started.deployment_id);
    if(deployment&&deployment.state!==shown){shown=deployment.state;note(`-> update ${deployment.state}${deployment.error?` (${deployment.error})`:''}`);}
    if(deployment&&['rolled_back','failed','uncertain'].includes(deployment.state))fail(`Update to ${release.version} ended as ${deployment.state}${deployment.error?` (${deployment.error})`:''}; the printer runs ${detail.fw}.`,1);
    if(deployment?.state==='success')succeeded=true;
    if(succeeded&&detail.fw===release.version&&detail.online){note(`Done: ${d.id} runs ${detail.fw} (reset: ${detail.reset_label||'?'}).`);return {release,deployment_id:started.deployment_id,fw:detail.fw};}
  }
  fail(`No result within ${opts.timeout||'8m'} (last state: ${shown}). Check: pfx show ${d.id}`,1);
}

function run(command,args,{cwd,verbose}){
  return new Promise((resolve,reject)=>{
    const child=spawn(command,args,{cwd,env:process.env,stdio:['ignore','pipe','pipe']});
    let tail='';
    const collect=chunk=>{const text=chunk.toString();if(verbose)process.stderr.write(text);tail=(tail+text).slice(-6000);};
    child.stdout.on('data',collect);child.stderr.on('data',collect);
    child.on('error',reject);
    child.on('close',code=>code===0?resolve(tail):reject(new Exit(`Build failed (exit ${code}):\n${tail.split('\n').slice(-30).join('\n')}`,1)));
  });
}
function platformio(){
  if(process.env.PFX_PIO_PYTHON)return [process.env.PFX_PIO_PYTHON,['-m','platformio']];
  const candidates=[path.join(root,'firmware','.build-env','Scripts','python.exe'),path.join(root,'firmware','.build-env','bin','python'),path.join(os.homedir(),'.platformio','penv','Scripts','python.exe'),path.join(os.homedir(),'.platformio','penv','bin','python')];
  const found=candidates.find(file=>existsSync(file));
  return found?[found,['-m','platformio']]:['pio',[]];
}

// ---------- crashes ----------
function toolchainTool(board,tool){
  const [pkg,prefix]=board==='lolin_s3_mini'?['toolchain-xtensa-esp32s3','xtensa-esp32s3-elf']:['toolchain-riscv32-esp','riscv32-esp-elf'];
  const cores=[process.env.PLATFORMIO_CORE_DIR,path.join(root,'firmware','.platformio'),path.join(os.homedir(),'.platformio')].filter(Boolean);
  return cores.map(core=>path.join(core,'packages',pkg,'bin',`${prefix}-${tool}${process.platform==='win32'?'.exe':''}`)).find(file=>existsSync(file))||null;
}
const elfName=(version,board)=>path.join(root,'firmware','artifacts',`postfax-${version}-${board}.elf`);
async function findElf(version,board){
  if(existsSync(elfName(version,board)))return elfName(version,board);
  const built=ENVS[board]&&path.join(root,'firmware','.pio','build',ENVS[board],'firmware.elf');
  if(built&&existsSync(built)&&(await readFile(built)).includes(`POSTFAX-FW|${version}|${board}|`))return built;
  return null;
}
// ship keeps each build's ELF: addresses from a crash only decode against the exact build.
async function keepElf(env){
  const build=path.join(root,'firmware','.pio','build',env);
  const marker=/POSTFAX-FW\|([^|]+)\|([^|]+)\|/.exec((await readFile(path.join(build,'firmware.bin'))).toString('latin1'));
  if(!marker)return null;
  await mkdir(path.join(root,'firmware','artifacts'),{recursive:true});
  await copyFile(path.join(build,'firmware.elf'),elfName(marker[1],marker[2]));
  return elfName(marker[1],marker[2]);
}
async function crash(api,opts,d){
  const rows=await api.get(`/api/admin/devices/${d.id}/logs?limit=500`);
  const at=rows.findIndex(line=>line.source==='device'&&CRASH.test(line.message));
  if(at<0)return say(opts.json?JSON.stringify({crash:null}):`No crash report from ${d.id} in its last 500 log lines.${BAD_RESETS[d.reset_reason]?` Its last restart was a ${BAD_RESETS[d.reset_reason]}; firmware before 0.5.0 does not report crashes.`:''}`);
  const [,version,list]=CRASH.exec(rows[at].message),addresses=list.trim().split(/\s+/).map(a=>`0x${a}`);
  const reasonLine=rows.slice(at+1,at+4).find(line=>CRASH_REASON.test(line.message));
  const result={at:rows[at].at,version,board:d.board,reason:reasonLine?CRASH_REASON.exec(reasonLine.message)[1]:null,addresses,elf:null,frames:null};
  const elf=opts.elf||await findElf(version,d.board),addr2line=toolchainTool(d.board,'addr2line');
  let problem=null;
  if(!elf)problem=`No ELF for ${version} on ${d.board}: decode needs the exact build. pfx ship keeps it in firmware/artifacts/; otherwise check out that version, build it and pass --elf .pio/build/${ENVS[d.board]||'<env>'}/firmware.elf.`;
  else if(!existsSync(elf))problem=`${elf} does not exist.`;
  else if(!addr2line)problem=`addr2line for ${d.board} not found. Set PLATFORMIO_CORE_DIR to the PlatformIO folder that has the toolchain.`;
  else{
    result.elf=elf;
    const {stdout}=await promisify(execFile)(addr2line,['-pfiaC','-e',elf,...addresses],{maxBuffer:1<<20});
    result.frames=[];
    for(const line of stdout.replace(/[A-Za-z]:[\\/][^\s:]*?[\\/]firmware[\\/]/g,'firmware/').split(/\r?\n/).filter(Boolean)){
      if(/^0x[0-9a-f]+:/i.test(line))result.frames.push(line);
      else if(result.frames.length)result.frames[result.frames.length-1]+=`\n${line}`;
    }
  }
  if(opts.json)say(JSON.stringify({crash:result,problem},null,2));
  else{
    say(`${d.id} crashed in Slip ${version} on ${d.board} (reported ${time(result.at)}, ${ago(result.at)})`,`reason    ${result.reason||'?'}`);
    if(result.frames){say('where'+(d.board==='lolin_s3_mini'?'     (backtrace, innermost first)':'     (1: crash point, 2: caller; then code addresses found on the stack, some may be stale)'));for(const frame of result.frames)say(frame.replace(/^/gm,'  '));}
    else say(`addresses ${addresses.join(' ')}`);
  }
  if(problem)fail(problem,1);
}

async function doctor(api,opts,data,devices){
  const findings=[];
  const add=(level,device,text)=>findings.push({level,device:device?.id||null,text});
  const health=await api.get('/health',{auth:false}).catch(error=>{add('bad',null,`/health: ${error.message}`);return null;});
  if(health&&!health.ok)add('bad',null,`/health is not ok: ${JSON.stringify(health)}`);
  for(const d of devices){
    if(!d.online)add('bad',d,`offline, last heard ${ago(d.state_at)}`);
    if(BAD_RESETS[d.reset_reason])add('bad',d,`last restart was a ${BAD_RESETS[d.reset_reason]}${d.reset_reason===9?': power supply sagged (try a 2 A supply or pfx do power_save on)':''}`);
    if(d.rssi!=null&&d.rssi<-75)add('warn',d,`weak wifi: ${d.rssi} dBm`);
    if(d.max_alloc!=null&&d.max_alloc<45000)add('warn',d,`largest free block ${kb(d.max_alloc)}: tight for TLS`);
    if(d.paper==='out'||d.paper==='near_end')add(d.paper==='out'?'bad':'warn',d,`paper ${d.paper}`);
    if(d.active_job&&d.active_job.dispatched_at&&Date.now()-Number(d.active_job.dispatched_at)>5*60000)add('bad',d,`job ${d.active_job.kind} stuck in ${d.active_job.state} for ${ago(d.active_job.dispatched_at)}`);
    if(d.ota&&!TERMINAL_OTA.includes(d.ota.state)&&Date.now()-Number(d.ota.created_at)>5*60000)add('bad',d,`update to ${d.ota.version} still ${d.ota.state} after ${ago(d.ota.created_at)}`);
    if(d.ota&&['failed','rolled_back','uncertain'].includes(d.ota.state)&&Date.now()-Number(d.ota.created_at)<86400000)add('warn',d,`last update to ${d.ota.version}: ${d.ota.state}${d.ota.error?` (${d.ota.error})`:''}`);
    const logs=await api.get(`/api/admin/devices/${d.id}/logs?limit=300&since=${Date.now()-86400000}`);
    const errors=logs.filter(l=>l.level==='error'),warnings=logs.filter(l=>l.level==='warn');
    const crashed=logs.find(line=>CRASH.test(line.message));
    if(crashed)add('bad',d,`crashed (reported ${ago(crashed.at)}); see where: pfx crash ${d.id}`);
    if(errors.length||warnings.length)add(errors.length?'bad':'warn',d,`last 24h: ${errors.length} errors, ${warnings.length} warnings. Newest: ${logs.filter(l=>l.level!=='info').slice(0,3).map(l=>`[${time(l.at)}] ${l.message}`).join(' | ')}`);
  }
  if(opts.json)say(JSON.stringify({server:health,findings},null,2));
  else{
    say(`server ${api.base}: ${health?`${health.ok?'ok':'NOT OK'}, ${commitText(health)}, migration ${health.migration}`:'unreachable'}`);
    for(const d of devices)say(deviceLine(d));
    say(findings.length?findings.map(f=>`${f.level==='bad'?'BAD ':'warn'}  ${f.device||'server'}: ${f.text}`).join('\n'):'No findings.');
  }
  if(findings.some(f=>f.level==='bad'))process.exitCode=1;
}

async function main(){
  const {args,opts}=parse(process.argv.slice(2));
  const [command,target,...rest]=args;
  if(!command||command==='help'||opts.help)return say(HELP);
  if(!COMMANDS.includes(command))fail(`Unknown command "${command}". See: pfx help`,2);
  const api=client(opts);
  const out=(value,text)=>say(opts.json?JSON.stringify(value,null,2):text());
  if(command==='health'){
    const health=await api.get('/health',{auth:false});
    return out(health,()=>`${api.base}: ${health.ok?'ok':'NOT OK'}, ${commitText(health)}, migration ${health.migration}, storage ${health.storage?'ok':'NOT OK'}`);
  }
  const data=await api.get('/api/admin'),devices=data.devices;
  if(command==='devices')return out(devices,()=>devices.length?devices.map(deviceLine).join('\n'):'No printers yet.');
  if(command==='releases')return out(data.releases,()=>data.releases.length?data.releases.map(r=>`${r.version.padEnd(14)} ${r.board.padEnd(14)} ${kb(r.size).padStart(7)}  ${time(r.created_at)}  ${r.id}${r.notes?`  ${r.notes}`:''}`).join('\n'):'No firmware uploaded yet.');
  if(command==='release'){if(!target)fail('Usage: pfx release <file.bin> [--notes "..."]',2);const release=await upload(api,opts,target);return opts.json&&say(JSON.stringify(release,null,2));}
  if(command==='doctor')return doctor(api,opts,data,target?[pick(devices,target)]:devices);
  const d=pick(devices,target);
  if(command==='show'){const detail=await api.get(`/api/admin/devices/${d.id}`);return out(detail,()=>deviceDetail(detail));}
  if(command==='crash')return crash(api,opts,d);
  if(command==='logs'){
    const n=opts.n===undefined?40:Math.min(500,Math.max(0,Number(opts.n)||0));
    const rows=n?(await api.get(`/api/admin/devices/${d.id}/logs?limit=${n}${opts.since?`&since=${Date.now()-duration(opts.since)}`:''}`)).reverse():[];
    for(const line of rows)if(levelOk(opts,line))printLog(opts,line);
    if(!opts.follow)return;
    const until=opts.until?new RegExp(opts.until,'i'):null,end=opts.for?Date.now()+duration(opts.for):Infinity;
    let cursor=opts.since?await latestLogId(api,d.id):rows.at(-1)?.id??await latestLogId(api,d.id);
    if(!opts.json)note(`-- following ${d.id}${d.watch_until>Date.now()?'':' (tip: pfx watch for 2 s polls)'}${opts.for?` for ${opts.for}`:''}${until?` until /${opts.until}/`:''}`);
    while(Date.now()<end){
      await sleep(Math.min(2000,Math.max(0,end-Date.now())));
      const step=await streamLogs(api,opts,d.id,cursor,until);cursor=step.after;
      if(step.matched)return;
    }
    if(until)fail(`/${opts.until}/ did not appear within ${opts.for}.`,1);
    return;
  }
  if(command==='watch'){
    const minutes=rest[0]===undefined?10:rest[0]==='off'?0:Number(rest[0]);
    if(!Number.isInteger(minutes)||minutes<0||minutes>30)fail('Usage: pfx watch <printer> [1-30|off]',2);
    const result=await api.post(`/api/admin/devices/${d.id}/action`,{action:'watch',minutes});
    return out(result,()=>minutes?`Watching ${d.id} until ${time(result.watch_until)}: it polls every 2 s from its next poll on${d.online?'':' (it is offline now)'}.`:`Stopped watching ${d.id}; it polls normally again.`);
  }
  if(command==='do'){
    const [action,value]=rest,spec=ACTIONS[action];
    if(!spec)fail(`Usage: pfx do <printer> <${Object.keys(ACTIONS).join('|')}> [--wait]`,2);
    if(spec.confirm&&!opts.yes)fail(`${action} interrupts ${d.id} ("${d.name}"${d.owner?`, owned by @${d.owner.username}`:''}). Add --yes.`,2);
    const body={action};
    if(spec.toggle){if(!['on','off'].includes(value))fail(`Usage: pfx do <printer> ${action} on|off`,2);body.enabled=value==='on';}
    const since=Date.now(),cursor=opts.wait?await latestLogId(api,d.id):0;
    const result=await api.post(`/api/admin/devices/${d.id}/action`,body);
    if(!opts.wait)return out(result,()=>`${action} sent to ${d.id}${result.command_id?` (command ${result.command_id.slice(0,8)})`:''}${result.count!=null?`, ${result.count} jobs cleared`:''}. Add --wait to see the answer.`);
    const timeout=duration(opts.timeout||(action==='reboot'?'3m':'90s'));
    if(spec.job){const detail=await waitJob(api,opts,d,since,cursor,timeout);return out(detail.jobs[0],()=>`${action} printed on ${d.id}.`);}
    if(!result.command_id)return out(result,()=>`${action} done.`);
    const detail=await waitCommand(api,opts,d,result.command_id,cursor,{timeout,after:action==='reboot'?(_,end,c)=>waitReboot(api,opts,d,since,end,c):action==='get_state'?async()=>{await sleep(4000);}:null});
    if(action==='get_state'||action==='reboot'){const fresh=await api.get(`/api/admin/devices/${d.id}`);return out(fresh,()=>deviceDetail(fresh).split('\n').slice(0,9).join('\n'));}
    return out(detail.commands.find(c=>c.id===result.command_id),()=>`${action}: ok.`);
  }
  if(command==='config'){
    if(!rest.length)fail('Usage: pfx config <printer> key=value ...',2);
    const body={};
    for(const pair of rest){const i=pair.indexOf('=');if(i<1)fail(`Not key=value: ${pair}`,2);const raw=pair.slice(i+1);let value;try{value=JSON.parse(raw);}catch{value=raw;}body[pair.slice(0,i)]=value;}
    if(body.server_url!==undefined){if(!opts.yes)fail(`Moving ${d.id} to ${body.server_url} takes it off this server. Add --yes.`,2);body.confirm=true;}
    const cursor=opts.wait?await latestLogId(api,d.id):0,result=await api.post(`/api/admin/devices/${d.id}/config`,body);
    if(opts.wait&&result.command_id)await waitCommand(api,opts,d,result.command_id,cursor,{timeout:duration(opts.timeout||'90s')});
    return out(result,()=>`Settings sent to ${d.id}${opts.wait?' and acknowledged':''}.`);
  }
  if(command==='ota'){const result=await ota(api,opts,data,d,rest[0]);return opts.json&&say(JSON.stringify(result,null,2));}
  if(command==='ship'){
    const env=opts.env||ENVS[d.board];
    if(!['c3','s3'].includes(env))fail(`Unknown board for ${d.id}; pass --env c3 or --env s3.`,2);
    if(!opts.yes)fail(`ship builds firmware and installs it on ${d.id} ("${d.name}"), which restarts it. Add --yes.`,2);
    const firmware=path.join(root,'firmware'),[python,prefix]=platformio();
    note(`Building ${env} with ${python} ...`);
    await run(python,[...prefix,'run','-e',env],{cwd:firmware,verbose:opts.verbose}).catch(error=>{if(error instanceof Exit)throw error;fail(`Cannot run PlatformIO (${error.message}). Set PFX_PIO_PYTHON to a python with platformio installed.`,2);});
    const elf=await keepElf(env).catch(()=>null);
    if(elf)note(`Kept ${path.relative(root,elf)} for pfx crash.`);
    const result=await ota(api,opts,data,d,path.join(firmware,'.pio','build',env,'firmware.bin'));
    return opts.json&&say(JSON.stringify(result,null,2));
  }
  fail(`Unknown command "${command}". See: pfx help`,2);
}

main().catch(error=>{
  if(error instanceof Exit){note(error.message);process.exitCode=error.code;}
  else if(error instanceof SyntaxError&&/regular expression/i.test(error.message)){note(`Bad --until pattern: ${error.message}`);process.exitCode=2;}
  else{note(error.stack||String(error));process.exitCode=1;}
});
