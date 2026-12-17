import type { DriverManifest } from './manifest.ts';

// Launcher settings can include provider keys. Only conversations opt into them.
export function driver_environment(
  source: Readonly<NodeJS.ProcessEnv>,
  home?: DriverManifest['home'],
  settings: readonly string[] = [],
): Record<string, string> {
  const environment: Record<string, string> = {};
  const names = ['HOME', 'LOGNAME', 'PATH', 'SHELL', 'TERM', 'USER', ...settings];
  if (home) names.push(home.environment_name, ...(home.extra_environment_names ?? []));
  for (const name of names) {
    const value = source[name];
    if (value !== undefined) environment[name] = value;
  }
  return environment;
}

export function conversation_settings(
  source: Readonly<NodeJS.ProcessEnv>,
  manifest: DriverManifest,
) {
  return Object.entries(
    driver_environment(source, manifest.home, manifest.launcher_environment_names),
  );
}
