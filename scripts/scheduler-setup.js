import {readFile} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import pg from 'pg';
import {databaseConfigFromEnv,postgresSettings} from '../src/database-config.js';

const env=parseEnv(await readFile('data/vercel-production.env','utf8')),{poolOptions,schema}=postgresSettings(databaseConfigFromEnv(env));
if(schema!=='postfax')throw new Error('Scheduler requires the private postfax schema.');
const client=new pg.Client(poolOptions);await client.connect();
try{
  await client.query('BEGIN');
  await client.query('CREATE EXTENSION IF NOT EXISTS pg_cron; CREATE EXTENSION IF NOT EXISTS pg_net; CREATE EXTENSION IF NOT EXISTS supabase_vault CASCADE;');
  for(const [name,value] of [['postfax_maintenance_token',env.WORKER_SECRET],['postfax_maintenance_url',env.PUBLIC_URL+'/api/internal/maintenance']]){
    const row=(await client.query('SELECT id FROM vault.secrets WHERE name=$1',[name])).rows[0];
    if(row)await client.query('SELECT vault.update_secret($1,$2)',[row.id,value]);else await client.query('SELECT vault.create_secret($1,$2)',[value,name]);
  }
  await client.query(await readFile(new URL('../infra/supabase-cron.sql',import.meta.url),'utf8'));
  await client.query('COMMIT');console.log('Installed conditional PostFax maintenance tick (15 seconds); secret stored in Supabase Vault.');
}catch(error){await client.query('ROLLBACK');console.error('Scheduler setup failed:',error.code||error.name);process.exitCode=1;}
finally{await client.end();}
