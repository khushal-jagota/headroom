/**
 * Where a Ticket's files live. Every Ticket has one folder in a Tickets root: the home's served
 * root, or the machine's own root for a Ticket that runs on a joined machine. Inside it,
 * `artifacts/` holds the files a reviewer reads, and the only files that transfer to the home.
 * `worktree/` is the private checkout. The server, the executor and the Worker's role text all
 * take these paths from here.
 */
import { dirname, join } from 'node:path';

export const ARTIFACTS_DIRECTORY = 'artifacts';
export const BUILD_CACHE_DIRECTORY = 'build-cache';
export const WORKTREE_DIRECTORY = 'worktree';

export function ticket_folder(tickets_root: string, ticket_id: string): string {
  return join(tickets_root, ticket_id);
}
export function ticket_artifacts_folder(ticket_folder_path: string): string {
  return join(ticket_folder_path, ARTIFACTS_DIRECTORY);
}
export function ticket_worktree(ticket_folder_path: string): string {
  return join(ticket_folder_path, WORKTREE_DIRECTORY);
}
/** The address at which the home serves a file in a Ticket's `artifacts/` folder. */
export function served_ticket_link(ticket_id: string, artifact_path: string): string {
  return `/files/tickets/${ticket_id}/${ARTIFACTS_DIRECTORY}/${artifact_path}`;
}
/** Retired Ticket folders wait here, beside the Tickets root, until they are removed. */
export function retired_ticket_folders(tickets_root: string): string {
  return join(dirname(tickets_root), '.ticket-retired');
}
/** The machine that owns a Tickets root, recorded beside it. */
export function workspace_machine_marker(ticket_folder_path: string): string {
  return join(dirname(dirname(ticket_folder_path)), '.workspace-machine-id');
}
