import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { fixture } from '../tests/ticket_fixture.ts';
import { sectionKey } from '../navigation/views/logic.ts';
import type { ReviewSkipEntry, ReviewSkipMarks } from './contracts.ts';
import { merge_entry, shows_newer } from './logic/marks.ts';
import { parse_review_skips_write, read_review_skips, write_review_skips } from './data.ts';

interface SkipRuleCase {
  name: string;
  skips: ReviewSkipMarks[];
  cards: { marks: ReviewSkipMarks; skipped: boolean }[];
}
const cases = (
  JSON.parse(readFileSync(new URL('./skip_rule_cases.json', import.meta.url), 'utf8')) as {
    cases: SkipRuleCase[];
  }
).cases;
const skip = (marks: ReviewSkipMarks, at = 1, whole = true, id = 't1'): ReviewSkipEntry => ({
  kind: 'ticket',
  id,
  marks,
  at,
  whole,
});

// Distinct risk: the server, web and iPhone each hold the rule. These shared cases keep the
// server's copy equal to the others, and prove that the merge does not depend on arrival order.
it.each(cases.map((value) => [value.name, value] as const))('skip rule: %s', (_name, value) => {
  for (const order of [value.skips, [...value.skips].reverse()]) {
    const held = order
      .map((marks, index) => skip(marks, index + 1))
      .reduce(merge_entry, skip({ proposal: null, messages: {}, asks: {} }, 0));
    for (const card of value.cards)
      expect(value.skips.length > 0 && !shows_newer(held.marks, card.marks)).toBe(card.skipped);
  }
});

function inReview(database: ReturnType<typeof fixture>, id: string): void {
  database.write((tx) =>
    tx.run(
      "INSERT INTO navigation_view_memberships VALUES (?, 'current', 'en', 'ticket', ?, 0, x'', x'')",
      [sectionKey('review', null), id],
    ),
  );
}

// Distinct risk: devices retry and send skips made from older views. A late retry must not undo
// a newer skip from another device, and the skips of entries that left Review must not linger.
it('a write merges retries and older views, and drops the skips of entries that left Review', () => {
  const database = fixture();
  inReview(database, 'kept');
  const newer = skip(
    { proposal: { identity: 'p2', order: [100, 2] }, messages: { c1: 10 }, asks: {} },
    20,
    false,
    'kept',
  );
  const older = skip(
    { proposal: { identity: 'p1', order: [100, 1] }, messages: { c1: 8 }, asks: { c1: 4 } },
    10,
    true,
    'kept',
  );
  database.write((tx) => write_review_skips(tx, [newer, skip(newer.marks, 5, true, 'gone')]));
  // The entry that is not in Review stays while it is the one being written.
  expect(database.read(read_review_skips).map((item) => item.id)).toEqual(['kept', 'gone']);
  database.write((tx) => write_review_skips(tx, [older, older]));
  expect(database.read(read_review_skips)).toEqual([
    {
      kind: 'ticket',
      id: 'kept',
      marks: {
        proposal: { identity: 'p2', order: [100, 2] },
        messages: { c1: 10 },
        asks: { c1: 4 },
      },
      at: 20,
      whole: false,
    },
  ]);
});

it('a write that is not a list of skips is refused', () => {
  expect(() =>
    parse_review_skips_write({
      entries: [{ kind: 'manager', id: 'm', marks: {}, at: 1, whole: true }],
    }),
  ).toThrow('invalid skip');
  expect(
    parse_review_skips_write({
      entries: [skip({ proposal: null, messages: { c: null }, asks: {} })],
    }),
  ).toHaveLength(1);
});
