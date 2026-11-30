/** The JSON projection of `GET /api/updates`. The server's view contracts own its shape. */
export type {
  MachineUpdateState, UpdateInterruption, UpdateState, UpdateAction, UpdateAttemptState,
  UpdateCardView, UpdateCardMachine, UpdateStatusView as UpdateStatus,
} from "../../../../server/environments/updates/view_contracts";

export type InstallUpdateBody = { app_sha: string };
