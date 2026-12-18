import type { QueryKey } from "@tanstack/svelte-query";
import { queries } from "./queryCatalogue";
import { queryClient } from "./queryClient";
import { holderPageQuery } from "./pageKit/holderEditing";
import { cachedImport, importSettled } from "./lazyViews";
import { navigationWindow } from "./navigation/presentation";
import type { NavigationApplication } from "./navigation/application.svelte";
import type { ViewOwner, ViewWindowRequest } from "./navigation/contracts";
import { TICKETS_CARD_ACTIVE_GROUPS, ticketsCardGroupOpen, ticketsCardWindow } from "./ticketsCard";
import { EXTERNAL_LOCALE } from "./ticketMachines";
import type { WorkItemTicketGroupKey } from "./workItemPresentation";
import { whatTheAddressOpens, type WorkspaceAddress, type WorkspaceOpening } from "./workspaceAddress";

// What a page in the workspace reads before its body can draw whole, in one place. The pointer
// on a link starts these reads. A page changes at the click and draws its head from what the
// sidebar already holds. Its body waits for these reads and then comes in one piece, so it does
// not fill in part by part and shows no placeholder for a short wait.

export const ticketView = () => cachedImport("./TicketRoute.svelte", () => import("../routes/TicketRoute.svelte"));
export const managerView = () => cachedImport("../components/ManagerWorkspace.svelte", () => import("../components/ManagerWorkspace.svelte"));

/** The page an address shows: another view or file on the same page is the same page. */
export function pageOf(address: WorkspaceAddress): string {
  const opening = whatTheAddressOpens(address);
  if (opening.markedTicketId) return `ticket:${opening.markedTicketId}`;
  if (opening.openManagerId) return `manager:${opening.openManagerId}`;
  return opening.chiefMarked ? "chief" : "none";
}

export type PageReads = {
  /** Everything is already here, so the page can draw now. */
  ready: boolean;
  /** Settles when everything is here. It never rejects: a failed read is the page's to show. */
  done: Promise<void>;
  /** Stop waiting: the reader went somewhere else. */
  cancel: () => void;
};

type Read = { queryKey: QueryKey; queryFn?: unknown; staleTime?: unknown };
const AHEAD_DEMAND = "page-ahead";

function has(options: Read): boolean {
  return queryClient.getQueryData(options.queryKey) !== undefined;
}
// A read under ten seconds old is not sent again, nor one its query keeps for longer.
function fetched(options: Read): Promise<unknown> {
  const kept = typeof options.staleTime === "number" ? options.staleTime : 0;
  return queryClient.prefetchQuery({ ...(options as Parameters<typeof queryClient.prefetchQuery>[0]), staleTime: Math.max(10_000, kept) });
}
function artifactReads(kind: "ticket" | "manager", id: string): Read[] {
  return [queries.artifactCatalogSummary(kind, id), queries.artifactCatalogCount(kind, id)];
}

/** The Tickets card of a Manager's or the Chief's page, as ManagerChildren first asks for it:
 * every group's count, then the rows of the groups that start open. */
function ticketsCardWindows(navigation: NavigationApplication, owner: ViewOwner): { ready: boolean; next: ViewWindowRequest[] } {
  const effective = navigation.selectors.effective;
  const view = effective ? navigation.presentationFor(effective) : undefined;
  const groups: { key: WorkItemTicketGroupKey; filter: ViewWindowRequest["child_filter"]; group: ViewWindowRequest["group"] }[] = [
    ...TICKETS_CARD_ACTIVE_GROUPS.map(({ key }) => ({ key, filter: "active" as const, group: key })),
    { key: "backlog", filter: "backlogged", group: "all" }, { key: "done", filter: "done", group: "all" }];
  const windows = groups.map((group) => ({ ...group, window: navigationWindow(view, "children", owner, group.filter, group.group) }));
  const answered = windows.every(({ key, window }) => window !== undefined
    && (!ticketsCardGroupOpen(key, {}) || window.total === 0 || window.request.limit > 0));
  return { ready: answered, next: windows.map(({ key, window }) => ticketsCardWindow(owner, key, window?.total ?? 0, ticketsCardGroupOpen(key, {}))) };
}

const settled = (): PageReads => ({ ready: true, done: Promise.resolve(), cancel: () => {} });

// One page's windows are asked for ahead at a time: the latest page the reader reached.
let stopAhead = () => {};

function ticketsCardRead(navigation: NavigationApplication | undefined, owner: ViewOwner): PageReads {
  if (!navigation || ticketsCardWindows(navigation, owner).ready) return settled();
  stopAhead();
  let stop = () => {};
  const done = new Promise<void>((resolve) => {
    let asked = "";
    let finished = false;
    const unsubscribe = navigation.owner.subscribe(() => {
      if (finished) return;
      const windows = ticketsCardWindows(navigation, owner);
      if (windows.ready) { finished = true; queueMicrotask(unsubscribe); resolve(); return; }
      const key = JSON.stringify(windows.next);
      if (key === asked) return;
      asked = key;
      navigation.owner.setDemand(AHEAD_DEMAND, { windows: windows.next });
    });
    stop = () => { if (!finished) { finished = true; unsubscribe(); resolve(); } };
    stopAhead = stop;
  });
  return { ready: false, done, cancel: () => stop() };
}

/** The page has drawn and asks for its own windows: the reads made ahead of it can go. */
export function releasePageAhead(navigation: NavigationApplication | undefined): void {
  navigation?.owner.setDemand(AHEAD_DEMAND, undefined);
}

export function readPage(opening: Pick<WorkspaceOpening, "markedTicketId" | "openManagerId" | "chiefMarked">, navigation: NavigationApplication | undefined): PageReads {
  const reads: Read[] = [];
  const waits: PageReads[] = [];
  const module = (load: () => Promise<unknown>, key: string) => {
    void load();
    waits.push({ ready: importSettled(key), done: load().then(() => undefined, () => undefined), cancel: () => {} });
  };
  if (opening.markedTicketId) {
    const id = opening.markedTicketId;
    module(ticketView, "./TicketRoute.svelte");
    reads.push(queries.workspaceTicket(id), ...artifactReads("ticket", id));
    // The composer names the model it will send to, so its choices are read with the page.
    const startValues = queries.ticketConversationStartValues(id);
    reads.push(startValues);
    const effective = navigation?.selectors.effective;
    const masthead = effective ? navigation?.presentationFor(effective).ticketMastheadsById.get(id) : undefined;
    if (masthead && masthead.locale !== EXTERNAL_LOCALE) {
      const backends = () => {
        const values = queryClient.getQueryData<{ body: { workspace_folder?: string; workspace_path_policy?: unknown } }>(startValues.queryKey)?.body;
        return values?.workspace_folder === undefined ? undefined
          : queries.ticketBackends(id, [masthead.machine_id, masthead.locale, values.workspace_folder, values.workspace_path_policy]);
      };
      const now = backends();
      waits.push({ ready: now !== undefined && has(now),
        done: fetched(startValues).then(() => { const read = backends(); return read && fetched(read); }).then(() => undefined), cancel: () => {} });
    }
  } else if (opening.openManagerId) {
    const id = opening.openManagerId;
    module(managerView, "../components/ManagerWorkspace.svelte");
    // The composer names the model it will send to, from the backends list.
    reads.push(queries.managerWorkspaceContent(id), holderPageQuery({ kind: "manager", id }),
      queries.managerConversationStartValues(id), queries.backends(), ...artifactReads("manager", id));
    waits.push(ticketsCardRead(navigation, { kind: "manager", id }));
  } else if (opening.chiefMarked) {
    reads.push(queries.chiefSettings(), holderPageQuery({ kind: "chief", id: "chief" }), queries.chiefConversationStartValues(), queries.backends());
    waits.push(ticketsCardRead(navigation, { kind: "chief", id: "chief" }));
  }
  const ready = reads.every(has) && waits.every((wait) => wait.ready);
  const done = Promise.all([...reads.map(fetched), ...waits.map((wait) => wait.done)]).then(() => undefined, () => undefined);
  return { ready, done, cancel: () => waits.forEach((wait) => wait.cancel()) };
}
