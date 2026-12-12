import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const requireServer = createRequire(new URL('../server/package.json', import.meta.url));
const { parse } = requireServer('yaml');
const inventoryPath = 'scripts/test-inventory.json';
const approvedHead = process.env.PANELS_TEST_CEILING_APPROVED_HEAD;
const ceilingIncreaseApproved = Boolean(approvedHead && approvedHead === process.env.PANELS_HEAD_SHA);

function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function swiftSources(path) {
  if (!statSync(path).isDirectory()) return path.endsWith('.swift') ? [path] : [];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const child = join(path, entry.name);
    if (entry.isDirectory()) return swiftSources(child);
    return entry.isFile() && entry.name.endsWith('.swift') ? [child] : [];
  });
}

function iphoneCases() {
  const ios = join(root, 'ios');
  const { targets } = parse(readFileSync(join(ios, 'project.yml'), 'utf8'));
  return Object.entries(targets).flatMap(([name, target]) => {
    if (target.type !== 'bundle.ui-testing') return [];
    return target.sources.flatMap((source) => swiftSources(join(ios, source.path ?? source))
      .flatMap((file) => {
        const swift = readFileSync(file, 'utf8');
        const methods = /^[\t ]*(?:@[^\n]*?[\t ]+)*(?:(?:final|override|private|fileprivate|internal|public|nonisolated)[\t ]+)*func[\t ]+(test\w+)[\t ]*\(\s*\)/gm;
        return Array.from(swift.matchAll(methods), ([, method]) => `${name} :: ${relative(ios, file)} :: ${method}`);
      }));
  });
}

function playwrightCases(config) {
  const directory = join(root, 'tests/e2e');
  const report = JSON.parse(execFileSync(process.execPath, [
    join(directory, 'node_modules/@playwright/test/cli.js'),
    'test', '--list', '--reporter=json', '--config', config,
  ], { cwd: directory, encoding: 'utf8' }));

  function collect(suite, parents) {
    const title = [...parents, suite.title];
    const cases = (suite.specs ?? []).flatMap((spec) => spec.tests.map((test) =>
      [...title, spec.title, test.projectName].filter(Boolean).join(' :: ')));
    return cases.concat((suite.suites ?? []).flatMap((child) => collect(child, title)));
  }
  return report.suites.flatMap((suite) => collect(suite, []));
}

function checkSuite(name, discovered, inventory, baseLimit) {
  const { limit, cases } = inventory;
  const errors = [];
  const found = new Set(discovered);
  if (found.size !== discovered.length) errors.push('Duplicate discovered case names.');
  if (!Number.isSafeInteger(limit) || limit < 0) errors.push('Limit must be a nonnegative integer.');
  if (found.size > limit) errors.push(`${found.size} cases exceed the limit of ${limit}.`);
  if (baseLimit !== undefined && limit > baseLimit && !ceilingIncreaseApproved) {
    errors.push(`The limit increased from ${baseLimit} to ${limit}. Raising it needs separate Chief approval.`);
  }
  for (const id of found) {
    if (typeof cases[id] !== 'string' || cases[id].trim() === '') {
      errors.push(`Give this case a reason in ${inventoryPath}: ${id}`);
    }
  }
  for (const id of Object.keys(cases)) {
    if (!found.has(id)) errors.push(`Remove or rename the inventory entry for ${id}`);
  }
  if (errors.length) {
    for (const error of errors) console.error(`${name}: ${error}`);
    process.exitCode = 1;
  } else {
    console.log(`${name}: ${found.size} cases, limit ${limit}`);
  }
}

const [flag, base, ...extra] = process.argv.slice(2);
if ((flag && (flag !== '--base' || !base)) || extra.length) {
  console.error('Usage: node scripts/check-test-inventory.mjs [--base <commit>]');
  process.exitCode = 1;
} else {
  try {
    const inventory = JSON.parse(readFileSync(join(root, inventoryPath), 'utf8'));
    const baseInventory = base && git(['ls-tree', '--name-only', base, '--', inventoryPath])
      ? JSON.parse(git(['show', `${base}:${inventoryPath}`])) : {};
    checkSuite('iphone', iphoneCases(), inventory.iphone, baseInventory.iphone?.limit);
    checkSuite('chromium', playwrightCases('playwright.config.ts'), inventory.chromium, baseInventory.chromium?.limit);
    checkSuite('electron', playwrightCases('desktop.config.ts'), inventory.electron, baseInventory.electron?.limit);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
