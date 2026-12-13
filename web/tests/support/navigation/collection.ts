import type { SnapshotResponse, BatchEnvelope } from '../../../src/lib/navigation/contracts';
import type { NavigationPublication } from '../../../src/lib/navigation/publication';
import { recordKey } from '../../../src/lib/navigation/identity';
import { decide_ticket_presentation } from '../../../../server/tickets/logic/status_presentation';

/** The server sends each Ticket with its decision. This stands in for that read, with the real rule. */
function withServerDecision(records: NavigationPublication['records']): NavigationPublication['records'] {
  const attention = new Map(records.flatMap(record => record.kind === 'conversation'
    ? [[record.id, (record.value.attention?.current ?? null) as unknown as Record<string, unknown> | null] as const] : []));
  const settledManagers = new Set(records.flatMap(record =>
    record.kind === 'manager' && record.value.settled ? [record.id] : []));
  return records.map(record => record.kind === 'ticket'
    ? { ...record, value: { ...record.value, ...decide_ticket_presentation(record.value as unknown as Record<string, unknown>,
      record.value.conversation_id ? attention.get(record.value.conversation_id) ?? null : null,
      record.value.manager_id !== null && settledManagers.has(record.value.manager_id)) } } as typeof record
    : record);
}

/** Publish synthetic facts for tests of active consumer projections. */
export function createNavigationCollection() {
  let publication: NavigationPublication | null = null;
  let publicationId = 0;
  const listeners = new Set<(publication: NavigationPublication) => void>();
  return {
    publishSnapshot(response: SnapshotResponse, admissionToken: string): void {
      const { records, ...continuity } = response.snapshot;
      publication = { publicationId: ++publicationId, admissionToken, continuity,
        cursor: response.cursor, mode: response.mode, authority: response.authority, records: withServerDecision(records) };
      for (const listener of listeners) listener(publication);
    },
    publishBatch(envelope: BatchEnvelope, cursor: string, admissionToken: string): void {
      if (!publication) throw new Error('Test snapshot must precede a batch');
      const records = new Map(publication.records.map(record => [recordKey(record), record]));
      for (const record of envelope.batch.deletes) records.delete(recordKey(record));
      for (const record of envelope.batch.upserts) records.set(recordKey(record), record);
      const { upserts: _, deletes: __, base_revision: ___, ...continuity } = envelope.batch;
      publication = { publicationId: ++publicationId, admissionToken, continuity,
        cursor, mode: 'current', authority: envelope.authority, records: withServerDecision([...records.values()]) };
      for (const listener of listeners) listener(publication);
    },
    getPublication: () => publication,
    subscribe(listener: (publication: NavigationPublication) => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    destroy(): void { publication = null; listeners.clear(); },
  };
}
