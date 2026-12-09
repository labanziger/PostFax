import { loadConfig,productionProblems } from '../src/config.js';
import { printerProfile as p } from '../src/profile.js';
import { signature } from '../src/security.js';
import os from 'node:os';
import { readFile } from 'node:fs/promises';
const config=await loadConfig();
console.log('POSTFAX / DIAGNOSE');
console.log(`Node ${process.version} | ${config.production?'productie':'development'} | ${config.databaseUrl?'extern PostgreSQL':'PGlite op schijf'}`);
console.log(`Web: ${config.publicUrl}\nBroker: ${config.mqttUrl}\nLuisteradres MQTT: ${config.mqttHost}:${config.mqttPort}`);
console.log(`Profiel: ${p.bitmap_width_px} × ${p.max_bitmap_height_px}, ${p.max_bitmap_bytes} bytes, feed=${p.feed_lines}, gekalibreerd=${p.calibrated}`);
for(const [name,items] of Object.entries(os.networkInterfaces()))for(const ip of items||[])if(ip.family==='IPv4'&&!ip.internal)console.log(`LAN ${name}: ${ip.address}`);
try{
  const response=await fetch(`http://127.0.0.1:${config.port}/health`,{signal:AbortSignal.timeout(5000)});
  console.log('Lokale service:',response.status,await response.json());
  const diagnostics=await fetch(`http://127.0.0.1:${config.port}/internal/local-diagnostics`,{headers:{'x-postfax-operator':signature(config.workerSecret,'local-diagnostics','v1')},signal:AbortSignal.timeout(5000)});
  if(diagnostics.ok)console.log('Apparaten (geen inhoud of credentials):',JSON.stringify(await diagnostics.json(),null,2));
}catch{console.log('Lokale service is niet bereikbaar. Start met npm start.');}
const ca=await readFile(new URL('../docs/firmware-reference/certs/ca.pem',import.meta.url),'utf8').catch(()=>'');
console.log(`Aangeleverde firmware-CA: ${ca.includes('-----BEGIN CERTIFICATE-----')?'PEM aanwezig (werkelijke apparaten nog controleren)':'LEGE PLACEHOLDER — productie niet vrijgegeven'}`);
console.log('Productiegates:');for(const issue of productionProblems(config))console.log(`- ${issue}`);
console.log('Dit commando toont geen wachtwoorden, sessiesleutels of berichtinhoud.');
