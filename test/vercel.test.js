import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import app,{createVercelApp} from '../app.js';

async function listen(t,handler){const server=http.createServer(handler);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));return `http://127.0.0.1:${server.address().port}`;}
test('Vercel entrypoint shares initialization across concurrent requests',async t=>{
  assert.equal(typeof app,'function');let calls=0;
  const actual=express();actual.get('/health',(req,res)=>res.json({ok:true}));
  const base=await listen(t,createVercelApp({createRuntime:async()=>{calls++;return {app:actual};}}));
  const responses=await Promise.all([fetch(base+'/health'),fetch(base+'/health')]);
  for(const response of responses)assert.deepEqual(await response.json(),{ok:true});assert.equal(calls,1);
});
test('Vercel returns safe 503 and retries initialization after temporary failure',async t=>{
  let calls=0;const actual=express();actual.get('/health',(req,res)=>res.json({ok:true}));
  const base=await listen(t,createVercelApp({createRuntime:async()=>{if(++calls===1)throw new Error('test configuration missing');return {app:actual};}}));
  const first=await fetch(base+'/health');assert.equal(first.status,503);assert.equal(first.headers.get('retry-after'),'30');assert.equal((await first.json()).code,'SERVICE_NOT_READY');
  const second=await fetch(base+'/health');assert.equal(second.status,200);assert.equal(calls,2);
});
