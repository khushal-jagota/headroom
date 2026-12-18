/** How one event contributes to a conversation read. */
import type { ViewRowKind } from './contracts.ts';
export type LookupKind =
  | 'tool'
  | 'permission'
  | 'user_input'
  | 'sender_message'
  | 'credential_request'
  | 'background_task';
export interface EventEffect {
  row_kind: ViewRowKind | null;
  focus_visible: boolean;
  /** Team shows everything Focus shows, and more. */
  team_visible: boolean;
  lookup_kind: LookupKind | null;
  lookup_id: string | null;
  settlement: boolean;
  opens_turn: boolean;
  sender_message_id: string | null;
  reconciles_sequence: number | null;
}
