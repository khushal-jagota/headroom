import { parentPort, workerData } from 'node:worker_threads';
import { createReadAccess } from '../core/database/index.ts';
import type { WorkActivityJob } from './contracts.ts';
import { read_work_activity } from './work_activity.ts';

const job: WorkActivityJob = workerData;
const reader = createReadAccess(job.path);
let report: ReturnType<typeof read_work_activity>;
try {
  report = reader.read((sql) => read_work_activity(sql, job));
} finally {
  reader.close();
}
parentPort!.postMessage(report);
