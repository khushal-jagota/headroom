/** Which of the conversation items' icons a kind of tool call draws. A kind the design
 *  draws no icon for keeps the tool's own glyph. */
import type { ToolGlyphKind } from "../../../lib/conversation/toolRunKind";
import type { ItemIconName } from "./ItemIcon.svelte";

const TOOL_ICONS: Partial<Record<ToolGlyphKind, ItemIconName>> = {
  read: "read",
  search: "search",
  execute: "exec",
  edit: "edit"
};

export function toolIcon(kind: ToolGlyphKind, iconPaths: readonly string[]): { icon?: ItemIconName; glyph: { paths: readonly string[] } | null } {
  const icon = TOOL_ICONS[kind];
  return icon === undefined ? { glyph: { paths: iconPaths } } : { icon, glyph: null };
}
