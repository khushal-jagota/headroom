import { readFile } from 'node:fs/promises';
import { NOTIFICATION_DESTINATIONS } from './logic/destinations.ts';

// Include the sender's destinations in the installed worker, even when Panels is offline.
export async function service_worker_script(): Promise<string> {
  const script = await readFile(new URL('./service-worker.js', import.meta.url), 'utf8');
  return `"use strict";\nconst destinations = ${JSON.stringify(NOTIFICATION_DESTINATIONS)};\n${script}`;
}
