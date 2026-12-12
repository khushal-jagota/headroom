import { MAX_ARTIFACT_UPLOADS } from '../configuration.ts';

/** Shared by all Ticket passes on one machine. Take one slot per waiting Ticket in turn. */
export class ArtifactUploadSlots {
  private active = 0;
  private readonly waiting = new Map<string, (() => void)[]>();

  async run(owner: string, signal: AbortSignal, upload: () => Promise<void>): Promise<void> {
    signal.throwIfAborted();
    const turn = Promise.withResolvers<void>();
    const queue = this.waiting.get(owner);
    if (queue) queue.push(turn.resolve);
    else this.waiting.set(owner, [turn.resolve]);
    this.start_next();
    await turn.promise;
    try {
      signal.throwIfAborted();
      await upload();
    } finally {
      this.active--;
      this.start_next();
    }
  }

  private start_next(): void {
    if (this.active === MAX_ARTIFACT_UPLOADS) return;
    const next = this.waiting.entries().next();
    if (next.done) return;
    const [owner, queue] = next.value;
    this.waiting.delete(owner);
    const admit = queue.shift()!;
    if (queue.length) this.waiting.set(owner, queue);
    this.active++;
    admit();
  }
}
