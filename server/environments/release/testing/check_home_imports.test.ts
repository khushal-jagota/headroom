import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'vitest';
import { HOME_WEB_SOURCE_FILES } from '../configuration.ts';
import { home_executable_imports } from './check_home_imports.ts';

// The Darwin home ships only HOME_WEB_SOURCE_FILES from web/, so a missing entry otherwise
// fails only in the macOS first-install boot proof.
test('every web module the home imports as code ships in the Darwin home', async () => {
  const reached = await home_executable_imports(resolve(import.meta.dirname, '../../../..'));
  const missing = [...reached].filter(
    (file) =>
      file.startsWith('web/') && !(HOME_WEB_SOURCE_FILES as readonly string[]).includes(file),
  );
  assert.deepEqual(missing, []);
});
