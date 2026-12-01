// Run one schema step's apply() again on a COPY database inside a transaction, count changed rows, roll back.
// Usage: node rerun_step.mjs RELEASE_DIR DB STEP_FILE EXPORT_NAME
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const [rel, db, file, name] = process.argv.slice(2);
if (db.startsWith('/home/vps/Deployments/')) throw new Error('copy only');
const Database = createRequire(rel + '/server/package.json')('better-sqlite3');
const step = (await import(pathToFileURL(`${rel}/server/core/database/schema_steps/${file}`).href))[name];
const d = new Database(db); d.pragma('busy_timeout = 10000');
let changes = 0;
d.exec('BEGIN IMMEDIATE');
try { step.apply({ run: (sql, args = []) => { changes += d.prepare(sql).run(...args).changes; } }); }
finally { d.exec('ROLLBACK'); d.close(); }
console.log(JSON.stringify({ step: step.revision, changes_on_second_run: changes }));
