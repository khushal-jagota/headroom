// Risk: output arrives in chunks of any size, so a key can be split across two of them. The
// real-process case in `machine.test.ts` cannot choose where a pipe splits its output.
import { expect, test } from 'vitest';
import { RedactedStream, RunSecrets } from './redaction.ts';

test('a key split across chunks, or inside a longer key, is replaced whole', () => {
  const secrets = new RunSecrets();
  secrets.add('short', 'abc123');
  secrets.add('long', 'xx-abc123-yy');
  const written: Buffer[] = [];
  const stream = new RedactedStream(secrets, (chunk) => written.push(Buffer.from(chunk)));
  for (const chunk of ['one ab', 'c123 two x', 'x-abc1', '23-yy three ', 'abc'])
    stream.write(Buffer.from(chunk));
  stream.end();
  expect(Buffer.concat(written).toString()).toBe(
    'one [redacted:short] two [redacted:long] three abc',
  );
});
