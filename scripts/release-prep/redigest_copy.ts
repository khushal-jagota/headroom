// Rewrite artifact_digest in a COPY's release manifest after a copy-only patch, using that release's own digest code.
// Usage: node redigest.ts RELEASE_DIR
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
const root = realpathSync(process.argv[2]!);
const worktree = realpathSync(resolve(import.meta.dirname, '../..'));
if (root.startsWith('/home/vps/Deployments/') && !root.startsWith(worktree + sep))
  throw new Error('copy only');
const { digest_app_artifact } = await import(pathToFileURL(`${root}/server/environments/release/identity.ts`).href);
const path = `${root}/manifest.json`;
const manifest = JSON.parse(readFileSync(path, 'utf8'));
const before = manifest.artifact_digest;
manifest.artifact_digest = await digest_app_artifact(root);
writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify({ before, after: manifest.artifact_digest }));
