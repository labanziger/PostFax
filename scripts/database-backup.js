import {createCipheriv,createDecipheriv,randomBytes,createHash} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {readFile,writeFile,mkdir,readdir,stat,unlink} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import pg from 'pg';
import {databaseConfigFromEnv,postgresSettings} from '../src/database-config.js';
import {SupabaseStorage} from '../src/supabase-storage.js';

export function encryptBackup(snapshot,key){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv),body=Buffer.concat([cipher.update(gzipSync(JSON.stringify(snapshot))),cipher.final()]);return Buffer.concat([Buffer.from('PFBAK001'),iv,cipher.getAuthTag(),body]);}
export function decryptBackup(bytes,key){if(bytes.subarray(0,8).toString()!=='PFBAK001')throw new Error('Invalid archive');const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(8,20));decipher.setAuthTag(bytes.subarray(20,36));return JSON.parse(gunzipSync(Buffer.concat([decipher.update(bytes.subarray(36)),decipher.final()])));}
const quote=name=>{if(!/^[a-z_][a-z0-9_]*$/.test(name))throw new Error('Invalid database identifier');return `"${name}"`;};
export async function snapshotDatabase(config){
  const {poolOptions,schema}=postgresSettings(config),client=new pg.Client(poolOptions);await client.connect();
  const snapshot={version:1,schema,createdAt:new Date().toISOString(),tables:{},objects:[]};
  try{
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const tables=(await client.query('SELECT tablename FROM pg_tables WHERE schemaname=$1 ORDER BY tablename',[schema])).rows.map(row=>row.tablename);
    const dependencies=(await client.query('SELECT c.relname AS child,p.relname AS parent FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_class p ON p.oid=k.confrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE k.contype=\'f\' AND n.nspname=$1',[schema])).rows;
    const ordered=[];while(ordered.length<tables.length){const next=tables.find(table=>!ordered.includes(table)&&dependencies.filter(edge=>edge.child===table&&edge.parent!==table).every(edge=>ordered.includes(edge.parent)));if(!next)throw new Error('Unsupported cyclic table graph');ordered.push(next);}
    for(const table of ordered)snapshot.tables[table]=(await client.query(`SELECT * FROM ${quote(schema)}.${quote(table)}`)).rows;
    await client.query('COMMIT');
    if(process.env.SUPABASE_SECRET_KEY&&process.env.SUPABASE_URL){
      const storage=new SupabaseStorage({supabaseUrl:process.env.SUPABASE_URL,supabaseSecretKey:process.env.SUPABASE_SECRET_KEY});
      for(const row of snapshot.tables.renders||[])for(const ext of ['bin','png']){const bytes=await storage.get(row.id,ext);snapshot.objects.push({id:row.id,ext,sha256:createHash('sha256').update(bytes).digest('hex'),data:bytes.toString('base64')});}
      for(const row of snapshot.tables.releases||[]){const bytes=await storage.getFirmware(row.id);snapshot.objects.push({id:row.id,ext:'firmware',sha256:createHash('sha256').update(bytes).digest('hex'),data:bytes.toString('base64')});}
    }
    return snapshot;
  }finally{await client.end();}
}
export async function verifySnapshot(snapshot,config){
  const {poolOptions}=postgresSettings(config),client=new pg.Client(poolOptions),schema='postfax_restore_'+randomBytes(8).toString('hex');await client.connect();
  try{
    await client.query('BEGIN');await client.query(`CREATE SCHEMA ${quote(schema)}; SET search_path TO ${quote(schema)}`);
    await client.query(await readFile(new URL('../src/schema.sql',import.meta.url),'utf8'));
    await client.query('CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, applied_at BIGINT NOT NULL)');
    for(const name of (await readdir(new URL('../src/migrations/',import.meta.url))).sort())if(name.endsWith('.sql'))await client.query(await readFile(new URL('../src/migrations/'+name,import.meta.url),'utf8'));
    for(const [table,rows] of Object.entries(snapshot.tables)){
      for(const row of rows)await client.query(`INSERT INTO ${quote(table)} SELECT * FROM jsonb_populate_record(NULL::${quote(table)},$1::jsonb)`,[JSON.stringify(row)]);
      const count=Number((await client.query(`SELECT count(*) AS count FROM ${quote(table)}`)).rows[0].count);if(count!==rows.length)throw new Error('Restore count mismatch');
    }
    for(const object of snapshot.objects)if(createHash('sha256').update(Buffer.from(object.data,'base64')).digest('hex')!==object.sha256)throw new Error('Backup object digest mismatch');
    await client.query('ROLLBACK');return true;
  }finally{await client.query('ROLLBACK').catch(()=>{});await client.end();}
}
async function main(){
  await mkdir('data/backups',{recursive:true});let key;
  // CI passes the key as BACKUP_KEY (32 bytes, base64); locally it lives next to the backups.
  if(process.env.BACKUP_KEY){key=Buffer.from(process.env.BACKUP_KEY,'base64');if(key.length!==32)throw new Error('BACKUP_KEY must be 32 bytes in base64');}
  else try{key=await readFile('data/backups/restore-key.bin');}catch(error){if(error.code!=='ENOENT')throw error;key=randomBytes(32);await writeFile('data/backups/restore-key.bin',key,{mode:0o600,flag:'wx'});}
  const config=databaseConfigFromEnv(),snapshot=await snapshotDatabase(config),encrypted=encryptBackup(snapshot,key),restored=decryptBackup(encrypted,key);
  await verifySnapshot(restored,config);
  const name='postfax-'+Date.now()+'.pfbak';await writeFile('data/backups/'+name,encrypted,{mode:0o600});
  for(const file of await readdir('data/backups'))if(/^postfax-\d+\.pfbak$/.test(file)&&(await stat('data/backups/'+file)).mtimeMs<Date.now()-7*86400000)await unlink('data/backups/'+file);
  console.log(JSON.stringify({encryptedBackup:'data/backups/'+name,restoreVerified:true,tables:Object.keys(snapshot.tables).length,objects:snapshot.objects.length}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{console.error('Backup failed:',error.code||error.name);process.exitCode=1;});
