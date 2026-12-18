<script lang="ts">
  import { onMount, tick } from "svelte";
  import type { DesktopUpdateView } from "../../../desktop/src/updates/contracts";
  import UpdateConfirm from "../components/UpdateConfirm.svelte";
  import UpdateCover from "../components/UpdateCover.svelte";
  import { desktopUpdateCover } from "./updateCover";
  import { desktopBridge } from "./bridge";

  const bridge = desktopBridge();
  let confirmation: UpdateConfirm;
  let native = $state.raw<DesktopUpdateView>();
  let restored = $state(false);
  let error = $state<string | null>(null);
  // The screen the person pressed Update on. The confirm stands over it, so nothing changes
  // on screen before the press.
  let backdrop = $state<string | null>(null);
  let version = $state<string | null>(null);
  let cover = $derived(desktopUpdateCover(native, error, version));

  async function action(name: Parameters<typeof bridge.desktopUpdate>[0]): Promise<void> {
    try {
      const next = await bridge.desktopUpdate(name);
      // The shell returns to the screens, which open on Updated and hand back from there.
      if (name === "dismiss") return;
      if (name === "open") restored = next.phase === "running" || next.phase === "late" || next.phase === "failed";
      native = next;
      error = null;
      if (native.phase === "offer") {
        await tick();
        await confirmation.open(native.withServer ? native.status ?? undefined : undefined);
      }
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "Panels could not open the update.";
      if (!native) native = { phase: "unavailable", status: null };
    }
  }

  onMount(() => {
    void Promise.resolve(bridge.desktopUpdatePage?.() ?? null)
      .then(page => { if (page) { backdrop = page.backdrop; version = page.version; } }).catch(() => {})
      .then(() => action("open")).then(async () => {
        if (!restored && !error) return;
        // Let the saved step paint in the hidden window before native recovery starts.
        await tick();
        requestAnimationFrame(() => requestAnimationFrame(() => void action("ready")));
      });
    const timer = window.setInterval(() => {
      if (native?.phase === "running" || native?.phase === "late") void action("status");
    }, 750);
    return () => window.clearInterval(timer);
  });
</script>

{#if backdrop}<img class="backdrop" src={backdrop} alt="" aria-hidden="true" />{/if}
<UpdateConfirm bind:this={confirmation} mac={native?.phase === "offer" && native.mac === "available"}
  checkWarning={native?.phase === "offer" ? native.warning : null}
  onconfirm={() => void action("confirm")} oncancel={() => void action("dismiss")} />
<UpdateCover boot={restored} view={cover} {error} onretry={() => void action("retry")} oncontinue={() => void action("dismiss")} />

<style>
  .backdrop { position: fixed; inset: 0; width: 100vw; height: 100dvh; object-fit: cover; pointer-events: none; user-select: none; }
</style>
