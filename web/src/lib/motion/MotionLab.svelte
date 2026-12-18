<script lang="ts">
  /** Demo only: today and the proposal side by side, each a full copy of the app on the same
   *  private server. Every button does the same thing to both copies at the same instant. */
  import { onMount } from "svelte";
  import type { demoHooks } from "./demo";
  type Hooks = typeof demoHooks;

  let today = $state<HTMLIFrameElement | null>(null);
  let proposal = $state<HTMLIFrameElement | null>(null);
  let scale = $state(0.6);
  let running = $state("");
  let place = $state<Record<string, string>>({});
  const WIDTH = 1200;
  let height = $state(820);

  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  function both(run: (hooks: Hooks) => unknown): void {
    for (const frame of [today, proposal]) {
      const hooks = (frame?.contentWindow as (Window & { __motion?: Hooks }) | null)?.__motion;
      if (hooks) run(hooks);
    }
  }
  /** A Ticket put in the backlog leaves the sidebar list; resumed, it comes back. */
  async function backlog(id: string, away: boolean): Promise<void> {
    await fetch(`/api/tickets/${id}/${away ? "backlog" : "resume"}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  }
  /** The first rows of the Wren 2.0 launch card, as the proposal copy shows them now. */
  function topRows(): string[] {
    const doc = proposal?.contentDocument;
    const card = doc?.querySelector(`[data-rail-motion="card:${place.wren.split("/").pop()}"]`);
    return [...(card?.querySelectorAll<HTMLElement>('[data-rail-motion^="row:"]') ?? [])].map((row) => row.dataset.railMotion!.slice(4)).slice(0, 2);
  }

  type Move = { key: string; name: string; where: () => Promise<void>; play: () => Promise<void>; halfway: () => Promise<void>; note: string };
  const manager = async () => { both((h) => h.go(place.wren)); await wait(500); };
  const moves: Move[] = [
    { key: "card", name: "A card opens", note: "The Backlogged card on a Manager page.", where: manager,
      play: async () => { both((h) => h.card()); await wait(1100); both((h) => h.card()); },
      halfway: async () => { both((h) => h.card()); await wait(120); both((h) => h.card()); } },
    { key: "sheet", name: "A sheet", note: "The ⌘K menu. Today it has no closing move.", where: async () => {},
      play: async () => { both((h) => h.sheet(true)); await wait(1000); both((h) => h.sheet(false)); },
      halfway: async () => { both((h) => h.sheet(true)); await wait(110); both((h) => h.sheet(false)); await wait(900); both((h) => h.sheet(true)); await wait(800); both((h) => h.sheet(false)); await wait(110); both((h) => h.sheet(true)); await wait(900); both((h) => h.sheet(false)); } },
    { key: "gutter", name: "The gutter", note: "Moving between projects changes the colour round the page.", where: manager,
      play: async () => { both((h) => h.go(place.harbor)); await wait(1400); both((h) => h.go(place.wren)); },
      halfway: async () => { both((h) => h.go(place.harbor)); await wait(160); both((h) => h.go(place.chief)); await wait(1400); both((h) => h.go(place.wren)); } },
    { key: "list", name: "Rows leave the sidebar", note: "Tickets in Wren 2.0 launch go to the backlog, so the rows below close the gap. Stop halfway sends a second one while the first gap is still closing. Each returns at the end of the list.", where: manager,
      play: async () => { const [a] = topRows(); await backlog(a, true); await wait(1600); await backlog(a, false); },
      halfway: async () => { const [a, b] = topRows(); await backlog(a, true); await wait(170); await backlog(b, true); await wait(1600); await backlog(a, false); await backlog(b, false); } },
    { key: "composer", name: "The composer", note: "Text arrives and goes, so the box changes shape.", where: manager,
      play: async () => { both((h) => h.composer("A first line\nA second line\nA third line")); await wait(900); both((h) => h.composer("")); },
      halfway: async () => { both((h) => h.composer("A first line\nA second line\nA third line")); await wait(100); both((h) => h.composer("")); } },
    { key: "review", name: "Review moves to the next card", note: "Skip, as you would in Review.", where: async () => { both((h) => h.go("#/review")); await wait(900); both((h) => h.reviewNew()); await wait(900); },
      play: async () => { both((h) => h.skip()); },
      halfway: async () => { both((h) => h.skip()); await wait(130); both((h) => h.skip()); } },
    { key: "sidebar", name: "The sidebar", note: "The frame: the one place a little spring shows. CSS runs it, on a curve made from the spring.", where: async () => {},
      play: async () => { both((h) => h.sidebar()); await wait(1100); both((h) => h.sidebar()); },
      halfway: async () => { both((h) => h.sidebar()); await wait(160); both((h) => h.sidebar()); } },
  ];

  async function run(move: Move, kind: "play" | "halfway"): Promise<void> {
    if (running) return;
    running = `${move.key}:${kind}`;
    try {
      await move.where();
      await move[kind]();
      await wait(600);
    } finally { running = ""; }
  }

  function fit(): void {
    const width = (window.innerWidth - 48) / 2;
    scale = Math.min(1, width / WIDTH);
    height = Math.max(700, Math.round((window.innerHeight - 190) / scale));
  }

  onMount(() => {
    fit();
    addEventListener("resize", fit);
    void (async () => {
      const managers = (await (await fetch("/api/managers?detail=summary")).json()).managers as { id: string; title: string }[];
      const find = (title: string) => `#/workspace/manager/${managers.find((m) => m.title === title)?.id ?? ""}`;
      place = { wren: find("Wren 2.0 launch"), harbor: find("Harbor onboarding"), chief: "#/workspace/chief-of-staff" };
    })();
    return () => removeEventListener("resize", fit);
  });
</script>

<main class="lab">
  <header>
    <h1>One motion engine</h1>
    <p>Left is Panels today. Right is the same app on the proposed springs. Each button does the same thing to both at once. <b>Stop halfway</b> changes its mind while the move is still running. Click inside either copy to try it yourself.</p>
  </header>
  <div class="moves">
    {#each moves as move (move.key)}
      <div class="move" title={move.note}>
        <span>{move.name}</span>
        <button type="button" disabled={!!running || !place.wren} class:busy={running === `${move.key}:play`} onclick={() => run(move, "play")}>Play</button>
        <button type="button" disabled={!!running || !place.wren} class:busy={running === `${move.key}:halfway`} onclick={() => run(move, "halfway")}>Stop halfway</button>
      </div>
    {/each}
  </div>
  {#if place.wren}
    <div class="panes" style:--scale={scale} style:--w="{WIDTH}px" style:--h="{height}px">
      <section><h2>Today</h2><div class="frame"><iframe bind:this={today} title="Today" src={`./?motion=today${place.wren}`}></iframe></div></section>
      <section><h2>Proposal</h2><div class="frame"><iframe bind:this={proposal} title="Proposal" src={`./?motion=spring${place.wren}`}></iframe></div></section>
    </div>
  {/if}
</main>

<style>
  :global(html), :global(body) { margin:0; background:#0e0e0e; color:#eee; }
  .lab { padding:14px 16px; font:14px/1.4 Inter, system-ui, sans-serif; }
  header { display:flex; align-items:baseline; gap:16px; flex-wrap:wrap; }
  h1 { margin:0; font-size:20px; font-weight:700; letter-spacing:-0.01em; }
  header p { margin:0; color:#9a9a9a; max-width:900px; }
  b { color:#ddd; font-weight:600; }
  .moves { display:flex; flex-wrap:wrap; gap:8px; margin:12px 0; }
  .move { display:flex; align-items:center; gap:6px; padding:5px 6px 5px 12px; border-radius:10px; background:#1b1b1b; }
  .move span { margin-right:4px; color:#ddd; }
  button { border:0; border-radius:7px; padding:6px 10px; background:#2a2a2a; color:#eee; font:inherit; font-size:13px; cursor:pointer; }
  button:hover:not(:disabled) { background:#1c48ff; color:white; }
  button:disabled { opacity:.45; cursor:default; }
  button.busy { opacity:1; background:#1c48ff; color:white; }
  .panes { display:flex; gap:16px; }
  section { flex:none; }
  h2 { margin:0 0 6px; font-size:13px; font-weight:600; color:#9a9a9a; text-transform:uppercase; letter-spacing:.08em; }
  .frame { width:calc(var(--w) * var(--scale)); height:calc(var(--h) * var(--scale)); overflow:hidden; border-radius:10px; }
  iframe { width:var(--w); height:var(--h); border:0; transform:scale(var(--scale)); transform-origin:0 0; background:#111; }
</style>
