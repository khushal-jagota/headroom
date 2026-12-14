import { readFile, realpath } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { validate_cli_version } from '../../conversation/backends/cli_compatibility.ts';
import { mastracode_driver } from './driver.ts';

// Read the installed SDK and version from the same package. Shared CLI version
// commands inherit executor credentials even when given a child environment.
export async function installation(executable: string) {
  const bin = await realpath(executable);
  const root = resolve(dirname(bin), '..');
  const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  if (pkg.name !== 'mastracode' || resolve(root, pkg.bin.mastracode) !== bin)
    throw new Error('Use the mastracode executable from npm.');
  return { version: String(pkg.version), entry: pathToFileURL(resolve(root, pkg.main)).href };
}
export async function sdk_entry(executable: string) {
  const { version, entry } = await installation(executable);
  validate_cli_version(mastracode_driver.driver_kind, executable, version, 0);
  return entry;
}
