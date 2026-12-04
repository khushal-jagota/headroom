import type { LaunchConfiguration } from '../drivers/core/launch_configuration.ts';
import type { ManagedSkill } from '../skills/contracts.ts';
import type { WorkerTypeManifest } from '../worker_types/contracts.ts';
export type ManagedWorkerLaunchDefaults = LaunchConfiguration;
export interface ManagedWorkerSettings {
  worker_type: string;
  specialist_skill: ManagedSkill;
  launch_defaults: ManagedWorkerLaunchDefaults;
  candidate_specialist_skill?: ManagedSkill;
}
export interface ManagedChiefSettings {
  employee_id: string;
  label: string;
  recap: string;
  recap_updated_at: number | null;
  /** When a fresh recap was asked for and none has been written since. */
  recap_requested_at: number | null;
  /** The machine the Chief runs on now. */
  machine_id: string;
  skill: ManagedSkill;
  launch_defaults: ManagedWorkerLaunchDefaults;
}
export interface WorkerManagementSummary {
  worker_type: string;
  label: string;
  specialist_skill_name: string;
  launch_defaults: ManagedWorkerLaunchDefaults;
}
export interface WorkerManagementDetail {
  manifest: WorkerTypeManifest;
  settings: ManagedWorkerSettings;
}
