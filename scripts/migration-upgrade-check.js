// Proves that a database created by an older release upgrades cleanly with today's
// migrations, the way a live Supabase database does on the next cold start.
// Usage: node scripts/migration-upgrade-check.js [git-ref]   (default: c6b4971, the live server)
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {PGlite} from '@electric-sql/pglite';
import {openDatabase} from '../src/db.js';

const ref=process.argv[2]||'c6b4971';
const git=(...args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:16<<20});
const dir=await mkdtemp(path.join(os.tmpdir(),'postfax-upgrade-'));
try{
  // 1. Build the database exactly as the old release left it.
  const old=await PGlite.create(path.join(dir,'postgres'));
  await old.exec(`CREATE SCHEMA IF NOT EXISTS "postfax"; SET search_path TO "postfax";\n${git('show',`${ref}:src/schema.sql`)}`);
  await old.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at BIGINT NOT NULL)');
  const names=git('ls-tree','--name-only',`${ref}:src/migrations`).split('\n').filter(name=>name.endsWith('.sql')).sort();
  for(const name of names){
    await old.exec(git('show',`${ref}:src/migrations/${name}`));
    await old.query('INSERT INTO schema_migrations(id,applied_at) VALUES($1,$2)',[name,Date.now()]);
  }
  await old.close();
  // 2. Open it with today's code: schema.sql again (idempotent) plus every newer migration.
  const db=await openDatabase({dataDir:dir,databaseSchema:'postfax',initializeDatabase:true});
  const applied=(await db.rows('SELECT id FROM schema_migrations ORDER BY id')).map(row=>row.id);
  await db.close();
  console.log(JSON.stringify({ref,before:names,after:applied}));
}finally{await rm(dir,{recursive:true,force:true});}
