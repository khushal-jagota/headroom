/** The writer guard: only the files in the allow list write to a Ticket table.
 *
 * The Ticket tables are the `tickets` and `ticket_*` tables of the application schema. The scan
 * reads every production `.ts` file under `server/` and finds each INSERT, REPLACE, UPDATE or
 * DELETE statement that names one of them. Tests and test support are not production code.
 * Schema steps are not domain writers: they run once, before the server starts.
 *
 * The allow list is today's writers. The central-door Ticket shrinks it to the Ticket core.
 * A new writer must join the list on purpose, and a file that stops writing must leave it.
 * A statement that builds its table name at run time escapes this scan. */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const ALLOWED_WRITERS: Record<string, string[]> = {
  'core/ticket_blocks.ts': ['ticket_blocks', 'tickets'],
  'files/catalog/links.ts': ['ticket_artifact_link_dirty', 'ticket_artifact_links'],
  'managers/data.ts': ['tickets'],
  'runtime/worker_step_readiness_loop.ts': ['ticket_decision_messages'],
  'ticket_workspaces/data.ts': ['ticket_workspace_conversations', 'ticket_workspace_lifecycle'],
  'ticket_workspaces/worker_setup.ts': ['ticket_worker_setups'],
  'tickets/data/index.ts': [
    'ticket_blocks',
    'ticket_conversations',
    'ticket_paired_stage_openers',
    'tickets',
  ],
  'tickets/data/worker_step.ts': [
    'ticket_decision_messages',
    'ticket_paired_stage_openers',
    'tickets',
  ],
  'tickets/decision_messages.ts': ['ticket_decision_messages'],
  'tickets/decision_operations.ts': ['ticket_decision_operations'],
  'work_moves/data.ts': ['tickets'],
};

const server_root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const skipped_folders = new Set(['node_modules', 'tests', 'testing']);

function ticket_tables(): string[] {
  const schema = JSON.parse(
    readFileSync(join(server_root, 'core/database/application_schema.json'), 'utf8'),
  ) as { statements: string[] };
  return schema.statements
    .map((statement) => /^CREATE TABLE "?(\w+)/.exec(statement)?.[1])
    .filter((name): name is string => !!name && /^(tickets|ticket_\w+)$/.test(name))
    .sort();
}

function production_files(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return skipped_folders.has(entry.name) ? [] : production_files(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

function ticket_writers(): Record<string, string[]> {
  const tables = ticket_tables();
  const write = new RegExp(
    String.raw`\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+["\x60]?(${tables.join('|')})\b`,
    'gi',
  );
  const writers: Record<string, string[]> = {};
  for (const path of production_files(server_root)) {
    const file = relative(server_root, path);
    if (file.startsWith('core/database/schema_steps/')) continue;
    const written = new Set<string>();
    for (const match of readFileSync(path, 'utf8').matchAll(write))
      written.add(match[1]!.toLowerCase());
    if (written.size) writers[file] = [...written].sort();
  }
  return writers;
}

test('only the allowed files write to a Ticket table', () => {
  expect(ticket_tables()).toContain('tickets');
  expect(ticket_writers()).toEqual(ALLOWED_WRITERS);
});
