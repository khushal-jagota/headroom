import {
  ConversationWireError,
  readBackends,
  type BackendSnapshot
} from "./wire";

export type BackendRefreshAttempt = Readonly<{
  snapshots: BackendSnapshot[] | null;
  error: string | null;
}>;

type BackendSnapshotRequest = () => Promise<BackendSnapshot[]>;

/** Paint the first catalogue, then enrich the backends Panels updates with update advice. */
export async function loadBackendPageSnapshots(
  onOrdinarySnapshots: (snapshots: BackendSnapshot[]) => void | Promise<void>,
  ordinaryRequest: BackendSnapshotRequest = () => readBackends(),
  advisoryRequest: () => Promise<BackendSnapshot[]> = () => readBackends(true)
): Promise<BackendRefreshAttempt> {
  let ordinarySnapshots: BackendSnapshot[];
  try {
    ordinarySnapshots = await ordinaryRequest();
  } catch (problem) {
    return {
      snapshots: null,
      error: problem instanceof ConversationWireError
        ? problem.message
        : problem instanceof Error
          ? problem.message
          : "The request did not succeed."
    };
  }
  await onOrdinarySnapshots(ordinarySnapshots);
  try {
    return {
      snapshots: await advisoryRequest(),
      error: null
    };
  } catch (problem) {
    const advisoryError = problem instanceof ConversationWireError
      ? problem.message
      : problem instanceof Error
        ? problem.message
        : "The request did not succeed.";
    return {
      snapshots: ordinarySnapshots,
      error: advisoryError
    };
  }
}
