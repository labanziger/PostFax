import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import session from 'express-session';

const wrap = client => ({
  query: (sql, params = []) => client.query(sql, params),
  rows: async (sql, params = []) => (await client.query(sql, params)).rows,
  one: async (sql, params = []) => (await client.query(sql, params)).rows[0],
});
export async function openDatabase(config) {
  const pool = config.databaseUrl ? new pg.Pool({ connectionString: config.databaseUrl, max: 8 }) : null;
  const embedded = pool ? null : await PGlite.create(config.memory ? 'memory://' : path.join(config.dataDir, 'postgres'));
  const client = pool || embedded;
  const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  if (pool) await pool.query(sql); else await embedded.exec(sql);
  let chain = Promise.resolve();
  const db = {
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
