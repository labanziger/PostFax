import {fileURLToPath} from 'node:url';

export function databaseConfigFromEnv(env = process.env) {
  let databaseUrl = env.DATABASE_URL?.trim() || undefined;
  if (!databaseUrl && env.SUPABASE_DB_PASSWORD) {
    const ref = env.SUPABASE_PROJECT_REF;
    const host = env.SUPABASE_DB_HOST;
    if (!/^[a-z0-9]{20}$/.test(ref || '') || !/^[a-z0-9.-]+\.pooler\.supabase\.com$/.test(host || '')) {
      throw new Error('Stel SUPABASE_PROJECT_REF en SUPABASE_DB_HOST in voor de session pooler.');
    }
    const url = new URL(`postgresql://${host}:5432/postgres`);
    url.username = `postgres.${ref}`;
    url.password = encodeURIComponent(env.SUPABASE_DB_PASSWORD);
    databaseUrl = url.toString();
  }
  return {databaseUrl, databaseSchema: env.DATABASE_SCHEMA, databaseSslRootCert: env.DATABASE_SSL_ROOT_CERT};
}

export function postgresSettings(config) {
  let url, supabase = false;
  if (config.databaseUrl) {
    try { url = new URL(config.databaseUrl); } catch { throw new Error('DATABASE_URL moet een geldige PostgreSQL-URI zijn.'); }
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Gebruik de PostgreSQL-URI uit Supabase Connect, niet de HTTPS-project-URL.');
    supabase = url.hostname.endsWith('.supabase.co') || url.hostname.endsWith('.pooler.supabase.com');
    if (supabase) {
      if (url.port && url.port !== '5432') throw new Error('Gebruik Supabase Direct connection of Session pooler op poort 5432, niet Transaction pooler.');
      if (['disable', 'no-verify'].includes(url.searchParams.get('sslmode')) || ['0', 'false'].includes(url.searchParams.get('ssl'))) throw new Error('Supabase vereist een geverifieerde TLS-verbinding.');
      url.searchParams.set('sslmode', 'verify-full');
      if (!url.searchParams.has('sslrootcert') && !config.databaseSslRootCert) url.searchParams.set('sslrootcert', fileURLToPath(new URL('../infra/supabase-root.crt', import.meta.url)));
    }
    if (config.databaseSslRootCert) url.searchParams.set('sslrootcert', config.databaseSslRootCert);
  }
  const schema = config.databaseSchema || (supabase ? 'postfax' : 'public');
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema) || schema.startsWith('pg_') || schema === 'information_schema') throw new Error('DATABASE_SCHEMA moet een geldige eigen PostgreSQL-schemanaam zijn.');
  if (supabase && schema === 'public') throw new Error('Gebruik voor Supabase een eigen DATABASE_SCHEMA, bijvoorbeeld postfax.');
  return {
    schema, supabase,
    poolOptions: url ? {connectionString: url.toString(), max: 8, connectionTimeoutMillis: 10000} : null,
  };
}
