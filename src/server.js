// Long-running PostFax server: `npm start`, `npm run dev`, Docker or any VM. Printers use
// the same HTTPS polling API as on Vercel; there is no second transport.
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { openDatabase } from './db.js';
import { RasterStorage } from './raster.js';
import { PostFaxService } from './service.js';
import { createApp } from './api.js';
import { maintain } from './maintenance.js';
import { DevPrinter } from './dev-printer.js';

export async function startPostFax(overrides={}){
  const config=await loadConfig(overrides),db=await openDatabase(config),storage=new RasterStorage(config.dataDir);
  await storage.init();
  const service=new PostFaxService(db,storage,config),simulators=new Map();
  const app=createApp(service,config,simulators);
  let http;
  try{http=await new Promise((resolve,reject)=>{const s=app.listen(config.port,config.host,()=>resolve(s));s.once('error',reject);});}
  catch(e){await db.close();throw e;}
  // A process that stays up keeps its own upkeep clock (on Vercel, printer polls do it).
  const upkeep=setInterval(()=>maintain(service).catch(e=>console.error('Onderhoud mislukt:',e.code||e.name)),15000);
  upkeep.unref();
  // `npm run dev` starts simulated printers with stable identities.
  if(config.enableSimulator && !config.production)for(let i=1;i<=config.devPrinters;i++){
    const printer=await DevPrinter.create(config,{id:`slip-de00000000${String(i).padStart(2,'0')}`,name:`Proefprinter ${i}`});
    simulators.set(printer.id,printer);printer.connect();
  }
  let closing=false;
  const close=async()=>{
    if(closing)return;closing=true;
    clearInterval(upkeep);
    for(const printer of simulators.values())printer.close();
    await new Promise(r=>http.close(r));
    await db.close();
  };
  return {config,db,storage,service,http,simulators,close};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const runtime=await startPostFax(process.argv.includes('--dev')?{devPrinters:Number(process.env.DEV_PRINTERS||2)}:{});
  console.log(`POSTFAX — The internet, on paper.\nWeb: ${runtime.config.publicUrl}\nPrinters: ${runtime.config.publicUrl}/api/device/v1\nModus: ${runtime.config.production?'productie':'lokale ontwikkeling'}${runtime.simulators.size?`, ${runtime.simulators.size} proefprinters`:''}`);
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>runtime.close().then(()=>process.exit(0)));
}
