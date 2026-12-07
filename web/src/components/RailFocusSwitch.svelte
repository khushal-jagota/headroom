<script lang="ts">
  import { cycleRailFocus, railFocus, RAIL_FOCUS_CHOICES, setRailFocus, type RailFocusSetting } from "../lib/railFocus.svelte";
  import { shortcutAttributes } from "../lib/keyboard/shortcuts";
  import { pulseTiming, reducedMotion } from "../lib/stage/seams";

  let aimed = $state<RailFocusSetting | null>(null);
  let dragging = $state(false);
  let press: { pointerId: number; x: number } | null = null;

  // Each new position pulses its deep colour, then goes back (assets/app.css): the colour comes
  // in over the pulse's in and holds (data-fresh), then goes over its out (data-settling).
  // Reduced motion keeps today's look.
  let pulsePhase = $state<"fresh" | "settling" | null>(null);
  let shownSetting: RailFocusSetting | null = null;
  $effect(() => {
    const setting = railFocus.setting;
    const changed = shownSetting !== null && setting !== shownSetting;
    shownSetting = setting;
    if (!changed) return;
    if (reducedMotion()) { pulsePhase = null; return; }
    const timing = pulseTiming();
    pulsePhase = "fresh";
    const toSettling = setTimeout(() => { pulsePhase = "settling"; }, timing.in + timing.hold);
    const toRest = setTimeout(() => { pulsePhase = null; }, timing.total);
    return () => { clearTimeout(toSettling); clearTimeout(toRest); };
  });

  function stopAt(event: PointerEvent): RailFocusSetting {
    const { left, width } = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const x = (event.clientX - left) / width * 66;
    return x < 24 ? 0 : x < 42 ? 1 : 2;
  }

  function pointerDown(event: PointerEvent): void {
    if (event.button !== 0 || press) return;
    press = { pointerId: event.pointerId, x: event.clientX };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  function pointerMove(event: PointerEvent): void {
    if (press && event.pointerId !== press.pointerId) return;
    aimed = stopAt(event);
    if (press && (dragging || Math.abs(event.clientX - press.x) > 4)) {
      dragging = true;
      setRailFocus(aimed);
    }
  }

  function pointerUp(event: PointerEvent): void {
    if (event.pointerId !== press?.pointerId) return;
    const stop = stopAt(event);
    if (!dragging && stop === railFocus.setting) cycleRailFocus();
    else setRailFocus(stop);
    const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
    aimed = event.clientX >= bounds.left && event.clientX <= bounds.right
      && event.clientY >= bounds.top && event.clientY <= bounds.bottom ? stop : null;
    press = null;
    dragging = false;
  }

  function cancelPointer(event: PointerEvent): void {
    if (event.pointerId !== press?.pointerId) return;
    press = null;
    dragging = false;
    aimed = null;
  }

  function keyDown(event: KeyboardEvent): void {
    const current = railFocus.setting;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowUp":
        setRailFocus(current === 0 ? 1 : 2);
        break;
      case "ArrowLeft":
      case "ArrowDown":
        setRailFocus(current === 2 ? 1 : 0);
        break;
      case "Home":
        setRailFocus(0);
        break;
      case "End":
        setRailFocus(2);
        break;
      case "Enter":
      case " ":
        if (!event.repeat) cycleRailFocus();
        break;
      default:
        return;
    }
    event.preventDefault();
    aimed = null;
  }
</script>

<button
  type="button"
  class="focus-switch"
  role="slider"
  aria-label="Focus"
  aria-valuemin={0}
  aria-valuemax={2}
  aria-valuenow={railFocus.setting}
  aria-valuetext={RAIL_FOCUS_CHOICES[railFocus.setting]}
  {...shortcutAttributes("focus")}
  data-setting={railFocus.setting}
  data-dragging={dragging ? "" : undefined}
  data-fresh={pulsePhase === "fresh" ? "" : undefined}
  data-settling={pulsePhase === "settling" ? "" : undefined}
  onpointerdown={pointerDown}
  onpointerenter={pointerMove}
  onpointermove={pointerMove}
  onpointerup={pointerUp}
  onpointercancel={cancelPointer}
  onlostpointercapture={cancelPointer}
  onpointerleave={() => { if (!press) aimed = null; }}
  onkeydown={keyDown}
  onclick={(event) => {
    if (event.detail === 0) {
      aimed = null;
      cycleRailFocus();
    }
  }}
>
  <span class="focus-switch-track" aria-hidden="true">
    {#each RAIL_FOCUS_CHOICES as label, stop (label)}
      <span class="focus-switch-stop" data-aimed={aimed === stop && stop !== railFocus.setting && !dragging ? "" : undefined}></span>
    {/each}
    <span class="focus-switch-knob"></span>
  </span>
</button>
