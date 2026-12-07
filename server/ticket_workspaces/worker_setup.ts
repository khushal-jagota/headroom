/**
 * A Ticket's Worker setup: the phase between a start and a running Worker, while a machine
 * prepares the Ticket workspace and launches the agent. The machine that does the work
 * declares it. An open setup is exactly a present `ticket_worker_setups` row. Its writers are in
 * `tickets/data/worker_setups.ts`, behind `apply()`.
 */
import type { ReadSql } from '../core/database/contracts.ts';

export const WORKER_SETUP_STEPS = ['preparing_workspace', 'starting_worker'] as const;
export type WorkerSetupStep = (typeof WORKER_SETUP_STEPS)[number];
export interface WorkerSetup {
  readonly step: WorkerSetupStep;
  /** Unix seconds when this setup began. A later step keeps it. */
  readonly began_at: number;
  readonly machine_id: string;
}
/**
 * Restart Worker refuses a setup younger than this. Nothing bounds a clone, and another
 * machine that hangs or disappears mid-start never settles its start command, so an older
 * setup no longer proves a live Worker. A slow first clone took 2 min 19 s.
 */
export const WORKER_SETUP_RESTART_REFUSAL_SECONDS = 15 * 60;

export function read_worker_setup(sql: ReadSql, ticket_id: string): WorkerSetup | null {
  return (
    sql.get<WorkerSetup>(
      'SELECT step,began_at,machine_id FROM ticket_worker_setups WHERE ticket_id=?',
      [ticket_id],
    ) ?? null
  );
}

/** "Still setting up since 2026-11-19 02:44:47 UTC" */
export function still_setting_up(setup: WorkerSetup): string {
  const since = new Date(setup.began_at * 1000).toISOString().replace('T', ' ').slice(0, 19);
  return `Still setting up since ${since} UTC`;
}
