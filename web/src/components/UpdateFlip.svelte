<script lang="ts">
  import { untrack } from "svelte";
  /** One line of words that can change. The old words lift and fade as the new ones rise into the
   *  same place. The line keeps a fixed height, so nothing around it moves. The first words and
   *  unchanged words do not move. */
  let { text, class: className = "" }: { text: string; class?: string } = $props();

  type Words = { id: number; text: string; motion: "" | "in" | "leave" };
  let next = 1;
  // The first words are there on the first paint.
  let shown = $state<Words[]>([{ id: 0, text: untrack(() => text), motion: "" }]);

  $effect(() => {
    const value = text;
    untrack(() => show(value));
  });

  function show(value: string): void {
    const current = shown.filter((words) => words.motion !== "leave");
    if (current.at(-1)?.text === value) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const first = current.length === 0;
    shown = [
      ...(reduced ? [] : shown.filter((words) => words.motion !== "leave").map((words) => ({ ...words, motion: "leave" as const }))),
      { id: next++, text: value, motion: first || reduced ? "" : "in" },
    ];
  }

  function settle(id: number): void {
    shown = shown.filter((words) => words.id !== id || words.motion !== "leave");
  }
</script>

<span class="flip {className}">
  {#each shown as words (words.id)}
    <span class="words" data-motion={words.motion || undefined} aria-hidden={words.motion === "leave" ? "true" : undefined}
      onanimationend={() => settle(words.id)}>{words.text}</span>
  {/each}
</span>

<style>
  .flip { display: block; position: relative; height: 1.1em; }
  .words { position: absolute; left: 0; top: 0; white-space: nowrap; }
  .words[data-motion="in"] { animation: flip-in var(--spring-move-duration) var(--spring-ease) both; }
  .words[data-motion="leave"] { animation: flip-out var(--motion-enter) var(--motion-ease) both; }
  @keyframes flip-in { from { opacity: 0; transform: translateY(.32em); } }
  @keyframes flip-out { to { opacity: 0; transform: translateY(-.32em); } }
  @media (prefers-reduced-motion: reduce) { .words { animation: none !important; } }
</style>
