import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { openDatabase } from './db.js';
import { RasterStorage } from './raster.js';
import { PostFaxService } from './service.js';
import { startBroker } from './broker.js';
import { startWorker } from './worker.js';
import { createApp } from './api.js';

export async function startPostFax(overrides={}){
  const config=await loadConfig(overrides),db=await openDatabase(config),storage=new RasterStorage(config.dataDir);
  await storage.init();
  const service=new PostFaxService(db,storage,config),simulators=new Map();
  await service.recoverStartup();
  let broker,http,worker;
  try{
    broker=await startBroker(service,config);
    const app=createApp(service,config,simulators);
    http=await new Promise((resolve,reject)=>{const s=app.listen(config.port,config.host,()=>resolve(s));s.once('error',reject);});
    worker=await startWorker(service,config);
    service.isWorkerConnected=()=>worker.client.connected;
  }catch(e){if(worker)await worker.close();if(http)await new Promise(r=>http.close(r));if(broker)await broker.close();await db.close();throw e;}
  let closing=false;
  const close=async()=>{
    if(closing)return;closing=true;
    for(const sim of simulators.values())await sim.close();
    await worker.close();
    await broker.close();
    await new Promise(r=>http.close(r));
    await db.close();
  };
  return {config,db,storage,service,broker,http,worker,simulators,close};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const runtime=await startPostFax();
  console.log(`POSTFAX — The internet, on paper.\nWeb: ${runtime.config.publicUrl}\nMQTT: ${runtime.config.mqttUrl}\nModus: ${runtime.config.production?'productie':'lokale ontwikkeling (fysieke TLS-test nog vereist)'}`);
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>runtime.close().then(()=>process.exit(0)));
}
