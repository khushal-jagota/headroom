import { createHash } from 'node:crypto';
import { readJson, removeJson, writeJson } from '../stored_json';
import type { ConfirmedUpdate, UpdateStore } from './contracts';
import { desktopRelease } from './logic';

function file(address: string | null): string {
  const key = createHash('sha256').update(address ?? '').digest('hex');
  return `confirmed-update-${key}.json`;
}

function handledFile(address: string): string {
  return `handled-update-${createHash('sha256').update(address).digest('hex')}.json`;
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function valid(record: ConfirmedUpdate): boolean {
  const { step, server, failure, retryStep, macTarget } = record;
  if (!Number.isSafeInteger(record.savedAt) || !['server', 'machines', 'mac'].includes(step)) return false;
  if (macTarget !== null && (step !== 'mac' || !text(macTarget) ||
    !desktopRelease(`desktop-v${macTarget}`, false, false))) return false;
  if (retryStep !== null && !['server', 'machines', 'mac', 'status'].includes(retryStep)) return false;
  if (failure !== null && (failure?.phase !== 'failed' || !text(failure.detail) ||
    typeof failure.restored !== 'boolean' || failure.mac !== (step === 'mac') || failure.retry !== (retryStep !== null))) return false;
  if (server === null) return step === 'mac' && (retryStep === null || retryStep === 'mac');
  return text(record.address) && text(server?.from) && text(server.to) &&
    (server.priorAttempt === null || text(server.priorAttempt)) &&
    (server.receipt === null ? step === 'server' : text(server.receipt)) &&
    (server.deadline === null || (text(server.deadline) && Number.isFinite(Date.parse(server.deadline)))) &&
    (server.minimumBridge === undefined || (Number.isSafeInteger(server.minimumBridge) && server.minimumBridge >= 0)) &&
    (server.expiresAt === undefined || (text(server.expiresAt) && Number.isFinite(Date.parse(server.expiresAt)))) &&
    Array.isArray(server.machines) && server.machines.every(row =>
      text(row?.machine_id) && (row.target_build_id === null || text(row.target_build_id)));
}

export const updateStore: UpdateStore = {
  load(address) {
    const record = readJson<ConfirmedUpdate>(file(address));
    return record?.version === 1 && record.address === address && valid(record) ? record : null;
  },
  save: record => writeJson(file(record.address), record),
  clear: address => removeJson(file(address)),
  handled(address) {
    const record = readJson<{ address?: unknown; attemptId?: unknown }>(handledFile(address));
    return record?.address === address && text(record.attemptId) ? record.attemptId : null;
  },
  markHandled: (address, attemptId) => writeJson(handledFile(address), { address, attemptId }),
};
