/**
 * The fingerprint of the code that derives the stored rail list. A start keeps the stored list
 * when the fingerprint equals the one stored with it, and builds the list again when it
 * differs. The fingerprint covers every navigation source file, each file those files import
 * directly, and the application schema, so a release that changes any of them builds the
 * list again once.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const navigation_root = fileURLToPath(new URL('..', import.meta.url));
const server_root = dirname(navigation_root);
const application_schema = join(server_root, 'core', 'database', 'application_schema.json');

function navigation_sources(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return navigation_sources(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

function direct_imports(path: string, text: string): string[] {
  return [...text.matchAll(/from '(\.[^']+\.ts)'/g)]
    .map((match) => resolve(dirname(path), match[1]!))
    .filter((imported) => existsSync(imported));
}

let computed: string | undefined;
export function navigation_derivation_fingerprint(): string {
  if (computed !== undefined) return computed;
  const sources = new Map<string, string>();
  for (const path of navigation_sources(navigation_root))
    sources.set(path, readFileSync(path, 'utf8'));
  for (const [path, text] of [...sources])
    for (const imported of direct_imports(path, text))
      if (!sources.has(imported)) sources.set(imported, readFileSync(imported, 'utf8'));
  sources.set(application_schema, readFileSync(application_schema, 'utf8'));
  const hash = createHash('sha256');
  for (const path of [...sources.keys()].sort()) {
    hash.update(relative(server_root, path));
    hash.update('\0');
    hash.update(sources.get(path)!);
    hash.update('\0');
  }
  computed = hash.digest('base64');
  return computed;
}
