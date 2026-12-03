/** Saved provider observations belong to their execution machine. */
import type { SchemaStepBody } from './contracts.ts';
export const machine_backend_state_step: SchemaStepBody = {
  revision: 'ts_0007_machine_backend_state',
  apply(tx) {
    tx.run(
      'CREATE TABLE machine_backend_state (machine_id TEXT NOT NULL REFERENCES machines(machine_id), backend_key TEXT NOT NULL, capabilities_json TEXT, usage_json TEXT, PRIMARY KEY(machine_id,backend_key))',
    );
  },
};
