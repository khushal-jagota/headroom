/** Copy defined values from an explicit environment source. */
export function copy_environment(
  source: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(source).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

/** Separate installations own separate Worker service and slice names. */
export function worker_unit_prefix(env: Readonly<NodeJS.ProcessEnv> = process.env): string {
  const prefix = env.PLAN_WORKER_UNIT_PREFIX ?? 'panels-worker-';
  if (!/^panels-(?:[a-z0-9]+-)+(?![\s\S])/.test(prefix))
    throw new Error('Invalid Worker unit prefix');
  return prefix;
}

/** Socket routing and child authority are explicit inputs of the Mac CLI. */
export function executor_client_settings(env: Readonly<NodeJS.ProcessEnv> = process.env) {
  return {
    root: env.PLAN_EXECUTOR_ROOT,
    child_id: env.PLAN_EXECUTOR_CHILD_ID ?? null,
    capability: env.PLAN_EXECUTOR_CAPABILITY ?? null,
  };
}
