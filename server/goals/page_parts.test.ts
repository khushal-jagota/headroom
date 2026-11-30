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
    const { parts } = part_selection(page, { part: 0, ranges });
    const held: string[] = [];
    for (let part = 0; part < parts; part++)
      for (const [id, set] of part_selection(page, { part, ranges }).show)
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
  const first = part_selection(page, { part: 0, ranges: { top: 'week' } }).show;
  expect([...first.keys()].sort()).toEqual(['a1', 'plain', 'top']);
  expect([...first.get('top')!]).toEqual(['week']);
});
