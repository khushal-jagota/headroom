/** The writer guard: only the Ticket core writes to a Ticket table, and only through `apply()`.
 *
 * The Ticket tables are the `tickets` and `ticket_*` tables of the application schema, and the
 * `api_operations` store. The first scan reads every production `.ts` file under `server/` and
 * finds each INSERT, REPLACE, UPDATE or DELETE statement that names one of them. The core is
 * `tickets/core/` (the door) and `tickets/data/` (its writers). The named exceptions are records
 * of other systems keyed by Ticket that no Ticket rule reads. Tests and test support are not
 * production code. Schema steps run once, before the server starts.
 *
 * The second scan holds the door shut: outside the core, production code imports only read
 * functions from `tickets/data/`. Every change goes through `apply()` in `tickets/core/apply.ts`.
 * A statement that builds its table name at run time escapes the first scan. */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const CORE = /^tickets\/(core|data)\//;
const NAMED_EXCEPTIONS: Record<string, string[]> = {
  'files/catalog/links.ts': ['ticket_artifact_link_dirty', 'ticket_artifact_links'],
  'ticket_workspaces/data.ts': [
    'ticket_workspace_conversations',
    'ticket_workspace_deletions',
    'ticket_workspace_fields',
  ],
};
/** What production code outside the core may import from `tickets/data/`. */
const DATA_READS = new Set([
  'LIVE_BLOCKER_PREDICATE',
  'StepOpenerOutcome',
  'TicketIntegrityAuditFailure',
  'TICKET_PROJECT_ID',
  'TICKET_STORED_COLUMNS',
  'TicketImage',
  'audit_ticket_registry_integrity',
  'blocked_ticket_ids',
  'blocker_summary',
  'current_send_back',
  'decision_notes',
  'employee_configuration_editable',
  'employee_launch_configuration',
  'expected_open_attempt',
  'has_undelivered_notes',
  'is_paired_stage',
  'load_ticket_for_write',
  'may_start_turn',
  'opener_carries_send_back',
  'opener_outcome_from_ledger',
  'read_open_attempt',
  'read_resume_attempt',
  'read_ticket',
  'read_ticket_by_conversation_id',
  'receipt_sender_message_id',
  'refuse_message_the_ticket_would_drop',
  'requested_ticket_launch_configuration',
  'resolve_ticket_creation_context',
  'resolve_ticket_draft_context',
  'resume_reason',
  'ticket_record_sha256',
  'ticket_run_choice',
  'unresolved_notes',
  'would_create_active_ticket_block_cycle',
]);

const server_root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const skipped_folders = new Set(['node_modules', 'tests', 'testing']);

function ticket_tables(): string[] {
  const schema = JSON.parse(
    readFileSync(join(server_root, 'core/database/application_schema.json'), 'utf8'),
  ) as { statements: string[] };
  return schema.statements
    .map((statement) => /^CREATE TABLE "?(\w+)/.exec(statement)?.[1])
    .filter((name): name is string => !!name && /^(tickets|ticket_\w+|api_operations)$/.test(name))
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

test('only the Ticket core and the named exceptions write to a Ticket table', () => {
  expect(ticket_tables()).toContain('tickets');
  const outside = Object.fromEntries(
    Object.entries(ticket_writers()).filter(([file]) => !CORE.test(file)),
  );
  expect(outside).toEqual(NAMED_EXCEPTIONS);
});

/** Names that a production file outside the core takes from `tickets/data/`. */
function data_imports(): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const path of production_files(server_root)) {
    const file = relative(server_root, path);
    if (CORE.test(file) || file.startsWith('core/database/schema_steps/')) continue;
    const text = readFileSync(path, 'utf8');
    const names = new Set<string>();
    for (const match of text.matchAll(
      /import\s+(?:type\s+)?(\{[^}]*\}|\*\s+as\s+(\w+))\s+from\s+'([^']+)'/g,
    )) {
      const target = join(dirname(path), match[3]!);
      if (!CORE.test(relative(server_root, target)) || !/tickets\/data\//.test(target)) continue;
      if (match[2])
        for (const use of text.matchAll(new RegExp(`\\b${match[2]}\\.(\\w+)`, 'g')))
          names.add(use[1]!);
      else
        for (const name of match[1]!.slice(1, -1).split(','))
          if (name.trim())
            names.add(
              name
                .trim()
                .replace(/^type\s+/, '')
                .split(/\s+as\s+/)[0]!,
            );
    }
    const writes = [...names].filter((name) => name !== 'ts' && !DATA_READS.has(name)).sort();
    if (writes.length) found[file] = writes;
  }
  return found;
}

test('outside the core, production code changes a Ticket only through apply()', () => {
  expect(data_imports()).toEqual({});
});
