/**
 * The sidebar Usage card shows each account's windows in groups by model: the windows with no
 * model first, under the account's head, then each model under its own heading. The heading
 * names the model, so each row drops the " · {model}" ending from its label.
 */
import type { UsageAccountWindow } from "./usageAccounts";

export type UsageWindowRow = { readonly window: UsageAccountWindow; readonly label: string };
export type UsageWindowGroup = { readonly model_scope: string | null; readonly rows: readonly UsageWindowRow[] };

/** Groups in the server's order, with the unscoped group first; rows keep the server's order. */
export function usageWindowGroups(windows: readonly UsageAccountWindow[]): UsageWindowGroup[] {
  const groups = new Map<string | null, UsageWindowRow[]>([[null, []]]);
  for (const window of windows) {
    const rows = groups.get(window.model_scope) ?? [];
    groups.set(window.model_scope, rows);
    rows.push({ window, label: usageWindowRowLabel(window) });
  }
  return [...groups].filter(([, rows]) => rows.length).map(([model_scope, rows]) => ({ model_scope, rows }));
}

/** "7 days · Fable" under the Fable heading reads "7 days". A label without that ending stays whole. */
export function usageWindowRowLabel(window: Pick<UsageAccountWindow, "label" | "model_scope">): string {
  const ending = window.model_scope === null ? null : ` · ${window.model_scope}`;
  return ending !== null && window.label.endsWith(ending) && window.label.length > ending.length
    ? window.label.slice(0, -ending.length)
    : window.label;
}
