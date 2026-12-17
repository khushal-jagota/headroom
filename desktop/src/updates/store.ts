import { createHash } from 'node:crypto';
import { readJson, removeJson, writeJson } from '../stored_json';
import type { ConfirmedUpdate, UpdateStore } from './contracts';

function file(address: string | null): string {
  const key = createHash('sha256').update(address ?? '').digest('hex');
  return `confirmed-update-${key}.json`;
}

export const updateStore: UpdateStore = {
  load(address) {
    const record = readJson<ConfirmedUpdate>(file(address));
    return record?.version === 1 && record.address === address ? record : null;
  },
  save: record => writeJson(file(record.address), record),
  clear: address => removeJson(file(address)),
};
