import type { ScreenMeta, ScreenPresentation } from './contracts';
import { ScreenStore, isDigest } from './store';
import { MAX_SCREEN_BYTES, SCREEN_REQUEST_TIMEOUT_MS } from './configuration';
interface ServerMeta extends ScreenMeta {
  app_sha: string | null;
  compatibility?: { desktop_shell?: { minimum_bridge_version?: unknown } };
}
interface Dependencies {
  address(): string | null;
  canActivate(): boolean;
  prepareActivation?(): Promise<boolean>;
  cancelActivation?(): Promise<void> | void;
  request(path: string, signal: AbortSignal): Promise<Response>;
  requireBridgeVersion(required: number): Promise<boolean>;
  present(value: ScreenPresentation, reload: boolean): void;
}
/** Only this native owner selects a new copy. The renderer supplies no activation input. */
export class ScreenController {
  private generation = 0;
  private busy: Promise<void> | null = null;
  private serverUpdate = false;
  private phase: 'active' | 'reopening' | 'workspace' | 'update' = 'active';
  get recovery(): ScreenPresentation['screenRecovery'] {
    return this.phase === 'workspace' || this.phase === 'update' ? this.phase : null;
  }
  get reopening(): boolean { return this.phase === 'reopening'; }
  get awaitingReady(): boolean { return this.store.pending || this.reopening; }
  private stopped = false;
  private started = false;
  constructor(readonly store: ScreenStore, private readonly dependencies: Dependencies) {}
  private show(reload: boolean): void {
    this.dependencies.present({
      root: this.store.root,
      appSha: this.store.current?.appSha ?? null,
      serverUpdate: this.serverUpdate,
      screenRecovery: this.recovery,
    }, reload);
  }
  async connect(): Promise<void> {
    this.generation++;
    this.store.select(this.dependencies.address(), !this.started);
    this.started = true;
    this.serverUpdate = false;
    this.phase = this.store.rejected !== null ? 'update' : 'active';
    this.show(false);
    // A prior server's pending request must settle before the new probe owns the store.
    await this.busy;
    await this.check();
  }
  private async meta(): Promise<ServerMeta> {
    const response = await this.dependencies.request('/api/meta', AbortSignal.timeout(SCREEN_REQUEST_TIMEOUT_MS));
    if (!response.ok) throw new Error('Screen metadata unavailable');
    return await response.json() as ServerMeta;
  }
  check(): Promise<void> {
    // A background probe must neither replace a workspace retry nor dismiss its failure.
    if (this.reopening || this.phase === 'workspace') return Promise.resolve();
    if (this.busy) return this.busy;
    const generation = this.generation;
    const address = this.dependencies.address();
    const current = (): boolean => !this.stopped && generation === this.generation && address === this.dependencies.address();
    if (!address || this.stopped) return Promise.resolve();
    this.busy = (async () => {
      try {
        const meta = await this.meta();
        if (!current()) return;
        if (!isDigest(meta.screens?.sha256)) {
          this.store.waiting = null;
          this.store.cleanup();
          const changed = !this.serverUpdate;
          this.serverUpdate = true;
          this.phase = 'active';
          this.show(changed);
          return;
        }
        const digest = meta.screens.sha256;
        this.store.waiting = isDigest(meta.waiting_screens?.sha256) ? meta.waiting_screens.sha256 : null;
        // A check that downloads nothing needs no second read: the first one is still current.
        let fetched = false;
        const download = async (value: string): Promise<void> => {
          if (this.store.verify(value)) return;
          fetched = true;
          const response = await this.dependencies.request(`/api/screens/${value}`, AbortSignal.timeout(SCREEN_REQUEST_TIMEOUT_MS));
          if (!response.ok) throw new Error('Screen download unavailable');
          const length = Number(response.headers.get('content-length'));
          if (length > MAX_SCREEN_BYTES * 2) throw new Error('Screen download too large');
          const text = await response.text();
          if (!current()) return;
          if (Buffer.byteLength(text) > MAX_SCREEN_BYTES * 2) throw new Error('Screen download too large');
          this.store.install(JSON.parse(text), value);
        };
        if (digest !== this.store.rejected) {
          await download(digest);
          if (!current()) return;
          const latest = fetched ? await this.meta() : meta;
          if (!current() || latest.screens?.sha256 !== digest || latest.app_sha !== meta.app_sha) return;
          const floor = latest.compatibility?.desktop_shell?.minimum_bridge_version;
          if (typeof floor !== 'number' || !Number.isSafeInteger(floor) || floor < 1) throw new Error('Server bridge floor unavailable');
          const allowed = await this.dependencies.requireBridgeVersion(floor);
          if (!current()) return;
          if (allowed && this.dependencies.canActivate()) {
            const selected = this.store.current;
            const replacing = selected?.digest !== digest || selected.appSha !== latest.app_sha || this.serverUpdate || this.recovery;
            let prepared = false;
            let activated = false;
            // Nothing to replace: the active copy is this digest and revision, and no server
            // update or recovery waits. The confirming read below would change nothing.
            if (replacing) try {
              if (this.dependencies.prepareActivation) {
                prepared = true;
                if (!await this.dependencies.prepareActivation()) return;
              }
              const confirmed = await this.meta();
              if (!current() || !this.dependencies.canActivate() || confirmed.screens?.sha256 !== digest || confirmed.app_sha !== latest.app_sha || confirmed.compatibility?.desktop_shell?.minimum_bridge_version !== floor) return;
              const copy = this.store.current;
              if (copy?.digest !== digest || copy.appSha !== latest.app_sha) {
                this.store.activate({ digest, appSha: typeof latest.app_sha === 'string' ? latest.app_sha : null });
                activated = true;
                this.serverUpdate = false;
                this.phase = 'active';
                this.show(true);
              } else if (this.serverUpdate || this.recovery) {
                activated = true;
                this.serverUpdate = false;
                this.phase = 'active';
                this.show(true);
              }
            } finally {
              if (prepared && !activated) await this.dependencies.cancelActivation?.();
            }
          }
        }
        if (this.store.waiting && this.store.waiting !== this.store.rejected) await download(this.store.waiting);
        if (current()) this.store.cleanup([digest]);
      } catch (error) {
        // Network failures retain the verified local copy or bundled baseline.
        console.warn('Desktop screens:', error);
      }
    })().finally(() => { this.busy = null; });
    return this.busy;
  }
  async prepare(): Promise<void> { await this.busy; await this.check(); }
  async retry(): Promise<void> {
    if (this.reopening) return;
    if (this.phase === 'workspace') {
      this.phase = 'reopening';
      this.show(true);
      return;
    }
    await this.busy;
    this.store.retryRejected();
    await this.check();
  }
  ready(): void {
    if (this.store.pending) this.store.ready();
    if (this.reopening) this.phase = 'active';
  }
  failed(): void {
    if (this.serverUpdate || this.recovery || this.stopped) return;
    // Discard any outstanding probe before it can swap the copy under recovery.
    this.generation++;
    if (this.store.pending) {
      this.store.rollback();
      this.phase = 'update';
    } else {
      this.phase = this.reopening ? 'workspace' : 'reopening';
    }
    this.show(true);
  }
  stop(): void { this.stopped = true; this.generation++; }
}
