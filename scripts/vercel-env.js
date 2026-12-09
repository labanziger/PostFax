import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {spawnSync} from 'node:child_process';

const config=parseEnv(await readFile('data/vercel-production.env','utf8'));
const secrets=new Set(['DATABASE_URL','SUPABASE_SECRET_KEY','SESSION_SECRET','DOWNLOAD_SECRET','WORKER_SECRET']);
for(const [name,value] of Object.entries(config)){
  if(!/^[A-Z][A-Z0-9_]*$/.test(name))throw new Error('Invalid environment name');
  if(!value)continue;
  const type=secrets.has(name)?'secret':'config';
  // Values go exclusively through stdin, never command arguments or shell text.
  const result=spawnSync(process.platform==='win32'?'vercel.cmd':'vercel',['env','add',name,'--environment','production','--type',type,'--force','--yes'],{input:value,encoding:'utf8',shell:process.platform==='win32',windowsHide:true,timeout:60000,maxBuffer:1024*1024});
  if(result.status!==0){
    let diagnostic=String(result.stderr||result.stdout||result.error?.code||'Failed');
    for(const secret of Object.values(config).filter(item=>item.length>5))diagnostic=diagnostic.split(secret).join('[redacted]');
    await mkdir('data',{recursive:true});await writeFile('data/vercel-env-error.txt',diagnostic,{mode:0o600});
    console.error(`Environment import failed for ${name}; redacted diagnostic in data/vercel-env-error.txt.`);process.exit(1);
  }
  console.log(`Configured ${name} (${type}).`);
}
