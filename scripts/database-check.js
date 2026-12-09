import pg from 'pg';
import {databaseConfigFromEnv, postgresSettings} from '../src/database-config.js';

let pool;
try {
  const {schema, poolOptions, supabase} = postgresSettings(databaseConfigFromEnv());
  if (!poolOptions) throw new Error('Stel DATABASE_URL of de SUPABASE_DB_PASSWORD-instellingen in.');
  pool = new pg.Pool({...poolOptions, max: 1});
  const connection = await pool.connect();
  try {
    const result = await connection.query('SELECT to_regnamespace($1) IS NOT NULL AS schema_exists', [schema]);
    const socket = connection.connection.stream;
    let browserRoles;
    if (supabase && result.rows[0].schema_exists) {
      const permissions = await connection.query("SELECT rolname, has_schema_privilege(oid,$1,'USAGE') AS access FROM pg_roles WHERE rolname IN ('anon','authenticated')", [schema]);
      browserRoles = Object.fromEntries(permissions.rows.map(role => [role.rolname, role.access]));
    }
    console.log(JSON.stringify({connected: true, tls: socket.encrypted === true, certificateVerified: socket.authorized === true, schema, schemaExists: result.rows[0].schema_exists, browserRolesCanAccess: browserRoles}));
  } finally { connection.release(); }
  console.log('Alleen verbinding gecontroleerd; geen schema, accounts of printerdata gewijzigd.');
} catch (error) {
  // Connection errors can contain credentials. Only emit a safe error code.
  console.error(`Databasecontrole mislukt (${error.code || 'CONFIGURATION_OR_CONNECTION_ERROR'}). Controleer de database-instellingen en het TLS-rootcertificaat.`);
  process.exitCode = 1;
} finally { if (pool) await pool.end(); }
