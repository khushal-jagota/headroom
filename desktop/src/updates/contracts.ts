import type { MachineUpdateState, UpdateAttemptView, UpdateStatusView } from '../../../server/environments/updates/view_contracts';

export type DesktopServerStatus = Omit<UpdateStatusView, 'card'> & { card?: UpdateStatusView['card'] };

export interface VerifiedDesktopUpdate {
  file: string;
  folder: string;
  version: string;
  sha512: string;
  bridgeVersion: number;
}

export type DesktopUpdateView =
  | { phase: 'offer'; status: DesktopServerStatus | null; withServer: boolean }
  | { phase: 'running' | 'late'; status: DesktopServerStatus | null; step: 'mac' | 'server' | 'machines' }
  | { phase: 'failed'; status: DesktopServerStatus | null; detail: string; restored: boolean; retry: boolean }
  | { phase: 'unavailable'; status: null };

export interface DesktopUpdateRun {
  view(): DesktopUpdateView;
  loadOffer(): Promise<void>;
  confirm(): void;
  retry(): void;
  dismiss(): boolean;
  current(): boolean;
  stop(): void;
}

export class UpdateConnectionError extends Error {}

export interface DesktopUpdateServer {
  status(signal: AbortSignal): Promise<DesktopServerStatus>;
  install(status: DesktopServerStatus, signal: AbortSignal): Promise<UpdateAttemptView>;
  retry(attempt: UpdateAttemptView, signal: AbortSignal): Promise<UpdateAttemptView>;
  retryMachine(machine: MachineUpdateState, signal: AbortSignal): Promise<void>;
}

/** The main process owns this interface. It is never exposed through the preload. */
export interface ShellUpdates {
  windowChanged(): void;
  serverChanged(): void;
  requireBridgeVersion(required: number): Promise<boolean>;
  /** A verified update is ready, so the app menu can offer Restart to Update. */
  readyToInstall(): boolean;
  restartToUpdate(): void;
  available(): boolean;
  prepareForUpdate(requiredBridge?: number): Promise<void>;
  installForUpdate(requiredBridge?: number): Promise<void>;
  interceptQuit(): boolean;
  stop(): void;
}

export interface DesktopRelease {
  tag: string;
  version: readonly [number, number, number];
}

export interface UpdateLifecycle {
  downloaded: boolean;
  noWindowSince: number | null;
}

export interface InstallClock {
  now(): number;
  schedule(callback: () => void, delay: number): unknown;
  cancel(timer: unknown): void;
}
export interface WindowlessInstall {
  windowChanged(): void;
  downloadPending(): void;
  downloaded(): void;
  stop(): void;
}
