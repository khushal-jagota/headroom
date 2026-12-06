import type { PageMenuEntry } from "../contracts";

/** An open conversation's options, as rows of the page's ••• menu in the wide layout. A
 *  read-only conversation offers no action that changes it: only its earlier conversations
 *  and where its agent works. */
export function conversationMenuRows(conversation: {
  readOnly: boolean;
  /** A turn is open and the conversation can stop it. */
  stoppable: boolean;
  hasHistory: boolean;
  workspaceFolder: string | null;
}, actions: {
  stop: () => void;
  startNew: () => void;
  openHistory: () => void;
  copyWorkspace: (folder: string) => void;
}): PageMenuEntry[] {
  const rows: PageMenuEntry[] = [];
  if (!conversation.readOnly) {
    if (conversation.stoppable) rows.push({ id: "conversation-stop", label: "Stop the agent", run: actions.stop });
    rows.push({ id: "conversation-new", label: "New conversation", confirm: "Confirm — this ends the current one", run: actions.startNew });
  }
  if (conversation.hasHistory) rows.push({ id: "conversation-history", label: "Earlier conversations…", run: actions.openHistory });
  const folder = conversation.workspaceFolder;
  if (folder) rows.push({ id: "conversation-workspace", label: "Copy workspace path", value: folder, run: () => actions.copyWorkspace(folder) });
  return rows;
}
