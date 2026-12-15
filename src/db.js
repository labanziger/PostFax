import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import session from 'express-session';
import { postgresSettings } from './database-config.js';

const wrap = client => ({
  query: (sql, params = []) => client.query(sql, params),
  rows: async (sql, params = []) => (await client.query(sql, params)).rows,
  one: async (sql, params = []) => (await client.query(sql, params)).rows[0],
});
export async function openDatabase(config) {
  const {schema, poolOptions} = postgresSettings(config);
  const searchPath = `SET search_path TO "${schema}"`;
  if(config.serverless && !poolOptions)throw new Error('Serverless vereist PostgreSQL.');
  const pool = poolOptions ? new pg.Pool({...poolOptions, max:config.serverless?1:poolOptions.max, onConnect: client => client.query(searchPath)}) : null;
  if (pool) pool.on('error', error => console.error('PostgreSQL-pool:', error.code || error.name));
  const embedded = pool ? null : await PGlite.create(config.memory ? 'memory://' : path.join(config.dataDir, 'postgres'));
  const client = pool || embedded;
  // 'auto' (serverless): apply schema + missing migrations only when needed, and never
  // take the site down when that fails. true: always (local). false: never (tests/tools).
  const auto=config.initializeDatabase==='auto';
  let initialize=config.initializeDatabase!==false;
  const sql = initialize?await readFile(new URL('./schema.sql', import.meta.url), 'utf8'):'';
  const migrations=initialize?await Promise.all((await readdir(new URL('./migrations/',import.meta.url))).filter(name=>name.endsWith('.sql')).sort().map(async name=>({name,sql:await readFile(new URL(`./migrations/${name}`,import.meta.url),'utf8')}))):[];
  if(auto && pool){
    try{
      const applied=new Set((await pool.query('SELECT id FROM schema_migrations')).rows.map(row=>row.id));
      initialize=migrations.some(migration=>!applied.has(migration.name));
    }catch{initialize=true;}
  }
  const migrate=async connection=>{
    await connection.query('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at BIGINT NOT NULL)');
    for(const migration of migrations){
      if((await connection.query('SELECT id FROM schema_migrations WHERE id=$1',[migration.name])).rows.length)continue;
      if(connection.exec)await connection.exec(migration.sql);else await connection.query(migration.sql);
      await connection.query('INSERT INTO schema_migrations(id,applied_at) VALUES($1,$2)',[migration.name,Date.now()]);
    }
  };
  const setup = schema === 'public' ? '' : `CREATE SCHEMA IF NOT EXISTS "${schema}";`;
  try {
    if (pool && initialize) {
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        await connection.query('SELECT pg_advisory_xact_lock(7182300)');
        await connection.query(`${setup}\n${sql}`);
        await migrate(connection);
        await connection.query('COMMIT');
      } catch (error) { await connection.query('ROLLBACK'); throw error; }
      finally { connection.release(); }
    } else if(embedded && initialize){await embedded.exec(`${setup}\n${searchPath};\n${sql}`);await embedded.transaction(migrate);}
  } catch (error) {
    if(auto){console.error('Automatische migratie mislukt:',error.code||error.name,error.message);}
    else{ if (pool) await pool.end(); else await embedded.close(); throw error; }
  }
  let chain = Promise.resolve();
  const db = {
    schema,
    ...wrap(client),
    tx(fn) {
      const work = async () => {
        if (pool) {
          const c = await pool.connect();
          try {
            await c.query('BEGIN');
            await c.query('SELECT pg_advisory_xact_lock(7182301)');
            const result = await fn(wrap(c));
            await c.query('COMMIT');
            return result;
          } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
        }
        return embedded.transaction(t => fn(wrap(t)));
      };
      const next = chain.then(work, work);
      chain = next.catch(() => {});
      return next;
    },
    close: async () => { await chain; if (pool) await pool.end(); else await embedded.close(); },
  };
  return db;
}
export class DatabaseSessionStore extends session.Store {
  constructor(db) { super(); this.db = db; }
  get(sid, callback) {
    this.db.one('SELECT data FROM sessions WHERE sid=$1 AND expires>$2', [sid, Date.now()]).then(row => callback(null, row?.data || null), callback);
  }
  set(sid, data, callback = () => {}) {
    const expires = data.cookie?.expires ? new Date(data.cookie.expires).getTime() : Date.now() + 7 * 86400000;
    this.db.query('INSERT INTO sessions(sid,data,expires) VALUES($1,$2,$3) ON CONFLICT(sid) DO UPDATE SET data=$2,expires=$3', [sid, JSON.stringify(data), expires]).then(() => callback(), callback);
  }
  destroy(sid, callback = () => {}) { this.db.query('DELETE FROM sessions WHERE sid=$1', [sid]).then(() => callback(), callback); }
  touch(sid, data, callback = () => {}) { this.set(sid, data, callback); }
}
