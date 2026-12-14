import { expect, test } from 'vitest';
import { validate_cli_version } from '../../conversation/backends/cli_compatibility.ts';
import { grok_build_driver } from './driver.ts';

test('a shared command name or version number cannot identify the unified Grok CLI', () => {
  const check = (banner: string) =>
    validate_cli_version(grok_build_driver.driver_kind, 'agent', banner, 0);
  check('grok 2.0.21 (87734434fd21, public 1.0.112) [unified]');
  expect(() => check('grok 2.0.21')).toThrow('unified CLI');
  expect(() => check('agent 2.0.21 [unified]')).toThrow('unified CLI');
});
