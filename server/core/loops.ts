/** The mover's composition. Other loop owners attach through the lifecycle unit. */
import type { StopOptions } from '../lifecycle/contracts.ts';
import type { ChangeSignal } from './changes/index.ts';
import { Mover, type MoverOptions } from '../needs/mover.ts';

export class BackgroundLoops {
  private unsubscribe: (() => void) | undefined;
  readonly mover: Mover | null;
  constructor(mover: Mover | null) {
    this.mover = mover;
  }
  start(tick_seconds: number, changes: ChangeSignal): void {
    if (!this.mover) return;
    this.mover.start(tick_seconds);
    this.unsubscribe = changes.subscribe(() => this.mover!.wake());
  }
  async stop(options: StopOptions): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    await this.mover?.stop(options);
  }
  settled(): Promise<void> {
    return this.mover?.settled() ?? Promise.resolve();
  }
}

/**
 * One mover per home, once dispatch is admitted: it always sends supervisor notices, and starts
 * Worker steps when Worker readiness is on.
 */
export function prepare_background_loops(options: {
  enable_worker_readiness: boolean;
  mover: Omit<MoverOptions, 'steps'> | null;
  steps: MoverOptions['steps'];
}): BackgroundLoops {
  if (options.mover === null) return new BackgroundLoops(null);
  return new BackgroundLoops(
    new Mover({
      ...options.mover,
      steps: options.enable_worker_readiness ? options.steps : null,
    }),
  );
}
