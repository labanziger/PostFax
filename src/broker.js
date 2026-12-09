import aedes from 'aedes';
import net from 'node:net';
import tls from 'node:tls';
import { readFile } from 'node:fs/promises';
import { canPublish,canSubscribe,passwordMatches,passwordHash,requireThat } from './security.js';

export async function startBroker(service,config) {
  const broker=aedes({id:'postfax-broker',concurrency:32,connectTimeout:10000});
  const workerHash=await passwordHash(config.workerSecret);
  const failures=new Map();
  broker.preConnect=(client,packet,done)=>{
    // Validate wills at CONNECT as well as publish time. Broker recovery may publish a
    // persisted will without a live client object, so it must never contain a peer topic.
    if(packet.protocolVersion!==4 || packet.clean!==true)return done(new Error('Slip requires MQTT 3.1.1 clean sessions'),false);
    if(packet.will){
      let payload;try{payload=JSON.parse(packet.will.payload.toString());}catch{return done(new Error('Invalid will'),false);}
      if(packet.will.topic!==`slip/v1/${packet.clientId}/status` || packet.will.qos!==1 || !packet.will.retain || payload.v!==1 || payload.online!==false)return done(new Error('Will not authorized'),false);
    }
    done(null,true);
  };
  broker.authenticate=(client,username,password,done)=>{
    (async()=>{
      const name=String(username||''), pass=String(password||'');
      const address=client.conn.remoteAddress||'unknown';
      const bucket=failures.get(address)||{count:0,since:Date.now()};
      if(Date.now()-bucket.since>60000){bucket.count=0;bucket.since=Date.now();}
      requireThat(bucket.count++<50,429,'Te veel verbindingspogingen.');failures.set(address,bucket);
      if(failures.size>10000)for(const [ip,b] of failures)if(Date.now()-b.since>60000)failures.delete(ip);
      if(name==='postfax-worker' && client.id==='postfax-worker') {
        requireThat(await passwordMatches(pass,workerHash),403,'Worker-authenticatie geweigerd.');
        client.postfaxWorker=true;return;
      }
      requireThat(client.id===name,403,'Client-ID moet overeenkomen met username.');
      await service.enroll(name,pass);
      client.postfaxDevice=name;
    })().then(()=>done(null,true),()=>{const e=new Error('Not authorized');e.returnCode=5;done(e,false);});
  };
  broker.authorizePublish=(client,packet,done)=>{
    if(!client)return done();
    const worker=client.postfaxWorker && /^slip\/v1\/slip-[a-f0-9]{12}\/cmd$/.test(packet.topic) && !packet.retain;
    const device=client.postfaxDevice && canPublish(client.postfaxDevice,packet.topic,packet.retain);
    const maximum=packet.topic.endsWith('/cmd')?3500:3900;
    if(!(worker||device) || packet.payload.length>maximum)return done(new Error('Topic or payload not authorized'));
    done();
  };
  broker.authorizeSubscribe=(client,subscription,done)=>{
    const worker=client.postfaxWorker && ['slip/v1/+/status','slip/v1/+/state','slip/v1/+/event'].includes(subscription.topic);
    if(worker || (client.postfaxDevice && canSubscribe(client.postfaxDevice,subscription.topic)))return done(null,{...subscription,qos:1});
    done(null,null);
  };
  broker.on('clientDisconnect',client=>{
    if(client.postfaxDevice && !broker.clients[client.id])service.receive(client.id,'status',{v:1,online:false},false).catch(()=>{});
  });
  broker.on('clientError',()=>{});
  broker.on('connectionError',()=>{});
  let server;
  if(config.tlsCert && config.tlsKey)server=tls.createServer({cert:await readFile(config.tlsCert),key:await readFile(config.tlsKey),minVersion:'TLSv1.2'},broker.handle);
  else server=net.createServer(broker.handle);
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(config.mqttPort,config.mqttHost,resolve);});
  return {broker,server,close:async()=>{
    await new Promise(resolve=>broker.close(resolve));
    await new Promise(resolve=>server.close(resolve));
  }};
}
