import { describe, expect, it } from "vitest";
import { buildLifecycle, fieldIsPassedFor } from "../src/lib/lifecycle";
const lifecycle = buildLifecycle({ worker_type:"coding", label:"Coding", stages:[
  { id:"needs_brief", label:"Brief", gating_field:"brief", is_terminal:false, ownership_mode:"worker" },
  { id:"needs_plan", label:"Plan", gating_field:"plan", is_terminal:false, ownership_mode:"worker" },
  { id:"needs_implementation", label:"Implementation", gating_field:"implementation", is_terminal:false, ownership_mode:"worker" },
  { id:"done", label:"Done", gating_field:null, is_terminal:true, ownership_mode:null }
], fields:[{ id:"brief", label:"Brief" },{ id:"plan", label:"Plan" },{ id:"implementation", label:"Implementation" }], advance:{}, ceiling_range:[], default_ceiling:"needs_plan", worker_profile_id:"coding", default_backend:"codex", default_model:null, default_reasoning_effort:null });
describe("Ticket steps", () => {
  it("keeps all steps in order but enables editing only on passed steps", () => {
    expect(lifecycle.fieldIds).toEqual(["brief", "plan", "implementation"]);
    const editable = (stage: string) => lifecycle.fieldIds.filter(field => fieldIsPassedFor(lifecycle, field, stage));
    expect(editable("needs_plan")).toEqual(["brief"]);
    expect(editable("done")).toEqual(lifecycle.fieldIds);
  });
});
