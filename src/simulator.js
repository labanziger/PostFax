import mqtt from 'mqtt';
import jsQR from 'jsqr';
import { mkdir,readFile,writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { secret,deviceIdPattern,requireThat } from './security.js';
import { unpackRaster,previewFromRaw } from './raster.js';
import { printerProfile as p,estimatedLength } from './profile.js';

export class SlipSimulator {
  static async create(config,options={}){
    const id=options.id||`slip-${secret(6)}`;
    requireThat(deviceIdPattern.test(id),400,'Ongeldig simulator-ID.');
    const directory=path.join(config.dataDir,'simulators',id);await mkdir(directory,{recursive:true});
    let saved;
    try{saved=JSON.parse(await readFile(path.join(directory,'identity.json'),'utf8'));}
    catch(e){if(e.code!=='ENOENT')throw e;saved={password:secret(16),recent:[]};await writeFile(path.join(directory,'identity.json'),JSON.stringify(saved),{mode:0o600});}
    return new SlipSimulator(config,{...options,id,directory,...saved});
  }
  constructor(config,options){
    this.config=config;Object.assign(this,options);this.name=options.name||'Slip proefprinter';
    this.board='lolin_c3_mini';this.fw='0.1.0';this.paper='ok';this.printer='idle';
    this.led={effect:'off',color:'#FFFFFF',brightness:200,period_ms:2000};
    this.seq=0;this.bootAt=Date.now();this.printed=[];this.commands=[];this.offlineButtons=[];
    this.speed=options.speed||'fast';this.failNext=null;this.activeJob=null;this.connected=false;
  }
  uptime(){return Date.now()-this.bootAt;}
  async publish(topic,payload,retain=false){if(this.client?.connected)await this.client.publishAsync(`slip/v1/${this.id}/${topic}`,JSON.stringify(payload),{qos:1,retain});}
  async event(fields){const payload={...fields,v:1,seq:++this.seq,uptime_ms:this.uptime()};await this.publish('event',payload);return payload;}
  state(){return {v:1,device_id:this.id,name:this.name,fw:this.fw,board:this.board,chip:'ESP32-C3',paper:this.paper,printer:this.printer,led:this.led,uptime_ms:this.uptime(),settings:{led_max:200,printer_baud:9600},rssi:-48};}
  async sendState(){await this.publish('state',this.state(),true);}
  async connect(){
    if(this.client?.connected)return;
    this.client=mqtt.connect(this.config.mqttUrl,{clientId:this.id,username:this.id,password:this.password,protocolVersion:4,clean:true,keepalive:30,reconnectPeriod:0,connectTimeout:10000,rejectUnauthorized:true,will:{topic:`slip/v1/${this.id}/status`,payload:JSON.stringify({v:1,online:false}),qos:1,retain:true}});
    this.client.on('error',()=>{});
    this.client.on('close',()=>{this.connected=false;});
    this.client.on('message',(topic,payload)=>{if(topic===`slip/v1/${this.id}/cmd`)this.handle(JSON.parse(payload.toString())).catch(()=>{});});
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Simulator kan niet verbinden.')),12000);
      this.client.once('connect',()=>{clearTimeout(timer);resolve();});this.client.once('error',e=>{clearTimeout(timer);reject(e);});
    });
    this.connected=true;
    await this.client.subscribeAsync(`slip/v1/${this.id}/cmd`,{qos:1});
    await this.publish('status',{v:1,online:true,fw:this.fw,board:this.board},true);
    await this.sendState();
    for(const press of this.offlineButtons)await this.event({type:'button',press:press.press,queued:true,age_ms:Date.now()-press.at});
    this.offlineButtons=[];
    clearInterval(this.heartbeat);this.heartbeat=setInterval(()=>this.sendState().catch(()=>{}),60000);this.heartbeat.unref();
  }
  async handle(command){
    this.commands.push({id:command.id,type:command.type,job_id:command.job_id,feed_lines:command.feed_lines,at:Date.now()});
    if(this.commands.length>100)this.commands.shift();
    const ack=async(ok=true,extra={})=>this.event({type:'ack',cmd_id:command.id,ok,...extra});
    if(command.v!==1)return ack(false,{error:'unsupported_version'});
    if(command.type==='led'){
      if(command.duration_ms>0 || command.effect==='pulse')this.temporaryLed={effect:command.effect,until:Date.now()+(command.duration_ms||1200)};
      else this.led={effect:command.effect,color:command.color,brightness:command.brightness,period_ms:command.period_ms};
      await ack();return this.sendState();
    }
    if(command.type==='identify'){this.temporaryLed={effect:'white-flash-3',until:Date.now()+2400};return ack();}
    if(command.type==='ping')return ack(true,{note:'pong'});
    if(command.type==='get_state'){await ack();return this.sendState();}
    if(command.type==='config'){
      if(command.name)this.name=command.name;await ack();return this.sendState();
    }
    if(command.type==='open_portal'){await ack();return;}
    if(command.type==='reboot'){await ack();setTimeout(()=>this.control('reboot').catch(()=>{}),500).unref();return;}
    if(command.type==='ota')return ack(false,{error:'invalid_ota'}); // Simulator never installs firmware.
    if(command.type!=='print')return ack(false,{error:'unknown_type'});
    if(!command.job_id || command.job_id.length>64)return ack(false,{error:'invalid_job_id'});
    if(this.recent.includes(command.job_id)){
      await ack(true,{note:'duplicate'});
      return this.event({type:'job',job_id:command.job_id,status:'printed',duplicate:true});
    }
    if(this.activeJob===command.job_id)return ack(true,{note:'duplicate'});
    if(this.activeJob)return ack(false,{error:'queue_full'});
    if(command.bitmap?.width!==p.bitmap_width_px)return ack(false,{error:'invalid_width'});
    const height=command.bitmap?.height;
    if(!Number.isInteger(height)||height<1||height>p.firmware_max_bitmap_height_px||!command.bitmap.url)return ack(false,{error:'invalid_bitmap'});
    // Product renderer keeps these within 3900. Simulator's decoder deliberately shares the product codec.
    await ack();
    if(this.paper==='out')return this.event({type:'job',job_id:command.job_id,status:'failed',error:'paper_out'});
    this.activeJob=command.job_id;this.printer='busy';this.abort=new AbortController();const abort=this.abort;
    await this.sendState();await this.event({type:'job',job_id:command.job_id,status:'printing'});
    const fault=this.failNext;this.failNext=null;
    try{
      const url=new URL(command.bitmap.url);
      if(!['http:','https:'].includes(url.protocol))throw new Error('invalid_url');
      const response=await fetch(url,{redirect:'manual',signal:AbortSignal.any([abort.signal,AbortSignal.timeout(30000)])});
      if(response.status!==200)throw new Error('download_failed');
      if(response.headers.has('content-length')&&Number(response.headers.get('content-length'))!==height*p.bytes_per_row)throw new Error('size_mismatch');
      const raw=Buffer.from(await response.arrayBuffer());
      if(raw.length!==height*p.bytes_per_row)throw new Error('download_incomplete');
      const grayscale=unpackRaster(raw,p.bitmap_width_px,height),rgba=new Uint8ClampedArray(grayscale.length*4);
      for(let i=0;i<grayscale.length;i++){rgba[i*4]=rgba[i*4+1]=rgba[i*4+2]=grayscale[i];rgba[i*4+3]=255;}
      let claimUrl=null;
      const qr=jsQR(rgba,p.bitmap_width_px,height,{inversionAttempts:'dontInvert'});
      if(qr){try{const scan=new URL(qr.data);if(scan.origin===new URL(this.config.publicUrl).origin&&scan.pathname==='/claim')claimUrl=scan.href;}catch{}}
      await delay(this.speed==='normal'?height*50:(this.config.simulatorPrintMs||180),undefined,{signal:abort.signal});
      const printedHeight=fault==='partial'?Math.max(1,Math.floor(height/2)):height;
      const png=await previewFromRaw(raw.subarray(0,printedHeight*p.bytes_per_row),printedHeight);
      this.printed.unshift({job_id:command.job_id,height:printedHeight,estimated_mm:estimatedLength(printedHeight),at:Date.now(),png,claim_url:claimUrl,partial:fault==='partial'});
      this.printed=this.printed.slice(0,12);
      if(fault==='partial'||fault==='cts')await this.event({type:'job',job_id:command.job_id,status:'failed',error:fault==='cts'?'printer_busy':'download_incomplete'});
      else{
        this.recent=[...this.recent,command.job_id].slice(-8);
        await writeFile(path.join(this.directory,'identity.json'),JSON.stringify({password:this.password,recent:this.recent}),{mode:0o600});
        if(fault!=='lost')await this.event({type:'job',job_id:command.job_id,status:'printed'});
      }
    }catch(e){if(!abort.signal.aborted)await this.event({type:'job',job_id:command.job_id,status:'failed',error:['invalid_url','download_failed','size_mismatch','download_incomplete'].includes(e.message)?e.message:'download_failed'});}
    finally{this.activeJob=null;this.printer='idle';if(this.connected)await this.sendState();}
  }
  async control(action){
    if(['short','double','long'].includes(action)){
      if(!this.connected){this.offlineButtons.push({press:action,at:Date.now()});this.offlineButtons=this.offlineButtons.slice(-10);return;}
      await this.event({type:'button',press:action,queued:false,age_ms:0});
    }else if(action==='offline')await this.disconnect();
    else if(action==='online')await this.connect();
    else if(action.startsWith('paper_')){this.paper=action.slice(6);await this.sendState();}
    else if(action==='lose_terminal')this.failNext='lost';
    else if(action==='partial_download')this.failNext='partial';
    else if(action==='printer_busy')this.failNext='cts';
    else if(action==='normal_speed')this.speed='normal';
    else if(action==='fast_speed')this.speed='fast';
    else if(action==='reboot'){await this.disconnect();this.bootAt=Date.now();this.seq=0;await this.connect();}
  }
  snapshot(){return {id:this.id,name:this.name,online:this.connected,paper:this.paper,printer:this.printer,led:this.temporaryLed?.until>Date.now()?this.temporaryLed:this.led,speed:this.speed,fail_next:this.failNext,commands:this.commands.slice(-15),printed:this.printed.map(({png,...metadata})=>({...metadata,url:`/api/dev/sim/${this.id}/paper/${metadata.job_id}`})),simulated:true};}
  async disconnect(){
    clearInterval(this.heartbeat);this.abort?.abort();
    if(this.client?.connected)await this.publish('status',{v:1,online:false},true);
    if(this.client)await this.client.endAsync(true);
    this.connected=false;
  }
  close(){return this.disconnect();}
}
