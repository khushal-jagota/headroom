<script lang="ts">
  /**
   * One owner's Felt 2 avatar at one size. It shows the editor's draft while one is open.
   * Motion (lib/avatars/motion.ts) drives it when its row or the editor asks.
   */
  import type { AvatarCharacter } from "../../../../server/managers/logic/avatar";
  import { createQuery } from "@tanstack/svelte-query";
  import { onDestroy } from "svelte";
  import { queries } from "../../lib/queryCatalogue";
  import { shownAvatar, type AvatarOwner } from "../../lib/avatars/avatars.svelte";
  import { canvasPixels, feltLook, loadFelt, type AvatarRole, type FeltLook } from "../../lib/avatars/felt";
  import { changeLook, registerAvatar, releaseAvatar, type AvatarMotion } from "../../lib/avatars/motion";

  let { owner, size, role, markStep, class: className = "", changeMode = "quiet", onMotion, onPaint }: {
    owner: AvatarOwner;
    /** The displayed size in CSS pixels. */
    size: number;
    role: AvatarRole;
    markStep?: FeltLook["markStep"];
    class?: string;
    /** How a new look arrives: the editor's large avatar settles a draft in; a cancel is still. */
    changeMode?: "draft" | "restore" | "quiet";
    onPaint?: (character: AvatarCharacter | undefined) => void;
    onMotion?: (motion: AvatarMotion) => void;
  } = $props();

  const source = createQuery(() => queries.avatars());
  let shown = $derived(shownAvatar(source.data, owner));
  let canvas = $state<HTMLCanvasElement>();
  let motion: AvatarMotion | null = null;
  let latest: FeltLook | null = null;

  $effect(() => {
    if (!shown || !canvas) return;
    const character = shown.avatar.character;
    const look = { ...feltLook(shown.avatar, shown.colour), markStep }, el = canvas, mode = changeMode, pixels = size;
    latest = look;
    loadFelt(look.character).then(() => {
      // A later look may have arrived while this artwork loaded.
      if (latest !== look || !el.isConnected) return;
      if (!motion) { motion = registerAvatar(el, pixels, role, look); onMotion?.(motion); }
      else { motion.px = pixels; changeLook(motion, look, mode); }
      onPaint?.(character);
    }, () => undefined);
  });
  onDestroy(() => { if (motion) releaseAvatar(motion); onPaint?.(undefined); });
</script>

<canvas bind:this={canvas} class={["felt-avatar", className]} data-felt={role} width={canvasPixels(size)} height={canvasPixels(size)} style:--felt-size={`${size}px`} aria-hidden="true"></canvas>

<style>
  .felt-avatar { display:block; flex:none; width:var(--felt-size); height:var(--felt-size); }
</style>
