import {databaseConfigFromEnv} from '../src/database-config.js';
import {openDatabase} from '../src/db.js';

let db;
try {
  const config = databaseConfigFromEnv();
  if (!config.databaseUrl) throw new Error('Geen externe database ingesteld.');
  db = await openDatabase(config);
  const result = await db.one('SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema=$1', [db.schema]);
  console.log(JSON.stringify({initialized: true, schema: db.schema, tables: result.count}));
} catch (error) {
  console.error(`Database-initialisatie mislukt (${error.code || 'CONFIGURATION_OR_CONNECTION_ERROR'}). Geen credentials weergegeven.`);
  process.exitCode = 1;
} finally { if (db) await db.close(); }
