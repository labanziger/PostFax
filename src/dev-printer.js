// Local development only: a simulated Slip printer that keeps polling the real HTTPS
// device API, like the firmware does. Shown on the "Proefprinters" page.
import jsQR from 'jsqr';
import {randomBytes} from 'node:crypto';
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
    Object.assign(printer,{config,dir,name,createdBy,recent:new Set(saved.recent||[]),speed:'fast',commands:[],offline:[],running:false,busy:false,glowUntil:0});
    printer.printed=[];
    return printer;
  }
  state(){return {...super.state(),name:this.name,printer:this.busy?'busy':'idle',rssi:-48,fw:'dev-printer-1'};}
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
        if(this.pending.length||response.commands.length)wait=200;
        else wait=Math.min(response.next_poll_ms,this.config.devPollMs||3000);
      }catch(error){this.token=null;this.lastError=error.message;}
      await new Promise(resolve=>{this.wake=resolve;setTimeout(resolve,wait).unref?.();});
    }
  }
  poke(){this.wake?.();}
  async command(command){
    this.commands.push({id:command.id,type:command.type,job_id:command.job_id,feed_lines:command.feed_lines,at:Date.now()});
    this.commands=this.commands.slice(-30);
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
        await writeFile(path.join(this.dir,'identity.json'),JSON.stringify({secret:this.secret,recent:[...this.recent].slice(-8)}),{mode:0o600});
        if(fault!=='lose')this.event({type:'job',job_id:job,status:'printed'});
      }
    }catch(error){this.event({type:'job',job_id:job,status:'failed',error:['download_failed','download_incomplete'].includes(error.message)?error.message:'download_failed'});}
    finally{this.busy=false;}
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
    else if(action==='reboot'){this.reboot();this.token=null;this.pending=[];}
    this.poke();
  }
  snapshot(){
    const glowing=this.glow&&Date.now()<this.glowUntil;
    return {id:this.id,name:this.name,online:this.running&&!!this.token,paper:this.paper,printer:this.busy?'busy':'idle',led:glowing?{effect:this.glow.effect,color:this.glow.color}:{effect:this.led,color:this.ledColor},speed:this.speed,fail_next:this.faults[0]||null,commands:this.commands.slice(-15),printed:this.printed.map(({png,...item})=>({...item,url:`/api/dev/sim/${this.id}/paper/${item.job_id}`})),simulated:true};
  }
  close(){this.running=false;this.poke();}
}
