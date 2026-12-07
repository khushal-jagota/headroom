/** Payload-free, best-effort notification. SQLite remains the source of truth. */
export class Signal {
  #subscribers = new Set<() => void>();

  subscribe(subscriber: () => void): () => void {
    this.#subscribers.add(subscriber);
    return () => {
      this.#subscribers.delete(subscriber);
    };
  }

  emit(): void {
    for (const subscriber of [...this.#subscribers]) {
      try {
        subscriber();
      } catch (error) {
        console.error('change signal subscriber failed', error);
      }
    }
  }
}

/** The commit notice that a write leaves when it changes what asks for the owner's attention. */
export const ATTENTION_CHANGED = 'attention_changed';

/** Every commit that wrote something. */
export class ChangeSignal extends Signal {
  /** Only the commits that left `ATTENTION_CHANGED`. Notifications wake on these. */
  readonly attention = new Signal();
}
