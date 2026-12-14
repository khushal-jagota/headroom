import { describe, expect, it } from "vitest";
import { buildLifecycle } from "../src/lib/lifecycle";
import { workerPageHistory } from "../src/lib/workerPageHistory";
import type { TicketDetail } from "../src/lib/types";
const lifecycle = buildLifecycle({ worker_type:"coding", label:"Coding", stages:[
  { id:"needs_brief", label:"Brief", gating_field:"brief", is_terminal:false, ownership_mode:"worker" },
  { id:"needs_plan", label:"Plan", gating_field:"plan", is_terminal:false, ownership_mode:"worker" },
  { id:"needs_implementation", label:"Implementation", gating_field:"implementation", is_terminal:false, ownership_mode:"worker" },
  { id:"done", label:"Done", gating_field:null, is_terminal:true, ownership_mode:null }
], fields:[{ id:"brief", label:"Brief" },{ id:"plan", label:"Plan" },{ id:"implementation", label:"Implementation" }], advance:{}, ceiling_range:[], default_ceiling:"needs_plan", worker_profile_id:"coding", default_backend:"codex", default_model:null, default_reasoning_effort:null });
const history = (stage: string) => workerPageHistory(lifecycle, { stage } as TicketDetail);
describe("Ticket progress", () => {
  it("shows a settled Brief separately without credit for the first work step", () => {
    expect(history("needs_brief").settledBrief).toBe(false);
    expect(history("needs_plan")).toEqual({ settledBrief: true, steps: ["plan", "implementation"], completedCount: 0 });
  });
  it("counts completed work from the saved workflow through Done", () => {
    expect(history("needs_implementation").completedCount).toBe(1);
    expect(history("done")).toEqual({ settledBrief: true, steps: ["plan", "implementation"], completedCount: 2 });
  });
});
