import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const path = 'scripts/test-inventory.json';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

function stagedRelease(head, base) {
  if (process.env.GITHUB_BASE_REF !== 'main' || !head) return false;

  // A release either points directly at staging or merges main into the pin
  // with -s ours. A topic commit merged into staging is not itself a pin.
  const parents = git('show', '-s', '--format=%P', head).split(' ');
  const candidates = [head];
  if (parents.length === 2 && parents[1] === base) candidates.push(parents[0]);
  const staging = new Set(git('rev-list', '--first-parent', 'refs/remotes/origin/staging').split('\n'));
  const tree = git('rev-parse', 'HEAD^{tree}');
  return candidates.some(pin => staging.has(pin) && git('rev-parse', pin + '^{tree}') === tree);
}

const { PANELS_BASE_SHA: base, PANELS_HEAD_SHA: head, PANELS_TEST_CEILING_APPROVED_HEAD: approval } = process.env;
if (!base || !head) throw new Error('Expected the pull request base and head.');
const inventory = JSON.parse(readFileSync(path, 'utf8'));
const previous = JSON.parse(git('show', base + ':' + path));
const increases = [];
for (const name of ['iphone', 'chromium', 'electron', 'server', 'web']) {
  const { limit } = inventory[name];
  if (!Number.isSafeInteger(limit) || limit < 0) throw new Error(name + ': invalid test limit.');
  if (limit > previous[name].limit) increases.push(name + ': ' + previous[name].limit + ' -> ' + limit);
}
if (increases.length && head !== approval && !stagedRelease(head, base)) {
  throw new Error('Test limit increases need separate Chief approval. ' + increases.join(', '));
}
