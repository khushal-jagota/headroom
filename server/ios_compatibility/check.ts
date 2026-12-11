/** A committed review must bind the accepted native-facing inventory and build floor. */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { is_object } from '../environments/updates/codec.ts';
import { validate_app_sha } from '../environments/release/logic/manifest.ts';
import {
  publication_git,
  require_clean_publication_source,
} from '../environments/release/publication_identity.ts';
import type { ReleaseExecution } from '../environments/release/contracts.ts';
import { BUILT_IN_MANIFESTS } from '../drivers/built_in_manifests.ts';
import { MINIMUM_SUPPORTED_BUILD } from './policy.ts';

export const REVIEW_PATH = 'server/ios_compatibility/review.json';
const excluded_components = new Set(['node_modules', 'tests', 'testing']);
const excluded_paths = new Set([
  'server/test_host.ts',
  'server/vitest.config.ts',
  'server/executor/tools',
]);
const fixed_paths = [
  'server/package.json',
  'server/package-lock.json',
  'server/core/database/application_schema.json',
  'server/environments/release/migration_graph.json',
  'server/managers/page_cli/guidance.json',
  'server/executor/wire.schema.json',
  // Any driver's Python scripts, which every release ships.
  ...BUILT_IN_MANIFESTS.flatMap(({ manifest }) => manifest.install?.release_files ?? []).filter(
    (path) => path.startsWith('src/planner/'),
  ),
];

function compare_components(left: string, right: string): number {
  const a = Array.from(left, (character) => character.codePointAt(0)!);
  const b = Array.from(right, (character) => character.codePointAt(0)!);
  for (let index = 0; index < Math.min(a.length, b.length); index++)
    if (a[index] !== b[index]) return a[index]! - b[index]!;
  return a.length - b.length;
}
/** Python Path order compares components, then Unicode code points within each one. */
function compare_paths(left: string, right: string): number {
  const a = left.split('/'),
    b = right.split('/');
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const order = compare_components(a[index]!, b[index]!);
    if (order) return order;
  }
  return a.length - b.length;
}

/** Relative POSIX names. Mandatory fixed inputs never disappear when files are absent. */
export async function contract_paths(root: string): Promise<readonly string[]> {
  const paths = [...fixed_paths];
  async function visit(directory: string): Promise<void> {
    for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
      if (excluded_components.has(entry.name)) continue;
      const path = directory + '/' + entry.name;
      if (excluded_paths.has(path)) continue;
      if (entry.isDirectory()) await visit(path);
      else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) paths.push(path);
    }
  }
  await visit('server');
  return paths.sort(compare_paths);
}

/** Every comment, newline and other source byte contributes without normalization. */
export async function contract_digest(root: string): Promise<string> {
  const digest = createHash('sha256');
  for (const path of await contract_paths(root)) {
    digest.update(path + '\0', 'utf8');
    digest.update(await readFile(join(root, path)));
    digest.update('\0');
  }
  return digest.digest('hex');
}

interface ExternalTestFlight {
  readonly group: string;
  readonly build: number;
  readonly expires_at: string;
}

interface IosReview {
  readonly contract_sha256: string;
  readonly oldest_supported_build: number;
  readonly decision: 'compatible' | 'minimum_raised';
  readonly evidence: string;
  readonly external_testflight?: ExternalTestFlight;
}

// This floor predates the external group. It allows the first public beta to qualify.
const PRE_EXTERNAL_TESTFLIGHT_BUILD = 21;

export function check_external_testflight(
  value: unknown,
  required_build: number,
  now = Date.now(),
): ExternalTestFlight | undefined {
  if (required_build <= PRE_EXTERNAL_TESTFLIGHT_BUILD && value === undefined) return;
  if (
    !is_object(value) ||
    typeof value.group !== 'string' ||
    !value.group.trim() ||
    typeof value.build !== 'number' ||
    !Number.isSafeInteger(value.build) ||
    value.build < required_build
  )
    throw new Error(
      `Record a build of ${required_build} or higher available to outside testers in TestFlight.`,
    );
  const { expires_at } = value;
  const expires = typeof expires_at === 'string' ? Date.parse(expires_at) : NaN;
  if (
    typeof expires_at !== 'string' ||
    !Number.isFinite(expires) ||
    new Date(expires).toISOString().replace('.000Z', 'Z') !== expires_at
  )
    throw new Error('Record the external TestFlight build expiry in UTC (YYYY-MM-DDTHH:mm:ssZ).');
  if (expires <= now) throw new Error('The recorded external TestFlight build has expired.');
  return { group: value.group, build: value.build, expires_at };
}

async function validate_review(root: string, value: unknown): Promise<IosReview> {
  if (!is_object(value)) throw new Error('iOS compatibility review must be an object');
  const digest = await contract_digest(root);
  if (value.contract_sha256 !== digest)
    throw new Error(
      'Native-facing contracts changed. Review iOS compatibility and refresh the source-bound review.',
    );
  if (value.oldest_supported_build !== MINIMUM_SUPPORTED_BUILD)
    throw new Error("Review must name the policy's oldest supported build.");
  if (value.decision !== 'compatible' && value.decision !== 'minimum_raised')
    throw new Error('Record compatible or minimum_raised after review.');
  if (typeof value.evidence !== 'string' || Array.from(value.evidence.trim()).length < 40)
    throw new Error(
      'Record concrete check evidence, or the break that required a minimum increase.',
    );
  const external = check_external_testflight(value.external_testflight, MINIMUM_SUPPORTED_BUILD);
  return {
    contract_sha256: digest,
    oldest_supported_build: MINIMUM_SUPPORTED_BUILD,
    decision: value.decision,
    evidence: value.evidence,
    ...(external ? { external_testflight: external } : {}),
  };
}

/** Read only. Missing inputs or a missing review record cannot authorize publication. */
export async function check(root: string, review_path = join(root, REVIEW_PATH)): Promise<void> {
  await validate_review(
    root,
    JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        await readFile(review_path),
      ),
    ),
  );
}

export interface CommittedIosReview extends IosReview {
  readonly review_commit: string;
  readonly reviewer: { readonly name: string; readonly email: string };
}

/** Publication reads only the committed review, never a verdict that the publication job writes. */
export async function check_head_review(
  root: string,
  expected_sha: string,
  execution: ReleaseExecution,
): Promise<CommittedIosReview> {
  await require_clean_publication_source(root, expected_sha, execution);
  const review = await validate_review(
    root,
    JSON.parse(await publication_git(root, ['show', `HEAD:${REVIEW_PATH}`], execution)),
  );
  const author = (
    await publication_git(
      root,
      ['log', '-1', '--pretty=format:%H%x00%an%x00%ae%x00', 'HEAD', '--', REVIEW_PATH],
      execution,
    )
  ).split('\0');
  if (author.length !== 4 || author[3] !== '' || !author[1] || !author[2])
    throw new Error('Committed iOS review has no complete author identity');
  const review_commit = validate_app_sha(author[0], 'review commit');
  await require_clean_publication_source(root, expected_sha, execution);
  return {
    ...review,
    review_commit,
    reviewer: { name: author[1], email: author[2] },
  };
}
