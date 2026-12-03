/** The Worker `npm` wrapper's entry for `npm ci`: CACHE_ROOT REAL_NPM NPM_ARGUMENTS... */
import { run_npm_ci } from './npm_dependency_cache.ts';

const [cache_root, real_npm, ...argv] = process.argv.slice(2);
if (!cache_root || !real_npm) {
  process.stderr.write(
    'Usage: npm_dependency_cache_main.ts CACHE_ROOT REAL_NPM NPM_ARGUMENTS...\n',
  );
  process.exitCode = 2;
} else process.exitCode = await run_npm_ci(cache_root, real_npm, argv, process.cwd(), process.env);
