/** Build-time check of the unpacked home, using the checkout's compiler to read executable imports. */
import { readFileSync, statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { NODE_RUNTIME_FILES, SHARED_RUNTIME_FILES } from '../configuration.ts';

export async function check_home_imports(root: string): Promise<void> {
  for (const file of [...NODE_RUNTIME_FILES, ...SHARED_RUNTIME_FILES]) {
    if (!(await stat(resolve(root, file))).isFile()) throw new Error('Missing home file: ' + file);
  }
  home_executable_imports(root);
}

/** Every file the home entrypoints reach through relative executable imports, relative to root. */
export function home_executable_imports(root: string): Set<string> {
  return executable_imports(root, [
    'server/main.ts',
    'server/cli/main.ts',
    'server/installation/home_main.ts',
    ...NODE_RUNTIME_FILES.filter((file) => file.endsWith('.ts')),
  ]);
}

export function executable_imports(root: string, entries: readonly string[]): Set<string> {
  const files = new Set(entries);
  const checked_imports = new Set<string>();
  for (const file of files) {
    const path = resolve(root, file);
    const source = stripTypeScriptTypes(readFileSync(path, 'utf8'));
    for (const item of ts.preProcessFile(source, true, true).importedFiles) {
      if (!item.fileName.startsWith('.')) continue;
      const target = relative(root, resolve(dirname(path), item.fileName));
      if (checked_imports.has(target)) continue;
      if (
        target.startsWith('..') ||
        !statSync(resolve(root, target), { throwIfNoEntry: false })?.isFile()
      )
        throw new Error(`Missing packaged import: ${file} -> ${item.fileName}`);
      checked_imports.add(target);
      if (target.endsWith('.ts') || target.endsWith('.js') || target.endsWith('.mjs'))
        files.add(target);
    }
  }
  return files;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await check_home_imports(resolve(process.argv[2]!));
