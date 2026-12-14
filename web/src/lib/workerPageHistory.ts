import { fieldIsPassedFor, type Lifecycle } from "./lifecycle";
import type { TicketDetail } from "./types";

/** Brief defines the work. Only the results that follow it count toward progress. */
export function workerPageHistory(lifecycle: Lifecycle, detail: TicketDetail) {
  const passed = (field: string) => fieldIsPassedFor(lifecycle, field, detail.stage);
  const steps = lifecycle.fieldIds.filter(field => field !== "brief");
  return {
    settledBrief: lifecycle.fieldIds.includes("brief") && passed("brief"),
    steps,
    completedCount: steps.filter(passed).length
  };
}
