// Time, on a STOPPED copy, the attention work that a start runs only when dispatch is on, with a
// release's own code. A rehearsal copy runs with dispatch off, so its start skips this work.
//   1. reconcile_attention, as the start runs it (server/core/server_services.ts). The first run after
//      ts_0021 stores a checkpoint for each conversation.
//   2. reconcile_attention again: what every later start costs.
//   3. The background check (server/lifecycle/background.ts): each conversation's kept attention
//      against a full replay. A difference is what writes "Kept attention differed" on a real start.
// Usage: <app>/node/bin/node attention_timing.ts <app>/server COPY_DB OUT_JSON
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
const [server, path, out] = process.argv.slice(2) as [string, string, string];
if (path.startsWith('/home/vps/Deployments/Panels/current/')) throw new Error('never the live database');
const load = (file: string) => import(pathToFileURL(`${server}/${file}`).href);
const { createDatabase } = await load('core/database/index.ts');
const { reconcile_attention } = await load('notifications/data.ts');
const { kept_attention_matches_replay } = await load('notifications/attention.ts');
const database = createDatabase(path);
const checkpoints = (): number =>
  database.read((sql: any) => sql.get('SELECT count(*) AS n FROM conversation_attention_checkpoints').n);
const timed = (run: () => void): number => {
  const started = performance.now();
  run();
  return (performance.now() - started) / 1000;
};
const result: Record<string, unknown> = { checkpoints_before: checkpoints() };
result.first_reconcile_seconds = timed(() => database.write(reconcile_attention));
result.checkpoints_after_first = checkpoints();
result.second_reconcile_seconds = timed(() => database.write(reconcile_attention));
const ids: string[] = database
  .read((sql: any) => sql.all('SELECT conversation_id FROM conversations ORDER BY conversation_id'))
  .map((row: { conversation_id: string }) => row.conversation_id);
const differed: string[] = [];
result.kept_check_seconds = timed(() => {
  for (const id of ids) if (!database.read((sql: any) => kept_attention_matches_replay(sql, id))) differed.push(id);
});
result.conversations_checked = ids.length;
result.kept_attention_differed = differed;
database.close();
writeFileSync(out, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
