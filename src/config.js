import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { secret } from './security.js';
import { databaseConfigFromEnv } from './database-config.js';

// Informational checklist (shown in admin). Only missing essentials block a production start.
export function productionProblems(c) {
  const errors = [];
  if (!c.publicUrl.startsWith('https://')) errors.push('PUBLIC_URL moet HTTPS gebruiken');
  if(c.transport==='https-poll'){
    if(!c.supabaseUrl?.startsWith('https://')||!c.supabaseSecretKey)errors.push('Private Supabase-opslag ontbreekt');
  }else{
    if (!c.mqttUrl.startsWith('mqtts://')) errors.push('MQTT_URL moet mqtts gebruiken');
    if (!c.tlsCert || !c.tlsKey) errors.push('MQTT TLS-certificaat/sleutel ontbreken');
  }
  if (!c.databaseUrl) errors.push('Extern PostgreSQL ontbreekt');
  if (!c.explicitSecrets) errors.push('Expliciete secrets van minimaal 32 tekens ontbreken');
  if (c.enableSimulator) errors.push('Simulator moet uit in productie');
  return errors;
}
export async function loadConfig(overrides = {}) {
  const env = process.env;
  const serverless=overrides.serverless??env.VERCEL==='1';
  const dataDir = path.resolve(overrides.dataDir || env.DATA_DIR || './data');
  let local = {};
  if(!serverless){
  await mkdir(dataDir, { recursive: true });
  try { local = JSON.parse(await readFile(path.join(dataDir, 'local-secrets.json'), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (!local.session) {
    local = { session: secret(), download: secret(), worker: secret() };
    await writeFile(path.join(dataDir, 'local-secrets.json'), JSON.stringify(local), { mode: 0o600, flag: 'wx' });
  }
  }
  const config = {
    production: env.NODE_ENV === 'production', dataDir,serverless,
    transport:env.TRANSPORT||(serverless?'https-poll':'mqtt'),initializeDatabase:!serverless,
    pilotMode:env.PILOT_MODE==='true',inviteRequired:serverless||env.REQUIRE_INVITE==='true',
    supabaseUrl:env.SUPABASE_URL,supabaseSecretKey:env.SUPABASE_SECRET_KEY||env.SUPABASE_SERVICE_ROLE_KEY,storageBucket:env.SUPABASE_STORAGE_BUCKET||'postfax-private',
    host: env.HOST || '127.0.0.1', port: Number(env.PORT || 3100),
    publicUrl: (env.PUBLIC_URL || (serverless&&(env.VERCEL_PROJECT_PRODUCTION_URL||env.VERCEL_URL)?`https://${env.VERCEL_PROJECT_PRODUCTION_URL||env.VERCEL_URL}`:'http://127.0.0.1:3100')).replace(/\/$/, ''),
    mqttHost: env.MQTT_HOST || '127.0.0.1', mqttPort: Number(env.MQTT_PORT || 1883),
    mqttUrl: env.MQTT_URL || 'mqtt://127.0.0.1:1883',
    tlsCert: env.MQTT_TLS_CERT, tlsKey: env.MQTT_TLS_KEY,
    ...databaseConfigFromEnv(env),
    sessionSecret: env.SESSION_SECRET || local.session,
    downloadSecret: env.DOWNLOAD_SECRET || local.download,
    workerSecret: env.WORKER_SECRET || local.worker,
    explicitSecrets: ['SESSION_SECRET','DOWNLOAD_SECRET','WORKER_SECRET'].every(k => (env[k] || '').length >= 32),
    adminUsernames: (env.ADMIN_USERNAMES || '').split(',').filter(Boolean),
    // Friends edition: every signed-in account can open the admin portal unless restricted.
    everyoneAdmin: env.ADMIN_MODE !== 'restricted',
    pollMs: Number(env.DEVICE_POLL_MS || 15000),
    allowEnrollment: env.ALLOW_ENROLLMENT !== 'false',
    enrollmentAllowlist: (env.ENROLLMENT_ALLOWLIST || '').split(',').map(value=>value.trim()).filter(Boolean),
    enableSimulator: env.ENABLE_SIMULATOR !== 'false' && env.NODE_ENV !== 'production',
    dailyMessageLimit: Number(env.DAILY_MESSAGE_LIMIT || 30), dailyPaperMm: Number(env.DAILY_PAPER_MM || 10000),
    gates: { firmwareContract: env.FIRMWARE_CONTRACT_VERIFIED === 'true', embeddedCa: env.DEVICE_TLS_VERIFIED === 'true', https: env.HTTPS_TLS_VERIFIED === 'true', invalidCertificateRejected: env.INVALID_CERT_REJECTION_VERIFIED === 'true', hostnameAndTime: env.HOSTNAME_TIME_VERIFIED === 'true' },
    tlsEvidence: env.TLS_TEST_EVIDENCE,
    ...overrides,
  };
  new URL(config.publicUrl);
  config.publicMqttUrl=env.MQTT_PUBLIC_URL||`${config.tlsCert?'mqtts':'mqtt'}://${new URL(config.publicUrl).hostname}:${config.mqttPort}`;
  const problems = productionProblems(config);
  const blockers=config.serverless?problems.filter(problem=>!problem.startsWith('PUBLIC_URL')&&!problem.startsWith('MQTT')):problems;
  if (config.production && blockers.length) throw new Error(`Productiestart geblokkeerd: ${blockers.join('; ')}`);
  return config;
}
