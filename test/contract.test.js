import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import * as legacy from './fixtures/legacy-c6b4971-device-schema.js';
import * as current from '../src/device-http.js';

// What firmware 0.4 sends. It only adds fields inside `state` (which every server since v1
// passes through) and never new top-level keys or event types: those would make the
// strict c6b4971 server refuse the whole poll.
const boot='00112233445566778899aabbccddeeff';
export const firmware04={
  session:{v:1,device_id:'slip-aabbccddeeff',secret:'0123456789abcdef0123456789abcdef',boot_id:boot},
  exchange:{v:1,boot_id:boot,request_id:'ffeeddccbbaa99887766554433221100',
    state:{v:1,device_id:'slip-aabbccddeeff',uptime_ms:12000,printer:'idle',paper:'ok',fw:'0.4.0',board:'lolin_c3_mini',
      caps:['led_state','server_url','print_tuning'],led:{effect:'solid',color:'#00CC66',overlay:'3b0c2f9e-1d2a-4c55-9a51-6f0e8d1b2c3d'},
      server:'https://post-fax.vercel.app',free_heap:120000,rssi:-60,ssid:'home',reset_reason:1,printer_cts:'ready'},
    events:[
      {v:1,type:'button',seq:1,uptime_ms:11000,ts:1765800000000,boot_id:boot,press:'short',queued:false,age_ms:0},
      {v:1,type:'ack',seq:2,uptime_ms:11500,ts:1765800000500,boot_id:boot,cmd_id:'3b0c2f9e-1d2a-4c55-9a51-6f0e8d1b2c3d',ok:true},
      {v:1,type:'job',seq:3,uptime_ms:11600,boot_id:boot,job_id:'job-1',status:'printed'},
      {v:1,type:'ota',seq:4,uptime_ms:11700,boot_id:boot,deployment_id:'d-1',status:'success'}]},
};

test('The live c6b4971 schema copy matches git',{skip:!hasRef('c6b4971')&&'commit c6b4971 not in this clone'},async()=>{
  const live=execFileSync('git',['show','c6b4971:src/device-http.js'],{encoding:'utf8'});
  const copy=(await readFile(new URL('./fixtures/legacy-c6b4971-device-schema.js',import.meta.url),'utf8')).split('\n').filter(line=>line.startsWith('export const '));
  assert.equal(copy.length,4);
  for(const line of copy)assert.ok(live.includes(line.replace(/^export /,'')),`not in c6b4971: ${line.slice(0,60)}`);
});

test('Firmware 0.4 requests pass the strict server that is live today',()=>{
  legacy.sessionSchema.parse(firmware04.session);
  legacy.exchangeSchema.parse(firmware04.exchange);
});

test('What the live server refuses, so firmware must not send it before the server is redeployed',()=>{
  // `logs` is sent by 0.3+, which retries without it on a 400.
  assert.throws(()=>legacy.exchangeSchema.parse({...firmware04.exchange,logs:['hello']}));
  assert.throws(()=>legacy.exchangeSchema.parse({...firmware04.exchange,caps:['led_state']}));
  assert.throws(()=>legacy.exchangeSchema.parse({...firmware04.exchange,events:[{v:1,type:'future_thing',seq:9,uptime_ms:1}]}));
  assert.throws(()=>legacy.sessionSchema.parse({...firmware04.session,caps:['led_state']}));
});

test('The current server takes everything the live one does, plus logs and unknown event types',()=>{
  current.sessionSchema.parse(firmware04.session);
  current.exchangeSchema.parse(firmware04.exchange);
  current.exchangeSchema.parse({...firmware04.exchange,logs:['hello',{m:'x',l:'w'}],caps:['future']});
  current.exchangeSchema.parse({...firmware04.exchange,events:[{v:1,type:'future_thing',seq:9,uptime_ms:1}]});
  assert.throws(()=>current.exchangeSchema.parse({...firmware04.exchange,events:[{v:1,type:'Bad Type!',seq:9,uptime_ms:1}]}));
});

function hasRef(ref){try{execFileSync('git',['cat-file','-e',`${ref}^{commit}`],{stdio:'ignore'});return true;}catch{return false;}}
