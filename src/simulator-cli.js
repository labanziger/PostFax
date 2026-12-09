import readline from 'node:readline';
import { loadConfig } from './config.js';
import { SlipSimulator } from './simulator.js';
const config=await loadConfig();
if(config.production)throw new Error('Simulator is development-only.');
const simulator=await SlipSimulator.create(config,{id:process.argv[2],speed:process.argv.includes('--normal')?'normal':'fast'});
await simulator.connect();
console.log(`Slip v1 simulator ${simulator.id}\nCommando's: short, double, long, offline, online, paper_out, paper_ok, lose_terminal, partial_download, reboot, state, exit`);
const input=readline.createInterface({input:process.stdin,output:process.stdout});
input.on('line',async line=>{
  try{
    if(line.trim()==='exit'){await simulator.close();input.close();return;}
    if(line.trim()!=='state')await simulator.control(line.trim());
    console.log(JSON.stringify(simulator.snapshot(),null,2));
  }catch(e){console.error(e.message);}
});
process.on('SIGINT',async()=>{await simulator.close();process.exit(0);});
