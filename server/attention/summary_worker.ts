/** A single report owns a read-only snapshot. Its history and sort stay off the HTTP thread. */
import { parentPort, workerData } from 'node:worker_threads';
import { PlannerError } from '../core/contracts.ts';
import { createReadAccess } from '../core/database/index.ts';
import { read_summary } from './actions.ts';
import type { SummaryJob, SummaryResult } from './contracts.ts';

const { path, input, now }: SummaryJob = workerData;
const reader = createReadAccess(path);
let result: SummaryResult;
try {
  result = { report: reader.read((sql) => read_summary(sql, input, now)) };
} catch (error) {
  if (!(error instanceof PlannerError)) throw error;
  result = { error: { code: error.code, message: error.message, detail: error.detail } };
} finally {
  reader.close();
}
parentPort!.postMessage(result);
