import mqtt from 'mqtt';
export async function startWorker(service,config) {
  const client=mqtt.connect(config.mqttUrl,{clientId:'postfax-worker',username:'postfax-worker',password:config.workerSecret,protocolVersion:4,clean:true,keepalive:30,reconnectPeriod:2000,rejectUnauthorized:true});
  let running=false, closing=false, lastCleanup=0;
  let processing=false;
  client.on('connect',()=>client.subscribe(['slip/v1/+/status','slip/v1/+/state','slip/v1/+/event'],{qos:1},()=>{}));
  // mqtt.js waits for handleMessage before acknowledging a QoS 1 publication.
  // Commit receipt and state transition before PUBACK, rather than acking an in-memory queue.
  client.handleMessage=(packet,callback)=>{
    processing=true;
    (async()=>{
      const match=/^slip\/v1\/(slip-[a-f0-9]{12})\/(status|state|event)$/.exec(packet.topic);
      if(!match || packet.payload.length>3900)return;
      let payload;try{payload=JSON.parse(packet.payload.toString());}catch{return;}
      await service.receive(match[1],match[2],payload,packet.retain);
      await service.flushLogs();
    })().then(()=>{processing=false;callback();},e=>{processing=false;console.error('Protocolverwerking mislukt:',e.code||e.status||e.name);callback(e);});
  };
  client.on('error',e=>{if(!closing)console.error('MQTT-worker:',e.code||e.name);});
  const tick=async()=>{
    if(running||closing||!client.connected)return;
    running=true;
    try{
      const unclaimed=await service.db.rows('SELECT id FROM devices WHERE owner_id IS NULL AND online=TRUE AND claim_issued_at=0');
      for(const d of unclaimed)await service.issueClaim(d.id);
      const commands=await service.dispatchCandidates();
      for(const c of commands){
        if(!client.connected)break;
        try{
          await client.publishAsync(`slip/v1/${c.device_id}/cmd`,JSON.stringify(c.payload),{qos:1,retain:false});
          await service.db.query("UPDATE commands SET state='sent' WHERE id=$1 AND state='sending'",[c.id]);
        }catch{
          await service.db.tx(async tx=>{
            await tx.query("UPDATE commands SET state='uncertain',error='mqtt_publish_failed' WHERE id=$1",[c.id]);
            if(c.job_id){const job=await tx.one('SELECT * FROM jobs WHERE id=$1',[c.job_id]);if(job && job.state!=='printed')await service.stopBatch(tx,job,'mqtt_publish_failed',true);}
            else if(c.type==='led')await tx.query('UPDATE devices SET last_led=NULL WHERE id=$1',[c.device_id]);
          });
        }
      }
      if(Date.now()-lastCleanup>15000){lastCleanup=Date.now();await service.clean();}
      await service.flushLogs();
    }catch(e){if(!closing)console.error('Wachtrijverwerking mislukt:',e.code||e.status||e.name);}
    finally{running=false;}
  };
  const timer=setInterval(tick,config.workerInterval||1000);
  timer.unref();
  await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(new Error('MQTT-worker verbinding timeout')),15000);client.once('connect',()=>{clearTimeout(timeout);setTimeout(resolve,80);});client.once('error',e=>{clearTimeout(timeout);reject(e);});});
  return {client,tick,close:async()=>{
    closing=true;clearInterval(timer);
    await client.endAsync();
    while(running||processing)await new Promise(r=>setTimeout(r,20));
  }};
}
