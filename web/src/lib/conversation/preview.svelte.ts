import { createQuery } from "@tanstack/svelte-query";
import { untrack } from "svelte";
import { jsonQuery, queries } from "../queryCatalogue";
import { machineName, machineActivityKnown, EXTERNAL_LOCALE, type TicketLocale } from "../ticketMachines";
import { ConversationViewReader } from "./view/reader.svelte";
import type { ConversationView } from "./wire";
import { resolveModelPicker } from "./modelPicker";
import { askWaitingFor, waitingWords } from "./dockPresentation";
import { preselectedValue } from "./composer";

export type ConversationPreviewSource = {
  visible: boolean;
  target: { kind: "chief" | "manager" | "ticket"; id: string } | null;
  conversationId: string | null;
  locale?: TicketLocale;
  machineId?: string;
};

/** A visible preview reads the same compact live view as the conversation dock.
 * It never fetches transcript pages or marks a conversation as read. */
export function conversationPreview(source: () => ConversationPreviewSource) {
  let reader = $state.raw<ConversationViewReader | null>(null);
  const record = createQuery(() => {
    const current = source();
    return {
      ...jsonQuery<ConversationView>(["conversation-preview", current.conversationId],
        `/api/conversation/conversations/${encodeURIComponent(current.conversationId ?? "")}`),
      enabled: current.visible && current.conversationId !== null,
      retry: false
    };
  });
  const start = createQuery(() => {
    const current = source();
    const target = current.target;
    const query = target?.kind === "ticket" ? queries.ticketConversationStartValues(target.id)
      : target?.kind === "manager" ? queries.managerConversationStartValues(target.id)
      : queries.chiefConversationStartValues();
    return { ...query, enabled: current.visible && target !== null && (current.conversationId === null
      || Boolean(record.data && (record.data.model === null || record.data.reasoning_effort === null))), retry: false };
  });
  const health = createQuery(() => ({ ...queries.executorHealth(source().machineId), enabled: source().visible && source().locale === EXTERNAL_LOCALE }));
  const machines = createQuery(() => ({ ...queries.machines(), enabled: source().visible && source().locale === EXTERNAL_LOCALE }));
  const backends = createQuery(() => {
    const current = source();
    // A Mac Panels cannot reach cannot list its models; asking only earns a 409 each time.
    const unreachableMachine = current.locale === EXTERNAL_LOCALE && (health.isError || !machineActivityKnown(health.data));
    return {
      ...(current.target?.kind === "ticket" ? queries.ticketBackends(current.target.id) : queries.backends()),
      enabled: current.visible && current.target !== null && !unreachableMachine
    };
  });
  const drivers = createQuery(() => queries.drivers());

  const activeConversationId = $derived.by(() => {
    const current = source();
    return current.visible ? current.conversationId : null;
  });
  $effect(() => {
    const id = activeConversationId;
    if (id === null) {
      reader = null;
      return;
    }
    const next = new ConversationViewReader(id, "full", false);
    reader = next;
    void next.connect().catch(() => undefined);
    return () => { next.close(); };
  });
  const turnKey = $derived(reader?.status?.turn_key);
  $effect(() => {
    // Model changes apply when a new turn starts. Refresh once at that boundary,
    // rather than reading the record again for every tool update in its live tail.
    const turn = turnKey;
    if (turn !== undefined && turn !== null) untrack(() => { void record.refetch(); });
  });

  const status = $derived(reader?.status ?? null);
  const unknownMachine = $derived(source().locale === EXTERNAL_LOCALE && (health.isError || !machineActivityKnown(health.data)));
  const running = $derived(!unknownMachine && (status?.activity === "working" || status?.activity === "waiting_for_you" || status?.activity === "background"));
  const modelLabel = $derived.by(() => {
    const values = source().conversationId === null ? start.data : record.data;
    if (!values) return "";
    return resolveModelPicker({ backendKey: values.backend_key, drivers: drivers.data?.drivers,
      model: preselectedValue(values.model, start.data?.model),
      reasoningEffort: preselectedValue(values.reasoning_effort, start.data?.reasoning_effort),
      backends: backends.data ?? [] }).face;
  });
  const activity = $derived.by(() => {
    if (unknownMachine) return `Activity unknown on ${machineName(source().locale, source().machineId, machines.data?.machines)}`;
    if (source().conversationId === null) return "Idle";
    if (!status) return reader?.trouble ? "Activity unknown" : null;
    if (status.activity === null) return "Activity unknown";
    if (status.activity === "waiting_for_you") return waitingWords(askWaitingFor(status));
    if (status.activity === "working" || status.activity === "background") return "Working";
    if (status.activity === "starting") return "Setting up";
    return "Idle";
  });
  return {
    get modelLabel() { return modelLabel; },
    get status() { return status; },
    get reader() { return reader; },
    get activity() { return activity; },
    get running() { return running; },
    get startedAtUnixMilliseconds() { return running ? reader?.workStartedAt ?? null : null; }
  };
}
