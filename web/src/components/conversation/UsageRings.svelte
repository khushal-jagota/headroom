<script lang="ts">
  import type { BackendUsageWindow } from "../../lib/conversation/wire";
  import { remainingPercent, usageIsNearlySpent, usageWindow } from "../../lib/conversation/usagePresentation";

  let {
    windows,
    modelId = null,
    label = "Usage allowances",
    compact = false,
    checking = false
  }: {
    windows: readonly BackendUsageWindow[];
    /** A refresh is asking for this account: the ring shows only its track until it answers. */
    checking?: boolean;
    modelId?: string | null;
    label?: string;
    compact?: boolean;
  } = $props();

  let week = $derived(usageWindow(windows, "seven_day", modelId));
  /* A compact ring stands beside a name in a list, where a dashed empty circle for "nothing
   * reported" reads as a spinner that never finishes. There it is left out, and the row
   * says nothing about usage; the full rings keep the dash and its "—". */
  let values = $derived(
    [{ kind: "seven_day", label: "week", window: week }].filter((value) => !compact || value.window !== null)
  );

  function circumference(radius: number): number {
    return 2 * Math.PI * radius;
  }

  function dash(remainingPercent: number, radius: number): string {
    const total = circumference(radius);
    const remaining = total * remainingPercent / 100;
    return `${remaining} ${total - remaining}`;
  }

  function ringLabel(label: string, window: BackendUsageWindow | null): string {
    if (checking) return `${label}: checking`;
    if (window === null) return `${label}: nothing reported`;
    const reset = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short"
    }).format(new Date(window.resets_at));
    const warning = usageIsNearlySpent(window.used_percent) ? ", warning, nearly spent" : "";
    return `${label}: ${remainingPercent(window.used_percent)}% remaining${warning}, resets ${reset}`;
  }
</script>

{#if values.length > 0}
<span class="usage-rings" class:compact role="group" aria-label={label}>
  {#each values as value (value.label)}
    <span
      class="usage-ring"
      class:absent={value.window === null}
      class:spent={!checking && value.window !== null && usageIsNearlySpent(value.window.used_percent)}
      class:checking
      title={ringLabel(value.label, value.window)}
      aria-label={ringLabel(value.label, value.window)}
      data-usage-window={value.kind}
      data-usage-percent={value.window?.used_percent}
      data-remaining-percent={value.window === null ? undefined : remainingPercent(value.window.used_percent)}
    >
      <span class="usage-ring-visual">
        <svg
          width={compact ? 18 : 34}
          height={compact ? 18 : 34}
          viewBox={`0 0 ${compact ? 18 : 34} ${compact ? 18 : 34}`}
          aria-hidden="true"
        >
          <circle
            cx={compact ? 9 : 17}
            cy={compact ? 9 : 17}
            r={compact ? 7 : 14}
            fill="none"
            stroke="var(--usage-ring-track)"
            stroke-width={compact ? 2 : 2.5}
            stroke-dasharray={value.window === null ? "2 3" : undefined}
          />
          {#if value.window !== null && !checking}
            <circle
              class="usage-ring-arc"
              cx={compact ? 9 : 17}
              cy={compact ? 9 : 17}
              r={compact ? 7 : 14}
              fill="none"
              stroke={usageIsNearlySpent(value.window.used_percent) ? "var(--accent-error)" : "var(--text-faint)"}
              stroke-width={compact ? 2 : 2.5}
              stroke-dasharray={dash(remainingPercent(value.window.used_percent), compact ? 7 : 14)}
              transform={`rotate(-90 ${compact ? 9 : 17} ${compact ? 9 : 17})`}
            />
          {/if}
        </svg>
        {#if !compact}
          <span class="usage-ring-percent" aria-hidden="true">{value.window === null || checking ? "—" : remainingPercent(value.window.used_percent)}</span>
        {/if}
      </span>
      {#if !compact}<span class="usage-ring-label" aria-hidden="true">{value.label}</span>{/if}
    </span>
  {/each}
</span>
{/if}

<style>
  /* The track is a quiet but visible circle on the raised plane; the remaining arc is the
   * secondary tone over it (6.4:1). */
  .usage-rings { display: inline-flex; gap: var(--space-2); --usage-ring-track: color-mix(in srgb, var(--tone-secondary) 28%, transparent); }
  .usage-rings.compact { gap: var(--space-2); }
  .usage-ring { display: grid; justify-items: center; gap: var(--space-1); }
  .usage-ring-visual { display: grid; place-items: center; }
  .usage-ring-visual > * { grid-area: 1 / 1; }
  .usage-ring svg { display: block; }
  .usage-ring-percent {
    color: var(--text-faint);
    font-family: var(--font-mono);
    font-size: var(--type-xs);
    line-height: 1;
  }
  .usage-ring-label { color: var(--text-faintest); font-family: var(--font-mono); font-size: var(--type-xs); line-height: 1; }
  .usage-ring.absent .usage-ring-percent { color: var(--text-faintest); }
  .usage-ring.spent .usage-ring-percent { color: var(--accent-error); }
  /* An answer draws the arc once at its value. While checked, the track breathes. */
  .usage-ring-arc { animation: usage-ring-appear .35s var(--motion-ease); }
  @keyframes usage-ring-appear { from { opacity: 0; } }
  .usage-ring.checking circle { animation: usage-ring-pulse 1.2s ease-in-out infinite; }
  @keyframes usage-ring-pulse { 50% { opacity: .45; } }
  @media (prefers-reduced-motion: reduce) { .usage-ring-arc, .usage-ring.checking circle { animation: none; } }
  /* In the composer's picker: the conversation's tones, and numbers in the interface face. */
  :global([data-conversation-composer]) .usage-rings { --usage-ring-track: rgb(255 255 255 / 14%); }
  :global([data-conversation-composer]) .usage-ring-percent,
  :global([data-conversation-composer]) .usage-ring-label {
    font-family: var(--cv-font);
    font-variant-numeric: tabular-nums;
    color: var(--cv-t3);
  }
  :global([data-conversation-composer]) .usage-ring.spent .usage-ring-percent { color: var(--cv-danger); }
</style>
