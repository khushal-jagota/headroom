<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import { machineName, machineActivityKnown, machineTicketActivityLabel, EXTERNAL_LOCALE, type TicketLocale } from "../../lib/ticketMachines";
  import type { ConversationSignal } from "../../lib/conversationSignal";
  import type { AgentHoldFacts } from "../../lib/ticketMachines";
  import ConversationSignalMark from "../ConversationSignalMark.svelte";
  let {locale,machineId,signal,conversationId=null,completed=false,working=true,agentHold}: {locale?:TicketLocale;machineId?:string;signal?:Partial<ConversationSignal>;conversationId?:string|null;completed?:boolean;working?:boolean;agentHold?:AgentHoldFacts}=$props();
  const health=createQuery(() => ({...queries.executorHealth(machineId),enabled:locale === EXTERNAL_LOCALE,refetchInterval:false}));
  const machines=createQuery(() => queries.machines());
  const name=$derived(machineName(locale, machineId, machines.data?.machines));
  let unknown=$derived(locale === EXTERNAL_LOCALE && (health.isError || !machineActivityKnown(health.data)));
  let savedSignal=$derived(signal ? {...signal,working:signal.working && !unknown && !completed && working,setting_up:signal.setting_up && !unknown && !completed && working} : undefined);
  // The mark draws nothing new while the machine is away; the reason is read out. The Ticket
  // page and the rail hover show it as text.
  let activityLabel=$derived(completed ? null : machineTicketActivityLabel(health.isError ? undefined : health.data, {...agentHold, locale, conversation_signal: signal}, name));
</script>
<span style="display:contents" data-machine-activity-unknown={unknown || completed ? "true" : undefined}><ConversationSignalMark signal={savedSignal} {conversationId} />{#if activityLabel}<span class="machine-ticket-activity" data-machine-ticket-activity>{activityLabel}</span>{/if}</span>

<style>
  .machine-ticket-activity { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
</style>
