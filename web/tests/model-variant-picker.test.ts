import { describe, expect, it } from "vitest";
import { resolveModelPicker } from "../src/lib/conversation/modelPicker";
import type { BackendModel, BackendSnapshot } from "../src/lib/conversation/wire";
import type { ProviderOptionDescriptor } from "../src/lib/usage/contracts/model";
import { DRIVERS } from "./support/drivers";

/** The descriptor the server builds from a model's own effort list. */
function reasoning(efforts: string[]): ProviderOptionDescriptor[] {
  return efforts.length ? [{
    type: "select", id: "reasoning_effort", label: "Reasoning", role: "reasoning",
    options: efforts.map((effort) => ({ id: effort, label: effort }))
  }] : [];
}

function picker(models: BackendModel[], model = "gpt-6.1-sol") {
  return resolveModelPicker({
    backendKey: "codex", model, reasoningEffort: "medium", backends: [], drivers: DRIVERS,
    // Deliberate fixture shape: models carry the server's option_descriptors. These label
    // fixtures declare known support; unknown support is tested below.
    models: models.map((entry) => ({
      ...entry,
      option_descriptors: entry.option_descriptors ?? reasoning(["medium"])
    })),
    backendEffortOptions: ["medium"]
  });
}

function card(overrides: Partial<BackendSnapshot>): BackendSnapshot {
  return {
    backend_key: "codex", installed: true, executable_path: null, version: null, identity: null,
    available_models: [], reasoning_effort_options: [], cached_usage: null, update_advisory: null,
    diagnoses: [], ...overrides
  };
}

describe("current model variants in the shared picker", () => {

  it("keeps aliases and versions separate across provider menus", () => {
    const alias = {
      display_name: "Family", enabled: true, selected_variant: "family",
      resolved_model_id: "family-2", resolved_display_name: "Family 2"
    };
    const view = picker([
      { ...alias, model_id: "first", provider_name: "North", provider_icon_key: "codex", version: [1] },
      { ...alias, model_id: "second", provider_name: "South", provider_icon_key: "claude", version: [2] },
      { model_id: "other", display_name: "Other", enabled: true }
    ], "second");
    expect(view.modelValue).toBe("second");
    expect(view.face).toBe("Family 2 medium");
    expect(view.backendMark).toEqual({ kind: "icon", url: DRIVERS[1].icon.url, picture: false });
    expect(view.providers.map(group => [
      group.name, group.models.map(row => [row.value, row.name])
    ])).toEqual([
      ["North", [["first", "Family 2"]]],
      ["South", [["second", "Family 2"]]],
      ["Other models", [["other", "Other"]]]
    ]);
  });

  it("preserves catalogue labels when the backend supplies no variant metadata", () => {
    const view = picker([{
      model_id: "provider:custom", display_name: "Custom model", enabled: true
    }], "provider:custom");
    expect(view.providers).toEqual([]);
    expect(view.face).toBe("Custom model medium");
    expect(view.models[0].name).toBe("Custom model");
  });

  it.each([
    { resolved: null, readable: null, expected: "Opus medium" },
    { resolved: "opus", readable: null, expected: "Opus medium" },
    { resolved: "unrecognized-model-vNext", readable: null, expected: "unrecognized-model-vNext medium" },
    { resolved: "claude-haiku-4-5-20251001", readable: "Haiku 4.5", expected: "Haiku 4.5 medium", efforts: [] }
  ])("names the resolution from the server, else the raw id: $expected", ({
    resolved, readable, expected, efforts
  }) => {
    const view = picker([{
      model_id: "opus", display_name: "Opus", enabled: true,
      selected_variant: "opus", resolved_model_id: resolved, resolved_display_name: readable,
      ...(efforts ? { option_descriptors: reasoning(efforts) } : {})
    }], "opus");
    expect(view.face).toBe(expected);
    expect(view.modelValue).toBe("opus");
    expect(view.models).toEqual([{ value: "opus", name: expected.replace(/ medium$/, "") }]);
  });
});

describe("drivers, marks and reasoning in the picker", () => {
  it("lists driver marks in order and names a local agent only on its machine", () => {
    const drivers = [...DRIVERS, { ...DRIVERS[0]!, driver_kind: "local", label: "Local", machine_named: true }];
    const input = { drivers, model: null, reasoningEffort: null, backendKey: "codex" };
    const installed = card({ backend_key: "local", available_models: [
      { model_id: "machine-choice", display_name: "My agent", enabled: true }
    ] });
    const view = resolveModelPicker({ ...input, backends: [installed] });
    expect(view.backends.map(({ key, name, mark }) => [key, name, mark.kind])).toEqual([
      ["codex", "Codex", "icon"], ["claude", "Claude", "icon"], ["local", "My agent", "icon"]
    ]);
    expect(view.backendName).toBe("Codex");
    expect(view.backendMark).toEqual(view.backends[0].mark);
    const backends = [card({ backend_key: "local", installed: false })];
    expect(resolveModelPicker({ ...input, backends }).backends.map(b => b.key)).toEqual(["codex", "claude"]);
    expect(resolveModelPicker({ ...input, backends, backendKey: "local" }).backends.at(-1))
      .toMatchObject({ selected: true, unavailableReason: "Local is not installed." });
  });

  it("appends a saved Hermes key with its capitalised name, initials and a reason", () => {
    const view = resolveModelPicker({
      backendKey: "hermes", model: "anthropic:sonnet", reasoningEffort: null, backends: [], drivers: DRIVERS
    });
    const appended = view.backends.at(-1);
    expect(view.backends.map((backend) => backend.key)).toEqual(["codex", "claude", "hermes"]);
    expect(appended).toMatchObject({
      key: "hermes", name: "Hermes", selected: true,
      mark: { kind: "initials", text: "H" },
      unavailableReason: "This backend is not available on this machine."
    });
    expect(view.emptyReason).toBe("Hermes model list is unavailable.");
  });

  it("offers no reasoning for a card without efforts, even with a stored effort", () => {
    const plain = card({
      backend_key: "codex", reasoning_effort_options: [],
      available_models: [{ model_id: "plain-model", display_name: "Plain model", enabled: true,
        reasoning_effort_options: null, option_descriptors: [] }],
      default_model_id: "plain-model"
    });
    const view = resolveModelPicker({
      backendKey: "codex", model: "plain-model", reasoningEffort: "high", backends: [plain], drivers: DRIVERS
    });
    expect(view.offersReasoning).toBe(false);
    expect(view.efforts).toEqual([]);
    expect(view.effortFace).toBe("");
    expect(view.face).toBe("Plain model");
  });

  it("keeps a stored effort word while no catalogue has been read", () => {
    const view = resolveModelPicker({
      backendKey: "codex", model: "gpt-6.1-sol", reasoningEffort: "high", backends: [], drivers: DRIVERS
    });
    expect(view.offersReasoning).toBe(true);
    expect(view.face).toBe("gpt-6.1-sol high");
  });

  it("takes the effort rows from the model's reasoning descriptor", () => {
    const view = picker([{
      model_id: "gpt-6.1-sol", display_name: "GPT 6.1 Sol", enabled: true,
      option_descriptors: reasoning(["low", "high"])
    }]);
    expect(view.offersReasoning).toBe(true);
    expect(view.efforts).toEqual([{ value: "low", name: "low" }, { value: "high", name: "high" }]);
  });
});

it("offers the highest enabled version of each variant and keeps older exact choices reachable", () => {
  const view = picker([
    {model_id:"gpt-6-sol", display_name:"GPT-6 Sol", enabled:true, selected_variant:"sol", version:[6]},
    {model_id:"gpt-6.1-sol", display_name:"GPT-6.1 Sol", enabled:true, selected_variant:"sol", version:[6,1]},
    {model_id:"gpt-6-astra", display_name:"GPT-6 Astra", enabled:true, selected_variant:"astra", version:[6]},
    {model_id:"gpt-7-sol", display_name:"GPT-7 Sol", enabled:false, selected_variant:"sol", version:[7]},
    {model_id:"unversioned", display_name:"Next model", enabled:true, selected_variant:"sol", version:[]}
  ], "gpt-6-sol");
  expect(view.models.map(row => row.value)).toEqual(["gpt-6.1-sol", "gpt-6-astra", "unversioned"]);
  expect(view.olderModels).toEqual([{value:"gpt-6-sol", name:"GPT-6 Sol"}]);
  expect(view.modelValue).toBe("gpt-6-sol");
});

describe("the picker's model list", () => {
  const model = (model_id: string): BackendModel => ({ model_id, display_name: null } as BackendModel);

  it("lists only the catalogue's models, with no extra row for the current model", () => {
    const view = resolveModelPicker({
      backendKey: "claude", drivers: [], model: "claude-opus-5-5", reasoningEffort: "high",
      backends: [], backendLocked: true, models: [model("other-model")]
    });
    expect(view.models.map((choice) => choice.value)).toEqual(["other-model"]);
  });
});
