import { appPreview, panelsOrigin } from "./appPreview";
import {
  previewQuery,
  targetFromPreviewQuery,
  type ViewerTarget
} from "./filePreview";

export type WorkspaceView = "tickets" | "managers";

export type WorkspaceSelection =
  | { kind: "none" }
  | { kind: "chief" }
  | { kind: "ticket"; id: string; openedFromManagerId?: string }
  | { kind: "manager"; id: string };

// The whole address: what the pane shows, which list the rail shows, and the artifact its reader has open. Nothing else decides any of them.
export type WorkspaceAddress = {
  selection: WorkspaceSelection;
  view: WorkspaceView;
  // The file that the selected Ticket or Chief reader shows in place of its document.
  openFile: ViewerTarget | null;
  selectedConversationId?: string | null;
};

// What the rail draws, read off the address alone.
export type WorkspaceOpening = {
  view: WorkspaceView;
  // The Item drawn open. A Ticket opened from inside an Item keeps its Item open.
  openManagerId: string | null;
  // Exactly one row carries the selected mark, and it is what the pane shows.
  markedManagerId: string | null;
  markedTicketId: string | null;
  chiefMarked: boolean;
};

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

// The empty Workspace and a Ticket that names no Item belong to Tickets. Selections
// with Item context belong to Managers. An address only carries `?view=` when the
// reader asked for the other one.
export function impliedWorkspaceView(selection: WorkspaceSelection): WorkspaceView {
  if (selection.kind === "none") return "tickets";
  if (selection.kind === "ticket" && !selection.openedFromManagerId) return "tickets";
  return "managers";
}

function parseSelection(segments: string[]): WorkspaceSelection | null {
  if (segments.length === 1) return { kind: "none" };
  if (segments[1] === "chief-of-staff" && segments.length === 2) {
    return { kind: "chief" };
  }
  if (["manager", "item"].includes(segments[1]) && segments[2]) {
    if (segments.length === 3) return { kind: "manager", id: decodeSegment(segments[2]) };
    if (segments.length === 4) {
      return {
        kind: "ticket",
        id: decodeSegment(segments[3]),
        openedFromManagerId: decodeSegment(segments[2])
      };
    }
    return null;
  }
  if (["manager", "item"].includes(segments[1])) return null;
  if (segments.length === 2) {
    return { kind: "ticket", id: decodeSegment(segments[1]) };
  }
  return null;
}

export function parseWorkspaceAddress(hash: string): WorkspaceAddress | null {
  const text = hash.replace(/^#/, "");
  const queryIndex = text.indexOf("?");
  const path = queryIndex >= 0 ? text.slice(0, queryIndex) : text;
  const query = queryIndex >= 0 ? text.slice(queryIndex + 1) : "";
  const segments = path.split("/").filter(Boolean);
  if (segments[0] !== "workspace") return null;
  const selection = parseSelection(segments);
  if (selection === null) return null;
  const params = new URLSearchParams(query);
  const asked = params.get("view");
  const view = asked === "items" ? "managers" : asked === "tickets" || asked === "managers" ? asked : null;
  let openFile: ViewerTarget | null = null;
  if (selection.kind === "ticket" || selection.kind === "chief") {
    openFile = params.get("source") === "app"
      ? appPreview(params.get("url"), panelsOrigin()) : targetFromPreviewQuery(params);
  }
  return { selection, view: view ?? impliedWorkspaceView(selection), openFile,
    ...(params.get("conversation") ? {selectedConversationId: params.get("conversation")} : {}) };
}

export function workspaceAddress(
  selection: WorkspaceSelection,
  view?: WorkspaceView,
  openFile?: ViewerTarget | null,
  selectedConversationId?: string | null
): string {
  const path = selectionPath(selection);
  const parts: string[] = [];
  if (selectedConversationId) parts.push(`conversation=${encodeURIComponent(selectedConversationId)}`);
  if (view && view !== impliedWorkspaceView(selection)) parts.push(`view=${view}`);
  if (openFile && (selection.kind === "ticket" || selection.kind === "chief")) parts.push(previewQuery(openFile));
  return parts.length === 0 ? path : `${path}?${parts.join("&")}`;
}

function selectionPath(selection: WorkspaceSelection): string {
  if (selection.kind === "none") return "#/workspace";
  if (selection.kind === "chief") return "#/workspace/chief-of-staff";
  if (selection.kind === "manager") {
    return `#/workspace/manager/${encodeURIComponent(selection.id)}`;
  }
  if (selection.openedFromManagerId) {
    return `#/workspace/manager/${encodeURIComponent(selection.openedFromManagerId)}/${encodeURIComponent(selection.id)}`;
  }
  return `#/workspace/${encodeURIComponent(selection.id)}`;
}

/** The address this one should have been, when its bare id names a manager.
 *
 * The grammar cannot tell one bare id from another, so `#/workspace/<id>` is read as a
 * Ticket. A link of that shape pointing at a manager therefore opened the Ticket
 * page and said "ticket not found", while four of the six requests behind it asked Ticket
 * questions about a manager id. Each answered 404 in 96 bytes and was retried a
 * second later, and then again on every later reconciliation, because a 404 carries no
 * revision and so always looks like it changed.
 *
 * The browser can tell, because the navigation publication holds that manager. So
 * this is answered where the answer is known rather than guessed at in the grammar.
 *
 * The corrected address does not carry the original's view. That view was implied by the
 * misreading - a bare Ticket implies the Tickets list - so keeping it would pin the
 * manager's own address to the wrong list. Returns null when there is nothing to
 * correct, which is every ordinary address.
 */
export function correctedWorkspaceAddress(
  address: WorkspaceAddress,
  namesAnManager: (id: string) => boolean
): string | null {
  const selection = address.selection;
  // An id that arrived as item/<item>/<ticket> is already unambiguous.
  if (selection.kind !== "ticket" || selection.openedFromManagerId) return null;
  if (!namesAnManager(selection.id)) return null;
  return workspaceAddress({ kind: "manager", id: selection.id });
}

export function whatTheAddressOpens(address: WorkspaceAddress): WorkspaceOpening {
  const selection = address.selection;
  const openedFromManagerId =
    selection.kind === "ticket" ? selection.openedFromManagerId ?? null : null;
  return {
    view: address.view,
    openManagerId: selection.kind === "manager" ? selection.id : openedFromManagerId,
    markedManagerId: selection.kind === "manager" ? selection.id : null,
    markedTicketId: selection.kind === "ticket" ? selection.id : null,
    chiefMarked: selection.kind === "chief"
  };
}
