/** The JSON projection of `GET /api/updates`. The server's view contracts own its shape. */
import type { UpdateStatusView } from "../../../../server/environments/updates/view_contracts";
export type {
  MachineUpdateState, UpdateInterruption, UpdateState, UpdateAction, UpdateAttemptState,
  UpdateCardView, UpdateCardMachine, UpdateCardExperience, UpdateAttemptView,
} from "../../../../server/environments/updates/view_contracts";

/** A server older than this page sends no card, for example after a rollback. */
export type UpdateStatus = Omit<UpdateStatusView, "card"> & { card?: UpdateStatusView["card"] };

export type InstallUpdateBody = { app_sha: string };
