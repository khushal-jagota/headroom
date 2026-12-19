/** The executor protocol predates done_at. Only the name differs on the wire. */
import type { WorkspaceState } from '../ticket_workspaces/contracts.ts';
import type { WorkspaceState as WireState } from './wire.generated.ts';

export function workspace_to_wire({ ticket_id, done_at, deleted }: WorkspaceState): WireState {
  return { ticket_id, ended_at: done_at, deleted };
}
export function workspace_from_wire({ ticket_id, ended_at, deleted }: WireState): WorkspaceState {
  return { ticket_id, done_at: ended_at, deleted };
}
