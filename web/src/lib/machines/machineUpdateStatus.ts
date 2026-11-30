import type { MachineStatus } from "../ticketMachines";

type Update = NonNullable<MachineStatus["update"]>;

const labels: Record<Update["phase"], string> = {
  waiting: "waits to update",
  downloading: "downloads the update",
  ready_to_restart: "is ready to update",
  current: "is current",
  failed: "update failed",
  reverted: "returned to its previous version",
  unavailable: "needs a manual update",
};

export const machineUpdateStatusLabel = (update: Update, name = "Machine"): string => `${name} ${labels[update.phase]}`;

export function machineUpdateNeedsAttention(update: MachineStatus["update"]): boolean {
  return Boolean(update && ["failed", "reverted", "unavailable"].includes(update.phase));
}

/** A Mac update reports these phases without announcing a change, so its readers poll while one runs. */
export function machineUpdateInProgress(update: MachineStatus["update"]): boolean {
  return Boolean(update && ["waiting", "downloading", "ready_to_restart"].includes(update.phase));
}
