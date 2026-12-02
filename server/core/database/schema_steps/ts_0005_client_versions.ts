/** Last accepted version declaration per client installation. */
import type { SchemaStepBody } from './contracts.ts';
export const client_versions_step: SchemaStepBody = {
  revision: 'ts_0005_client_versions',
  apply(tx) {
    tx.run(
      'CREATE TABLE client_versions (kind TEXT NOT NULL,device_id TEXT NOT NULL,identity_json TEXT NOT NULL,last_seen_at INTEGER NOT NULL,PRIMARY KEY(kind,device_id))',
    );
  },
};
