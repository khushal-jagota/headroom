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

function ceilingErrors(count, limit, baseLimit) {
  const errors = [];
  if (!Number.isSafeInteger(limit) || limit < 0) errors.push('Limit must be a nonnegative integer.');
  if (count > limit) errors.push(`${count} cases exceed the limit of ${limit}.`);
  if (baseLimit !== undefined && limit > baseLimit && !ceilingIncreaseApproved) {
    errors.push(`The limit increased from ${baseLimit} to ${limit}. Raising it needs separate Chief approval.`);
  }
  return errors;
}

function reportSuite(name, count, limit, errors) {
  if (errors.length) {
    for (const error of errors) console.error(`${name}: ${error}`);
    process.exitCode = 1;
  } else {
    console.log(`${name}: ${count} cases, limit ${limit}`);
  }
}

function checkSuite(name, discovered, inventory, baseLimit) {
  const { limit, cases } = inventory;
  const found = new Set(discovered);
  const errors = ceilingErrors(found.size, limit, baseLimit);
  if (found.size !== discovered.length) errors.push('Duplicate discovered case names.');
  for (const id of found) {
    if (typeof cases[id] !== 'string' || cases[id].trim() === '') {
      errors.push(`Give this case a reason in ${inventoryPath}: ${id}`);
    }
  }
  for (const id of Object.keys(cases)) {
    if (!found.has(id)) errors.push(`Remove or rename the inventory entry for ${id}`);
  }
  reportSuite(name, found.size, limit, errors);
}

function checkVitest(name, path, limit, baseLimit) {
  const { numTotalTests, success } = JSON.parse(readFileSync(path, 'utf8'));
  if (success !== true || !Number.isSafeInteger(numTotalTests) || numTotalTests < 1) {
    throw new Error(`${name}: expected a successful Vitest report with at least one runtime case.`);
  }
  reportSuite(name, numTotalTests, limit, ceilingErrors(numTotalTests, limit, baseLimit));
}

const args = process.argv.slice(2);
const hasBase = args[0] === '--base';
const base = hasBase ? args.splice(0, 2)[1] : undefined;
const [mode, suite, report] = args;
const validMode = args.length === 0 ||
  (args.length === 3 && mode === '--vitest' && ['server', 'web'].includes(suite) && report);
if ((hasBase && !base) || !validMode) {
  console.error('Usage: node scripts/check-test-inventory.mjs [--base <commit>] [--vitest <server|web> <report>]');
  process.exitCode = 1;
} else {
  try {
    const inventory = JSON.parse(readFileSync(join(root, inventoryPath), 'utf8'));
    const baseInventory = base && git(['ls-tree', '--name-only', base, '--', inventoryPath])
      ? JSON.parse(git(['show', `${base}:${inventoryPath}`])) : {};
    if (mode === '--vitest') {
      checkVitest(suite, report, inventory[suite].limit, baseInventory[suite]?.limit);
    } else {
      checkSuite('iphone', iphoneCases(), inventory.iphone, baseInventory.iphone?.limit);
      checkSuite('chromium', playwrightCases('playwright.config.ts'), inventory.chromium, baseInventory.chromium?.limit);
      checkSuite('electron', playwrightCases('desktop.config.ts'), inventory.electron, baseInventory.electron?.limit);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
