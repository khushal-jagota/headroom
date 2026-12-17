import type { SchemaStepBody } from './contracts.ts';

// Pin only the public verification key. The executor never exports its private key.
export const simulator_keys_step: SchemaStepBody = {
  revision: 'ts_20261224_simulator_keys',
  apply(tx) {
    tx.run('ALTER TABLE executor_incarnations ADD COLUMN simulator_public_key TEXT');
  },
};
