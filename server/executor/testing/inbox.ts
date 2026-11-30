/** Continuation of the staged-file proof through canonical publication and receipts. */
import { readFileSync, readdirSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { createDatabase } from '../../core/database/index.ts';
import { PlannerError } from '../../core/contracts.ts';
import { InboxStore, MissingFiles } from '../data/inbox.ts';
import { FileStaging } from '../home_files.ts';
import { decode_value, parse_identity, ExecutorValidationError } from '../protocol.ts';
import type { WireValue } from '../contracts.ts';
const spec = JSON.parse(readFileSync(0, 'utf8')) as unknown as {
  path: string;
  identity: WireValue<'ExecutorIdentity'>;
  envelope: WireValue<'QueuedEnvelope'>;
  missing: WireValue<'FileManifest'>;
  forbidden: WireValue<'FileManifest'>;
  other_identity: WireValue<'ExecutorIdentity'>;
  owner_cases: {
    machine: string;
    identity: WireValue<'ExecutorIdentity'>;
    envelope: WireValue<'QueuedEnvelope'>;
    write: boolean;
  }[];
};
const database = createDatabase(spec.path),
  store = new InboxStore(database, new FileStaging(spec.path));
// This store comparison starts after ingress admission; retain shape validation.
const identity = parse_identity(spec.identity, { check_versions: false }),
  envelope = decode_value(spec.envelope, 'QueuedEnvelope');
try {
  const published = await store.publish_file_dependencies(envelope, identity);
  try {
    // JSON object order cannot change the manifest that publication admitted.
    const reordered = {
      ...envelope,
      file_dependencies: (envelope.file_dependencies ?? []).map((manifest) =>
        Object.fromEntries(Object.entries(manifest).reverse()),
      ),
    };
    const results: unknown[] = [];
    const accepted = store.accept(
      decode_value(reordered, 'QueuedEnvelope'),
      (tx) => {
        tx.run('UPDATE executor_child_assignments SET created_at_ms=2');
        return { saved: true };
      },
      101,
      { identity, published },
    );
    results.push(accepted);
    const no_replay = (): never => {
      throw new Error('replay ran its writer');
    };
    results.push(store.accept(envelope, no_replay, 102, { identity }));
    results.push(
      store.accept({ ...envelope, sequence: 1, submission_id: 'older' }, no_replay, 103, {
        identity,
      }),
    );
    try {
      store.accept({ ...envelope, submission_id: 'conflict' }, no_replay, 104, { identity });
    } catch (error) {
      if (!(error instanceof PlannerError)) throw error;
      results.push(error.toPayload());
    }
    results.push(
      store.accept(
        { ...envelope, sequence: 3, submission_id: 'refused' },
        (tx) => {
          tx.run('UPDATE executor_child_assignments SET created_at_ms=3');
          throw new ExecutorValidationError('domain refused');
        },
        105,
        { identity, published },
      ),
    );
    try {
      await store.publish_file_dependencies(
        { ...envelope, sequence: 4, submission_id: 'missing', file_dependencies: [spec.missing] },
        identity,
      );
    } catch (error) {
      if (!(error instanceof MissingFiles)) throw error;
      results.push({ missing: error.manifests });
    }
    for (const item of spec.owner_cases) {
      const owner = new InboxStore(database, new FileStaging(spec.path, item.machine));
      const before = database.read((sql) => sql.all('SELECT * FROM machine_inbox_positions'));
      try {
        results.push(
          owner.accept(
            decode_value(item.envelope, 'QueuedEnvelope'),
            item.write ? () => ({ machine: item.machine }) : no_replay,
            107,
            {
              identity: parse_identity(item.identity, { check_versions: false }),
              check_files: false,
            },
          ),
        );
      } catch (error) {
        if (!(error instanceof PlannerError)) throw error;
        results.push(error.toPayload());
      }
      if (!item.write) {
        const after = database.read((sql) => sql.all('SELECT * FROM machine_inbox_positions'));
        if (JSON.stringify(after) !== JSON.stringify(before))
          throw new Error('Refusal changed receipts');
      }
    }
    const forbidden_staged = await store.staged_file(spec.forbidden);
    writeFileSync(forbidden_staged, 'payload-0');
    try {
      await store.publish_file_dependencies(
        { ...envelope, sequence: 4, file_dependencies: [spec.forbidden] },
        parse_identity(spec.other_identity, { check_versions: false }),
      );
    } catch (error) {
      if (!(error instanceof PlannerError)) throw error;
      results.push(error.toPayload());
    }
    if (
      readFileSync(forbidden_staged, 'utf8') !== 'payload-0' ||
      existsSync(await store.file_target(spec.forbidden))
    )
      throw new Error('Foreign sender published a file');
    unlinkSync(forbidden_staged);
    const root = dirname(spec.path),
      files_root = join(root, 'files'),
      files: Record<string, string> = {};
    function walk(path: string): void {
      for (const entry of readdirSync(path, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        const location = join(path, entry.name);
        if (entry.isDirectory()) walk(location);
        else files[relative(files_root, location)] = readFileSync(location, 'utf8');
      }
    }
    walk(files_root);
    process.stdout.write(
      JSON.stringify(
        database.read((sql) => ({
          results,
          positions: sql.all(
            'SELECT sender_id,conversation_id,sequence,submission_id,disposition,result_json,machine_id FROM machine_inbox_positions ORDER BY sender_id,conversation_id',
          ),
          assignments: sql.all(
            'SELECT * FROM executor_child_assignments ORDER BY executor_incarnation,child_id',
          ),
          files,
          staged: readdirSync(join(root, 'executor-uploads')).sort(),
        })),
      ),
    );
  } finally {
    await published.close();
  }
} finally {
  database.close();
}
