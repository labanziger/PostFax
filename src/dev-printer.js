// Local development only: a simulated Slip printer that keeps polling the real HTTPS
// device API, like the firmware does. Shown on the "Proefprinters" page.
import jsQR from 'jsqr';
import {randomBytes,createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {HttpsSlipSimulator} from './https-simulator.js';
import {unpackRaster,previewFromRaw} from './raster.js';
import {printerProfile as p,estimatedLength} from './profile.js';
import {requireThat} from './security.js';

const ID=/^slip-[a-f0-9]{12}$/,HEX=/^[a-f0-9]{32}$/;

export class DevPrinter extends HttpsSlipSimulator {
  static async create(config,{id=`slip-${randomBytes(6).toString('hex')}`,name='Proefprinter',createdBy=null}={}){
    requireThat(ID.test(id),400,'Ongeldig simulator-ID.');
    const dir=path.join(config.dataDir,'simulators',id);await mkdir(dir,{recursive:true});
    let saved={};
    try{saved=JSON.parse(await readFile(path.join(dir,'identity.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
    if(!HEX.test(saved.secret||'')){saved={secret:randomBytes(16).toString('hex'),recent:[]};await writeFile(path.join(dir,'identity.json'),JSON.stringify(saved),{mode:0o600});}
    const printer=new DevPrinter(config.publicUrl,{id,secret:saved.secret});
    Object.assign(printer,{config,dir,name,createdBy,recent:new Set(saved.recent||[]),speed:'fast',commands:[],offline:[],running:false,busy:false,glowUntil:0,fw:saved.fw||'dev-printer-1',rollbackNext:false,otaReboot:null,rebootNext:false,resetReason:1});
    printer.say('i',`Opgestart: firmware ${printer.fw} (proefprinter).`);
    printer.printed=[];
    return printer;
  }
  state(){return {...super.state(),name:this.name,printer:this.busy?'busy':'idle',rssi:-48,fw:this.fw,reset_reason:this.resetReason};}
  // A device log line, sent with the next poll like the firmware's ring buffer.
  say(l,m){this.logs.push({l,m,t:Date.now()});this.logs=this.logs.slice(-40);}
  save(){return writeFile(path.join(this.dir,'identity.json'),JSON.stringify({secret:this.secret,recent:[...this.recent].slice(-8),fw:this.fw}),{mode:0o600});}
  // Poll like the firmware: right away while there is work, otherwise every few seconds.
  connect(){
    if(this.running)return;
    this.running=true;
    for(const press of this.offline.splice(0))this.event({type:'button',press:press.press,queued:true,age_ms:Date.now()-press.at});
    this.loop();
  }
  async loop(){
    while(this.running){
      let wait=3000;
      try{
        if(!this.token)await this.session();
        const response=await this.exchange();
        // After an update the printer restarts once the server has its "rebooting" report.
        if(this.otaReboot&&!this.pending.some(event=>event.type==='ota'))await this.otaRestart();
        // A reboot command restarts once its ack is out, like the firmware's deferUntilSent.
        if(this.rebootNext&&!this.pending.some(event=>event.type==='ack')){
          this.rebootNext=false;this.resetReason=3;this.reboot();this.token=null;this.pending=[];this.logs=[];
          this.say('i',`Opgestart: firmware ${this.fw} (proefprinter), na herstart op verzoek.`);
          this.reportStored();
        }
        if(this.pending.length||response.commands.length||this.otaReboot||this.rebootNext)wait=200;
        else wait=Math.min(response.next_poll_ms,this.config.devPollMs||3000);
      }catch(error){this.token=null;this.lastError=error.message;}
      await new Promise(resolve=>{this.wake=resolve;setTimeout(resolve,wait).unref?.();});
    }
  }
  poke(){this.wake?.();}
  async command(command){
    this.commands.push({id:command.id,type:command.type,job_id:command.job_id,feed_lines:command.feed_lines,text:command.text,at:Date.now()});
    this.commands=this.commands.slice(-30);
    if(command.type==='ota')return this.ota(command);
    if(command.type==='reboot'){this.event({type:'ack',cmd_id:command.id,ok:true});this.say('i','Herstart op verzoek van de cloud.');this.rebootNext=true;return;}
    if(command.type!=='print'){
      const before=this.glow;
      await super.command(command);
      if(this.glow!==before && this.glow)this.glowUntil=Date.now()+(this.glow.duration_ms||1200);
      return;
    }
    const job=command.job_id;
    if(this.recent.has(job)){this.event({type:'ack',cmd_id:command.id,ok:true,note:'duplicate'});this.event({type:'job',job_id:job,status:'printed',duplicate:true});return;}
    this.event({type:'ack',cmd_id:command.id,ok:true});
    if(this.paper==='out'){this.event({type:'job',job_id:job,status:'failed',error:'paper_out'});return;}
    const fault=this.faults.shift(),height=command.bitmap.height;
    this.busy=true;this.event({type:'job',job_id:job,status:'printing'});
    try{
      const response=await fetch(command.bitmap.url,{redirect:'manual',signal:AbortSignal.timeout(30000)});
      if(response.status!==200)throw new Error('download_failed');
      const raw=Buffer.from(await response.arrayBuffer());
      if(raw.length!==height*p.bytes_per_row)throw new Error('download_incomplete');
      await delay(this.speed==='normal'?height*50:300);
      const rows=fault==='partial'?Math.max(1,Math.floor(height/2)):height;
      const png=await previewFromRaw(raw.subarray(0,rows*p.bytes_per_row),rows);
      this.printed.unshift({job_id:job,height:rows,estimated_mm:estimatedLength(rows),at:Date.now(),png,claim_url:this.claimUrl(raw,height),partial:fault==='partial'});
      this.printed=this.printed.slice(0,12);
      if(fault==='partial')this.event({type:'job',job_id:job,status:'failed',error:'download_incomplete'});
      else if(fault==='fail')this.event({type:'job',job_id:job,status:'failed',error:'printer_busy'});
      else{
        this.recent.add(job);
        await this.save();
        if(fault!=='lose')this.event({type:'job',job_id:job,status:'printed'});
      }
    }catch(error){this.event({type:'job',job_id:job,status:'failed',error:['download_failed','download_incomplete'].includes(error.message)?error.message:'download_failed'});}
    finally{this.busy=false;}
  }
  // A firmware update as firmware 0.2–0.4 does it: download, check size and sha256, report
  // "rebooting" and restart. The new build confirms itself once it reaches the cloud but
  // reports "success" only at the start after that; the server infers it sooner
  // (confirmOta). control('ota_rollback') makes the next one fail its trial instead,
  // which is reported right after the restart.
  async ota(command){
    const refuse=error=>{this.event({type:'ack',cmd_id:command.id,ok:false,error});this.say('w',`Update geweigerd: ${error}.`);};
    if(command.board!==this.board)return refuse('board_mismatch');
    if(command.version===this.fw&&!command.force)return refuse('already_running');
    if(this.busy)return refuse('busy');
    this.event({type:'ack',cmd_id:command.id,ok:true});
    const report=(status,error)=>this.event({type:'ota',status,version:command.version,board:this.board,...(error?{error}:{})});
    report('downloading');this.say('i',`Update naar ${command.version}: downloaden (${command.size} bytes).`);
    try{
      const response=await fetch(command.url,{signal:AbortSignal.timeout(60000)});
      if(response.status!==200)throw new Error('download_failed');
      const bytes=Buffer.from(await response.arrayBuffer());
      if(bytes.length!==command.size)throw new Error('size_mismatch');
      report('verifying');
      if(createHash('sha256').update(bytes).digest('hex')!==command.sha256)throw new Error('sha256_mismatch');
    }catch(error){report('failed',error.message);this.say('e',`Update naar ${command.version} mislukt: ${error.message}.`);return;}
    report('rebooting');this.say('i',`Update naar ${command.version} geschreven, herstarten.`);
    this.otaReboot={version:command.version,rollback:this.rollbackNext};this.rollbackNext=false;
  }
  async otaRestart(){
    const {version,rollback}=this.otaReboot;this.otaReboot=null;
    if(!rollback)this.fw=version;
    await this.save();
    this.resetReason=3;this.reboot();this.token=null;this.pending=[];this.logs=[];
    this.say('i',`Opgestart: firmware ${this.fw} (proefprinter).`);
    this.reportStored();
    if(rollback){this.say('e',`Firmware ${version} kwam niet door de proefstart; terug naar ${this.fw}.`);this.event({type:'ota',status:'rolled_back',version,board:this.board});}
    else this.stored={status:'success',version};
  }
  // The report the firmware keeps in flash and sends when it next starts.
  reportStored(){
    if(!this.stored)return;
    this.event({type:'ota',status:this.stored.status,version:this.stored.version,board:this.board});this.stored=null;
  }
  // A printed claim slip links to /claim; the page offers it as a button.
  claimUrl(raw,height){
    const gray=unpackRaster(raw,p.bitmap_width_px,height),rgba=new Uint8ClampedArray(gray.length*4);
    for(let i=0;i<gray.length;i++){rgba[i*4]=rgba[i*4+1]=rgba[i*4+2]=gray[i];rgba[i*4+3]=255;}
    const qr=jsQR(rgba,p.bitmap_width_px,height,{inversionAttempts:'dontInvert'});
    try{const url=new URL(qr?.data);return url.origin===new URL(this.config.publicUrl).origin&&url.pathname==='/claim'?url.href:null;}catch{return null;}
  }
  async control(action){
    if(['short','double','long'].includes(action)){
      if(!this.running){this.offline.push({press:action,at:Date.now()});this.offline=this.offline.slice(-10);return;}
      this.event({type:'button',press:action,queued:false,age_ms:0});
    }
    else if(action==='offline')this.running=false;
    else if(action==='online')this.connect();
    else if(action.startsWith('paper_'))this.paper=action.slice(6);
    else if(action==='lose_terminal')this.faults.push('lose');
    else if(action==='partial_download')this.faults.push('partial');
    else if(action==='printer_busy')this.faults.push('fail');
    else if(action==='normal_speed')this.speed='normal';
    else if(action==='fast_speed')this.speed='fast';
    else if(action==='ota_rollback')this.rollbackNext=true;
    else if(action==='crash'){
      // Like firmware 0.5: unsent lines survive the restart, and the crash is reported at the next start.
      const kept=this.logs.map(line=>({...line,m:`(voor herstart) ${line.m}`}));
      this.reboot();this.token=null;this.pending=[];this.resetReason=4;this.logs=kept;
      this.say('e',`Crash vorige start (Slip ${this.fw}): Load access fault, taak loopTask, oorzaak 5, waarde 0x0.`);
      this.say('e',`Crash-adressen (${this.fw}): 42001234 42005678`);
      this.say('i',`Opgestart: firmware ${this.fw} (proefprinter), herstart door crash.`);
    }
    else if(action==='reboot'){this.reboot();this.token=null;this.pending=[];}
    this.poke();
  }
  snapshot(){
    const glowing=this.glow&&Date.now()<this.glowUntil;
    return {id:this.id,name:this.name,online:this.running&&!!this.token,paper:this.paper,printer:this.busy?'busy':'idle',led:glowing?{effect:this.glow.effect,color:this.glow.color}:{effect:this.led,color:this.ledColor},speed:this.speed,fail_next:this.faults[0]||null,commands:this.commands.slice(-15),printed:this.printed.map(({png,...item})=>({...item,url:`/api/dev/sim/${this.id}/paper/${item.job_id}`})),simulated:true};
  }
  close(){this.running=false;this.poke();}
}
