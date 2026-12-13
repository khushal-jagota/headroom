import { afterEach, expect, it, vi } from 'vitest';
import { count_rows, timed_task } from './slow_tasks.ts';

afterEach(() => vi.restoreAllMocks());

// The task clock is stubbed, so a "slow" task advances it instead of holding the CPU.
let now = 0;
function busy(ms: number): void {
  now += ms;
}

it('journals only tasks over 200 ms, with label, duration and rows, and names the caller when no label is given', () => {
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  timed_task('db.read', () => busy(5), 'fast');
  expect(warn).not.toHaveBeenCalled();
  timed_task(
    'db.read',
    () => {
      busy(210);
      count_rows(7);
    },
    'slow',
  );
  expect(warn).toHaveBeenCalledOnce();
  const line = String(warn.mock.calls[0]![0]);
  expect(line.startsWith('slow_task ')).toBe(true);
  expect(JSON.parse(line.slice('slow_task '.length))).toMatchObject({
    kind: 'db.read',
    label: 'slow',
    ms: 210,
    rows: 7,
  });
  timed_task('db.write', () => busy(210));
  expect(String(warn.mock.calls[1]![0])).toContain('slow_tasks.test.ts:');
});
