import type { MachineUpdateState, UpdateAttemptView, UpdateStatusView } from '../../../server/environments/updates/view_contracts';

export type DesktopServerStatus = Omit<UpdateStatusView, 'card'> & { card?: UpdateStatusView['card'] };

export interface VerifiedDesktopUpdate {
  file: string;
  folder: string;
  version: string;
  sha512: string;
  bridgeVersion: number;
}

export type MacUpdateOffer = 'available' | 'current' | 'check_failed';

export type DesktopUpdateView =
  | {
    phase: 'offer'; status: DesktopServerStatus | null; withServer: boolean; mac: MacUpdateOffer; warning: string | null;
    /** The server part tries the failed server update again instead of installing an offer. */
    serverRetry: boolean;
  }
  | { phase: 'check_issue'; status: DesktopServerStatus | null; detail: string; retry: boolean }
  | {
    phase: 'running' | 'late'; status: DesktopServerStatus | null; step: 'mac' | 'server' | 'machines';
    /** When the owner pressed Update or Try again. The take-over counts from here. */
    startedAt: number;
    /** False while the server does not answer, and after a relaunch until it first answers. */
    serverAnswers: boolean;
  }
  | { phase: 'failed'; status: DesktopServerStatus | null; detail: string; restored: boolean; retry: boolean; mac: boolean }
  | { phase: 'done'; status: DesktopServerStatus | null }
  | { phase: 'unavailable'; status: null };

export type UpdateStep = Extract<DesktopUpdateView, { phase: 'running' | 'late' }>['step'];

export interface ConfirmedUpdate {
  version: 1;
  savedAt: number;
  address: string | null;
  server: {
    from: string;
    to: string;
    priorAttempt: string | null;
    receipt: string | null;
    deadline: string | null;
    machines: Pick<MachineUpdateState, 'machine_id' | 'target_build_id'>[];
    minimumBridge?: number;
    /** A run taken from the server's record of a confirmation lasts until the confirmation expires,
     *  which can be after the server's own deadline. */
    expiresAt?: string;
  } | null;
  step: UpdateStep;
  macTarget: string | null;
  failure: Omit<Extract<DesktopUpdateView, { phase: 'failed' }>, 'status'> | null;
  retryStep: UpdateStep | 'status' | null;
}

export interface UpdateStore {
  load(address: string | null): ConfirmedUpdate | null;
  save(record: ConfirmedUpdate): void;
  clear(address: string | null): void;
  /** The last server attempt that this Mac app ran or set aside, for each server. */
  handled(address: string): string | null;
  markHandled(address: string, attemptId: string): void;
}

/** What the app did with the server's latest confirmed attempt. */
export type Adoption = 'adopted' | 'ignored' | 'unprotected';

/** A discarded run must not turn its server receipt into a success notice. */
export type DesktopUpdateResult = { attemptId: string; completedAt: number | null };

export interface DesktopUpdateRun {
  result(): DesktopUpdateResult | null;
  restore(installedVersion: string): void;
  resume(): void;
  view(): DesktopUpdateView;
  /** Start the saved run for a confirmation from any device. `protect` saves the open edits first. */
  adopt(status: DesktopServerStatus, protect: () => Promise<boolean>): Promise<Adoption>;
  loadOffer(): Promise<void>;
  confirm(): void;
  retry(): Promise<void>;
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
  available(): boolean;
  checkForOffer(): Promise<boolean>;
  installForUpdate(requiredBridge: number | undefined, beforeInstall: (version: string) => void): Promise<boolean>;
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
