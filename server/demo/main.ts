import { mkdtempSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { run_application_process } from '../lifecycle/application.ts';
import { demoConfig, startDemoHome } from './home.ts';

// The optional fourth argument names a listening socket that the service manager opened.
const [runtimeDirectory, port, revision, listener] = process.argv.slice(2);
if (
  !runtimeDirectory ||
  !isAbsolute(runtimeDirectory) ||
  !/^\d+$/.test(port ?? '') ||
  Number(port) < 1024 ||
  Number(port) > 65535 ||
  !/^[a-f0-9]{40}$/.test(revision ?? '') ||
  (listener !== undefined && !/^\d+$/.test(listener))
)
  throw new Error(
    'Expected an absolute demo runtime directory, a port, a commit SHA, and an optional listener descriptor',
  );

const instance = mkdtempSync(join(runtimeDirectory, 'home-'));
const config = demoConfig(instance, Number(port), revision);

await run_application_process(
  {
    start: (onShutdownComplete) =>
      startDemoHome(
        config,
        onShutdownComplete,
        undefined,
        listener === undefined ? undefined : Number(listener),
      ),
  },
  (code) => {
    rmSync(instance, { recursive: true, force: true });
    process.exit(code);
  },
);
