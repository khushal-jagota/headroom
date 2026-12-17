import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import {
  PHONE_WIRE_FIXTURE_PATH,
  phone_wire_corpus,
} from '../conversation/views/testing/phone_wire_corpus.ts';
import { fixture } from './ticket_fixture.ts';

// The phone decodes this file in its own test. A server change to a page, an item or a
// status shape must reach the file, or the phone would test a shape it never receives.
test('the phone decodes the conversation shapes that the server writes now', () => {
  const root = resolve(import.meta.dirname, '../..');
  const stored = JSON.parse(
    readFileSync(resolve(root, PHONE_WIRE_FIXTURE_PATH), 'utf8'),
  ) as unknown;
  expect(
    stored,
    'Out of date: run node server/conversation/views/tools/write_phone_wire_fixture.ts',
  ).toEqual(phone_wire_corpus(fixture()));
});
