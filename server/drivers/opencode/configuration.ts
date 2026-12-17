import { RequestError } from '@agentclientprotocol/sdk/unstable';

export function configuration(
  environment: Readonly<NodeJS.ProcessEnv>,
): (readonly [string, string])[] {
  return [
    'OPENCODE_CONFIG_DIR',
    'OPENCODE_CONFIG',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_STATE_HOME',
  ].flatMap((name) => (environment[name] ? [[name, environment[name]] as const] : []));
}

export function sign_in_error(error: unknown): string | null {
  return error instanceof RequestError && error.code === -32000
    ? 'OpenCode requires provider authentication. Run `opencode auth login` on this machine.'
    : null;
}
