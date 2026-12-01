// Rewrite artifact_digest in a COPY's release manifest after a copy-only patch, using that release's own digest code.
// Usage: node redigest.ts RELEASE_DIR
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const root = process.argv[2]!;
if (root.startsWith('/home/vps/Deployments/')) throw new Error('copy only');
const { digest_app_artifact } = await import(pathToFileURL(`${root}/server/environments/release/identity.ts`).href);
const path = `${root}/manifest.json`;
const manifest = JSON.parse(readFileSync(path, 'utf8'));
const before = manifest.artifact_digest;
manifest.artifact_digest = await digest_app_artifact(root);
writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify({ before, after: manifest.artifact_digest }));
