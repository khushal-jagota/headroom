/** T3 names and grouping, with only the fields Panels reads. Drivers declare their session and turn behavior. */
export interface BackendCapabilities {
  readonly sessions: {
    /** The driver sends the Worker role as session instructions on start and resume. */
    readonly providesWorkerRole?: boolean;
    /** Wait for a verified reload before dispatch. Keep queued prompts on hold if it fails. */
    readonly requiresVerifiedResume?: boolean;
    /** A running session can take a new model without a restart. */
    readonly supportsModelSwitchInSession: boolean;
    /** The child fixes Dangerous mode when it starts, so a change to the switch needs a fresh child. */
    readonly fixesDangerousModeAtStart?: boolean;
  };
  readonly turns: {
    /** A prompt can steer the active turn. */
    readonly supportsActiveSteering: boolean;
    /** A later prompt must wait for the native cancellation result. */
    readonly requiresCancellationResult?: boolean;
    readonly wakesOnBackgroundCompletion: boolean;
  };
}

/**
 * What every child of the shared ACP base can do. It sets the model and reasoning effort through
 * session config options in a running session, and it has no steer: a steer is refused with
 * `backend_cannot_steer` and the message waits for the next prompt.
 */
export const ACP_CHILD_CAPABILITIES: BackendCapabilities = {
  sessions: { supportsModelSwitchInSession: true },
  turns: {
    requiresCancellationResult: true,
    supportsActiveSteering: false,
    wakesOnBackgroundCompletion: false,
  },
};
