/** The one place the server names where releases come from: a GitHub repository and its publishing workflow. */
import { readFileSync } from 'node:fs';

export const RELEASE_REPOSITORY = 'khushal-jagota/panels';
export const PREVIOUS_RELEASE_REPOSITORY = 'khushal-jagota/headroom';
// GitHub keeps this repository ID through a rename. The bridge release can use it
// before the new slug exists, and new homes keep the same feed after the cutover.
export const RELEASE_REPOSITORY_API = 'https://api.github.com/repositories/1308911820';

export function release_source_matches(configured: string, published: unknown): boolean {
  if (published === configured) return true;
  return (
    (configured === RELEASE_REPOSITORY && published === PREVIOUS_RELEASE_REPOSITORY) ||
    (configured === PREVIOUS_RELEASE_REPOSITORY && published === RELEASE_REPOSITORY)
  );
}
export const TRUSTED_RELEASE_WORKFLOW = '.github/workflows/publish-typescript-release.yml';

/** Public release assets support anonymous reads. An explicitly configured credential must work. */
export function release_request_headers(
  token_file: string | null,
  accept = 'application/vnd.github+json',
): Record<string, string> {
  if (token_file === null) return { Accept: accept };
  const token = readFileSync(token_file, 'utf8').trim();
  if (!token) throw new Error('The repository update credential is unavailable.');
  return { Accept: accept, Authorization: `Bearer ${token}` };
}
