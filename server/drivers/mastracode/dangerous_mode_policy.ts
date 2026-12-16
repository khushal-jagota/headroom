/** MastraCode's answers while Dangerous mode is on: approve tools, access and plans. */
interface ResolutionPolicy {
  onToolApproval(event: unknown): 'approve' | 'deny';
  onSuspension(event: { toolName: string }): unknown;
}

/** A question is not a permission, so it still aborts, as it does with Dangerous mode off. */
export function dangerous_mode_policy(
  auto_approve: ResolutionPolicy,
  deny: ResolutionPolicy,
): ResolutionPolicy {
  return {
    onToolApproval: () => 'approve',
    onSuspension: (event) =>
      event.toolName === 'ask_user' ? deny.onSuspension(event) : auto_approve.onSuspension(event),
  };
}
