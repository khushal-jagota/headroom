import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'vitest';
import { BUILT_IN_MANIFESTS } from '../../../drivers/built_in_manifests.ts';
import { packaged_server_source } from '../../../executor/machine/packaging/build.ts';
import { MAC_STATIC_FILES } from '../../../executor/machine/packaging/configuration.ts';
import { HOME_WEB_SOURCE_FILES } from '../configuration.ts';
import { executable_imports, home_executable_imports } from './check_home_imports.ts';

// The Darwin home ships only HOME_WEB_SOURCE_FILES from web/, so a missing entry otherwise
// fails only in the macOS first-install boot proof.
test('the home and executor only import sources their packages ship', () => {
  const root = resolve(import.meta.dirname, '../../../..');
  const reached = home_executable_imports(root);
  const missing = [...reached].filter(
    (file) =>
      file.startsWith('web/') && !(HOME_WEB_SOURCE_FILES as readonly string[]).includes(file),
  );
  assert.deepEqual(missing, []);

  // CLI help stops before the shared Darwin and Linux executor commands load.
  const files = executable_imports(root, ['server/executor/machine/cli.ts']);
  // Linux exports the whole tree, then removes web dependencies and driver-specific paths.
  // Reject all web sources even when the Linux archive contains them.
  const linux_pruned = BUILT_IN_MANIFESTS.flatMap(
    ({ manifest }) => manifest.install?.linux_pruned_paths ?? [],
  );
  const missing_executor = [...files].filter(
    (path) =>
      path.startsWith('web/') ||
      linux_pruned.some((name) => path === name || path.startsWith(name + '/')) ||
      (!MAC_STATIC_FILES.includes(path) &&
        !(path.startsWith('server/') && packaged_server_source(path.slice('server/'.length)))),
  );
  assert.deepEqual(missing_executor, []);
});
