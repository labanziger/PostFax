import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {randomBytes} from 'node:crypto';
import {SupabaseStorage} from '../src/supabase-storage.js';

const env=parseEnv(await readFile('.env','utf8'));
let previous={};try{previous=parseEnv(await readFile('data/vercel-production.env','utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
if(!env.DATABASE_URL||!env.SUPABASE_SECRET_KEY)throw new Error('Local private database and storage settings required.');
const storage=new SupabaseStorage({supabaseUrl:env.SUPABASE_URL,supabaseSecretKey:env.SUPABASE_SECRET_KEY});
// Fetch the bucket list first; a missing bucket is not an authentication failure.
const buckets=await(await storage.request('/bucket')).json();
if(!buckets.some(bucket=>bucket.id===storage.bucket))await storage.request('/bucket',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:storage.bucket,name:storage.bucket,public:false,file_size_limit:4000000})});
await storage.init();
const config={DATABASE_URL:env.DATABASE_URL,DATABASE_SCHEMA:'postfax',SUPABASE_URL:env.SUPABASE_URL,SUPABASE_SECRET_KEY:env.SUPABASE_SECRET_KEY,SUPABASE_STORAGE_BUCKET:storage.bucket,PUBLIC_URL:'https://post-fax.vercel.app',TRANSPORT:'https-poll',PILOT_MODE:'true',REQUIRE_INVITE:'true',ALLOW_ENROLLMENT:'false',ENROLLMENT_ALLOWLIST:'',ENABLE_SIMULATOR:'false',ADMIN_USERNAMES:env.ADMIN_USERNAMES||'labanziger',DAILY_MESSAGE_LIMIT:'30',DAILY_PAPER_MM:'10000'};
for(const name of ['SESSION_SECRET','DOWNLOAD_SECRET','WORKER_SECRET'])config[name]=env[name]?.length>=32?env[name]:previous[name]?.length>=32?previous[name]:randomBytes(32).toString('hex');
for(const name of ['FIRMWARE_CONTRACT_VERIFIED','DEVICE_TLS_VERIFIED','HTTPS_TLS_VERIFIED','INVALID_CERT_REJECTION_VERIFIED','HOSTNAME_TIME_VERIFIED'])config[name]='false';
delete config.ENROLLMENT_ALLOWLIST;
await mkdir('data',{recursive:true});
await writeFile('data/vercel-production.env',Object.entries(config).map(([name,value])=>`${name}=${JSON.stringify(value)}`).join('\n')+'\n',{mode:0o600});
console.log('Private bucket verified. Deployment settings saved in ignored data/vercel-production.env. Device enrollment remains closed pending the actual two device IDs.');
