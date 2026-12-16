import {randomBytes} from 'node:crypto';
import {validateBitmap} from './profile.js';

// Test/operator harness only. No timer, background service or real printer commands.
export class HttpsSlipSimulator {
  // declared:true acts like firmware 0.4: it reports the `led_state` capability and follows
  // the LED in each poll reply; ledCommands counts LED commands it still received.
  constructor(base,{id,secret,board='lolin_c3_mini',declared=false,caps=declared?['led_state']:[]}={}){this.declared=declared;this.caps=caps;this.ledCommands=0;this.overlayId=null;this.base=base;this.id=id;this.secret=secret;this.board=board;this.boot=randomBytes(16).toString('hex');this.seq=0;this.started=Date.now();this.pending=[];this.printed=[];this.recent=new Set();this.paper='ok';this.led='off';this.ledColor='#00CC66';this.glows=[];this.glow=null;this.logs=[];this.faults=[];}
  state(){return {v:1,device_id:this.id,uptime_ms:Date.now()-this.started,printer:'idle',paper:this.paper,led:{effect:this.led,color:this.ledColor,...(this.declared?{overlay:this.overlayId}:{})},fw:'https-simulator-1',board:this.board,...(this.caps.length?{caps:this.caps}:{})};}
  event(fields){const event={v:1,boot_id:this.boot,seq:++this.seq,uptime_ms:Date.now()-this.started,ts:Date.now(),...fields};this.pending.push(event);return event;}
  async session(){const response=await fetch(this.base+'/api/device/v1/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({v:1,device_id:this.id,secret:this.secret,boot_id:this.boot})});const data=await response.json();if(!response.ok)throw new Error(data.code||data.error);this.token=data.token;return data;}
  async exchange({requestId=randomBytes(16).toString('hex'),dropResponse=false}={}){
    const body={v:1,boot_id:this.boot,request_id:requestId,state:this.state(),events:this.pending.slice(0,8),...(this.logs.length?{logs:this.logs.splice(0)}:{})};
    const response=await fetch(this.base+'/api/device/v1/exchange',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${this.token}`},body:JSON.stringify(body)});
    const data=await response.json();if(!response.ok)throw new Error(data.code||data.error);
    if(dropResponse)return data;
    this.pending=this.pending.filter(event=>!data.acknowledged_events.some(ack=>ack.boot_id===(event.boot_id||this.boot)&&ack.seq===event.seq));
    if(this.declared&&data.desired?.led)this.follow(data.desired.led,data.server_time_ms);
    for(const command of data.commands)await this.command(command);
    return data;
  }
  // Same rules as firmware 0.4: a base change ends any glow; an overlay is shown once per id
  // (again only if a base change cut it short), for what is left of it in server time.
  follow({base,overlay},serverTime){
    if(base.effect!==this.led||(base.effect!=='off'&&base.color!==this.ledColor)){this.led=base.effect;this.ledColor=base.color;this.glow=null;}
    if(overlay&&overlay.until_ms>serverTime&&(overlay.id!==this.overlayId||!this.glow)){
      this.overlayId=overlay.id;this.glow={effect:overlay.effect,color:overlay.color,duration_ms:overlay.until_ms-serverTime};this.glows.push(this.glow);
    }else if(!overlay&&this.glow)this.glow=null;
  }
  async command(command){
    if(command.type==='print'){
      const fault=this.faults?.shift();
      if(this.recent.has(command.job_id)){this.event({type:'ack',cmd_id:command.id,ok:true,note:'duplicate'});this.event({type:'job',job_id:command.job_id,status:'printed',duplicate:true});return;}
      const response=await fetch(command.bitmap.url);if(!response.ok)throw new Error('Bitmap unavailable');
      const bytes=Buffer.from(await response.arrayBuffer());validateBitmap(command.bitmap.width,command.bitmap.height,bytes);
      this.event({type:'ack',cmd_id:command.id,ok:true});this.event({type:'job',job_id:command.job_id,status:'printing'});
      if(fault==='fail'){this.event({type:'job',job_id:command.job_id,status:'failed',error:'printer_busy'});return;}
      this.recent.add(command.job_id);
      if(fault==='lose'){this.printed.push({job_id:command.job_id,bytes,height:command.bitmap.height});return;}this.printed.push({job_id:command.job_id,bytes,height:command.bitmap.height});this.event({type:'job',job_id:command.job_id,status:'printed'});
    }else{if(command.type==='led')this.ledCommands++;if(command.type==='led'&&!command.duration_ms&&command.effect!=='pulse'){this.led=command.effect;this.ledColor=command.color||this.ledColor;this.glow=null;}else if(command.type==='led'){this.glow={effect:command.effect,color:command.color,duration_ms:command.duration_ms};this.glows.push(this.glow);}this.event({type:'ack',cmd_id:command.id,ok:true});}
  }
  async settle(){for(let i=0;i<12;i++){const response=await this.exchange();if(!this.pending.length&&!response.commands.length)return;}throw new Error('Simulator did not settle');}
  async press(press='short'){this.event({type:'button',press,queued:false,age_ms:0});await this.settle();}
  reboot(){this.boot=randomBytes(16).toString('hex');this.seq=0;this.started=Date.now();}
}
