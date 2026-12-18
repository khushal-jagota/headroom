<script lang="ts">
  /** Focus, Team and Full on the sidebar's three-stop switch: Focus at the left, Full at the
   *  right. F moves one stop right, and Focus after Full (ConversationPane). */
  import ThreeStopSwitch from "../ThreeStopSwitch.svelte";
  import { CONVERSATION_LENS_NAMES, CONVERSATION_LENSES, type ConversationLens } from "../../lib/conversation/lens";
  let { lens = $bindable("focus") }: { lens?: ConversationLens } = $props();
  const names = CONVERSATION_LENSES.map(each => CONVERSATION_LENS_NAMES[each]) as [string, string, string];
  const stop = $derived(Math.max(0, CONVERSATION_LENSES.indexOf(lens)) as 0 | 1 | 2);
</script>

<span class="cv-lens-switch">
  <ThreeStopSwitch setting={stop} {names} label="How much of the conversation to show" shortcut="lens"
    named select={choice => (lens = CONVERSATION_LENSES[choice])}
    data-conversation-lens-switch={lens} />
</span>

<style>
  /* The conversation's header places the switch itself. */
  .cv-lens-switch { display:inline-flex; flex:none; }
  .cv-lens-switch :global(.focus-switch) { margin:0; }
</style>
