import { SvelteMap } from "svelte/reactivity";
import { readConversationSessionValue } from "./managerPersistence";
import type { SendOwner } from "./ownerSend";

/** The words somebody typed and has not sent.
 *
 * They live outside the component that draws them, because the component can be taken
 * away by anything above it — a brief disconnection, a reload, a pane that is rebuilt —
 * and words that were never sent cannot be recovered by retrying anything.
 */
const PREFIX = "panels:composer-draft:";

export function readComposerDraft(key: string): string {
  try {
    return readConversationSessionValue(PREFIX, key) ?? "";
  } catch {
    return "";
  }
}

export function writeComposerDraft(key: string, text: string): void {
  try {
    if (text === "") window.sessionStorage.removeItem(PREFIX + key);
    else window.sessionStorage.setItem(PREFIX + key, text);
  } catch {
    // A browser that refuses storage still composes. It only loses the safety net.
  }
}

/** Review, the workspace and file previews address the same recipient. */
export function messageDraftKey(owner: SendOwner): string {
  if (owner.kind === "chief") return "owner:chief";
  return `owner:${owner.kind}:${owner.id}`;
}

// A card and its file bar can be on screen together. Edits reach both immediately.
// Session storage also carries them across a reload.
const edits = new SvelteMap<string, string>();

export function textDraft(key: string) {
  return {
    get text(): string {
      return edits.get(key) ?? readComposerDraft(key);
    },
    set text(value: string) {
      writeComposerDraft(key, value);
      // Clearing a draft restored from storage must also notify every open editor.
      if (!value && edits.has(key)) edits.delete(key);
      else edits.set(key, value);
    },
    clearSubmitted(submitted: string) {
      if (submitted && this.text === submitted) this.text = "";
    }
  };
}
