import test from 'node:test';
import assert from 'node:assert/strict';
import {databaseConfigFromEnv, postgresSettings} from '../src/database-config.js';
import {openDatabase} from '../src/db.js';

const projectRef = 'abcdefghijklmnopqrst';
const host = 'aws-0-eu-west-1.pooler.supabase.com';

test('Supabase-wachtwoorden met speciale tekens worden veilig in de URI gecodeerd', () => {
  const password = 'p@ss:#/?&% woorden';
  const config = databaseConfigFromEnv({SUPABASE_PROJECT_REF: projectRef, SUPABASE_DB_HOST: host, SUPABASE_DB_PASSWORD: password});
  const url = new URL(config.databaseUrl);
  assert.equal(decodeURIComponent(url.password), password);
  assert.equal(url.username, `postgres.${projectRef}`);
  assert.equal(url.hostname, host);
  const explicit = 'postgresql://user:other@localhost:5432/postfax';
  assert.equal(databaseConfigFromEnv({DATABASE_URL: explicit, SUPABASE_DB_PASSWORD: password}).databaseUrl, explicit);
});

test('Supabase gebruikt private schema en geverifieerde TLS; onveilige instellingen worden geweigerd', () => {
  const databaseUrl = `postgresql://postgres.${projectRef}:test-password@${host}:5432/postgres`;
  const settings = postgresSettings({databaseUrl});
  assert.equal(settings.schema, 'postfax');
  assert.equal(new URL(settings.poolOptions.connectionString).searchParams.get('sslmode'), 'verify-full');
  for (const sslmode of ['disable', 'no-verify']) assert.throws(() => postgresSettings({databaseUrl: `${databaseUrl}?sslmode=${sslmode}`}));
  assert.throws(() => postgresSettings({databaseUrl: databaseUrl.replace(':5432/', ':6543/')}));
  assert.throws(() => postgresSettings({databaseUrl, databaseSchema: 'public'}));
  for (const databaseSchema of ['postfax; DROP SCHEMA public', 'pg_catalog', 'information_schema']) assert.throws(() => postgresSettings({databaseUrl, databaseSchema}));
  assert.throws(() => postgresSettings({databaseUrl: 'https://example.supabase.co'}), /PostgreSQL-URI/);
  assert.throws(() => postgresSettings({databaseUrl: 'invalid:secret-password@'}), error => !String(error).includes('secret-password'));
});

test('Schema-isolatie werkt voor echte SQL, transacties en browserrollen zonder toegang', async t => {
  const db = await openDatabase({memory: true, databaseSchema: 'postfax'});
  t.after(() => db.close());
  assert.equal(db.schema, 'postfax');
  assert.deepEqual(await db.one("SELECT to_regclass('public.users') IS NULL AS public_empty, current_schema() AS schema"), {public_empty: true, schema: 'postfax'});
  await db.tx(async tx => {
    await tx.query('INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES($1,$2,$3,$4,$5)', ['user-1', 'alice', 'Alice', 'test-hash', 1]);
  });
  assert.equal((await db.one('SELECT count(*)::int AS count FROM users')).count, 1);
  await db.query('CREATE ROLE browser_user');
  await db.query('SET ROLE browser_user');
  await assert.rejects(db.query('SELECT * FROM postfax.users'), /permission denied/);
  await db.query('RESET ROLE');
  assert.equal((await db.one('SELECT username FROM users')).username, 'alice');
});
