import { expect, test } from 'vitest';
import { part_selection } from './views.ts';
import type { ReadingSubject } from './contracts.ts';

const chart = (id: string, bound = true) => ({
  type: 'chart',
  id,
  kind: 'bar',
  ...(bound ? { binding: { kind: 'dataset', dataset_id: 'd' } } : { measure_id: 'm' }),
});
const page = {
  kind: 'headroom.page',
  version: 1,
  blocks: [
    chart('top'),
    chart('plain', false),
    {
      type: 'segmented',
      id: 's',
      views: [
        { id: 'a', blocks: [chart('a1')] },
        { id: 'b', blocks: [chart('b1'), { type: 'section', id: 'x', blocks: [chart('b2')] }] },
        { id: 'c', blocks: [chart('c1', false)] },
      ],
    },
  ],
} as unknown as ReadingSubject['page'];

// A chart that no part holds never draws, and a range held twice is read twice. The parts
// must hold each chart, in each range it has, exactly once, whatever range a viewer chose.
test('the parts of a page hold each chart and range once', () => {
  for (const ranges of [{}, { top: 'week', a1: 'all' }] as Record<string, string>[]) {
    const { parts } = part_selection(page, { part: 0, ranges, range_choices: false });
    const held: string[] = [];
    for (let part = 0; part < parts; part++)
      for (const [id, set] of part_selection(page, { part, ranges, range_choices: false }).show)
        for (const range of set) held.push(id + ':' + range);
    const bound = ['top', 'a1', 'b1', 'b2'].flatMap((id) =>
      ['week', 'month', 'all'].map((r) => id + ':' + r),
    );
    // A chart without a binding has no ranges on the server. It comes whole, once.
    const whole = held.filter((item) => item.startsWith('plain:') || item.startsWith('c1:'));
    expect(new Set(whole.map((item) => item.split(':')[0]))).toEqual(new Set(['plain', 'c1']));
    expect(held.filter((item) => !whole.includes(item)).sort()).toEqual(bound.sort());
    expect(new Set(held).size).toBe(held.length);
  }
  const first = part_selection(page, {
    part: 0,
    ranges: { top: 'week' },
    range_choices: false,
  }).show;
  expect([...first.keys()].sort()).toEqual(['a1', 'plain', 'top']);
  expect([...first.get('top')!]).toEqual(['week']);
});

// A current client names its choices with chart_ranges. Each chart offers its own: a weekly
// dataset's stacked bars offer Weekly and Monthly, and open on Weekly.
test('parts in range choices hold each chart once in each of its own ranges', () => {
  const stacked = (id: string, dataset: string) => ({
    ...chart(id),
    stacked: true,
    binding: { kind: 'dataset', dataset_id: dataset },
  });
  const own = {
    kind: 'headroom.page',
    version: 1,
    blocks: [stacked('daily', 'd'), stacked('weekly', 'w'), chart('grouped')],
  } as unknown as ReadingSubject['page'];
  const choices_of = (item: { id: string }) =>
    item.id === 'daily'
      ? (['daily', 'weekly', 'monthly'] as const)
      : item.id === 'weekly'
        ? (['weekly', 'monthly'] as const)
        : (['week', 'month', 'all'] as const);
  const ask = (part: number, ranges: Record<string, string>) =>
    part_selection(own, { part, ranges, range_choices: true }, choices_of);
  const opening = ask(0, { weekly: 'daily' }).show;
  expect(Object.fromEntries([...opening].map(([id, set]) => [id, [...set]]))).toEqual({
    daily: ['daily'],
    weekly: ['weekly'],
    grouped: ['month'],
  });
  const rest = ask(1, { daily: 'monthly' }).show;
  expect([...rest.get('daily')!]).toEqual(['daily', 'weekly']);
  expect([...rest.get('weekly')!]).toEqual(['monthly']);
  expect([...rest.get('grouped')!]).toEqual(['week', 'all']);
});
