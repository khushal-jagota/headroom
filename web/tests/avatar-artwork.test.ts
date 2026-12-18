// @ts-expect-error -- the tests' type check has no Node types; vitest runs in Node.
import { readFileSync } from 'node:fs';
// @ts-expect-error -- as above.
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { AVATAR_CHARACTERS } from '../../server/managers/logic/avatar';

// The painter (src/lib/avatars/felt.ts) fetches ./felt/<key>.felt for each catalog key and
// refuses a file that is not four full 344 × 344 planes. A renamed or damaged file would show
// a blank avatar only for the Managers who have that character, so check every one here.
describe('Felt 2 artwork', () => {
  it('has four complete planes for every character and the moon', () => {
    for (const name of [...AVATAR_CHARACTERS, 'moon']) {
      const file = readFileSync(new URL(`../src/lib/avatars/felt/${name}.felt`, import.meta.url));
      expect(inflateSync(file).length, name).toBe(4 * 344 * 344);
    }
  });
});
