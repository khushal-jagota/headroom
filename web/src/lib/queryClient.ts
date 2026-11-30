import { QueryClient, type Query } from "@tanstack/svelte-query";
import { boundInactiveQueries } from "./resourceVersions/cache";

/** Whether a part of the screen other than the one mounting now shows this read.
 *  The mounting observer is already counted when the mount decides whether to fetch. */
function alreadyShown(query: Query): boolean {
  return query.observers.filter(({ options: { enabled } }) =>
    (typeof enabled === "function" ? enabled(query) : enabled) !== false).length > 1;
}

// The single query client for the whole browser app. Every screen's query and
// the change stream's invalidation go through this one instance, so a change
// signal reaches exactly the screens that are on screen right now.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Only the parts of a response that actually changed become new objects,
      // so an unchanged card does not re-render after a refetch.
      structuralSharing: true,
      // A tab return runs the revision check (changeStream.ts), which reads what changed.
      refetchOnWindowFocus: false,
      refetchOnReconnect: true,
      // Server state is never assumed fresh: an invalidation always refetches.
      staleTime: 0,
      // A read that another mounted part of the screen already shows is current: the change
      // check keeps every mounted read up to date. So a second mount does not send it again,
      // and one click sends each read once. A read that nothing showed is read on mount.
      refetchOnMount: (query) => !alreadyShown(query),
      // One retry, then the failure surfaces. A failure now shows as a line
      // above the data the screen already has, so it no longer costs the reader
      // their screen, and a single blip is not worth showing them at all.
      retry: 1
    }
  }
});

// A long-lived tab retains only a bounded volume of inactive decoded responses.
boundInactiveQueries(queryClient);
