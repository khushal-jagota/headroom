/** Hashes one borrowed file descriptor per request, off the server's main thread. */
import { createHash } from 'node:crypto';
import { readSync } from 'node:fs';
import { parentPort } from 'node:worker_threads';
import { FILE_CHUNK_BYTES } from './configuration.ts';

parentPort!.on('message', ({ id, fd }: { id: number; fd: number }) => {
  try {
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(FILE_CHUNK_BYTES);
    let byte_count = 0;
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, byte_count);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
      byte_count += read;
    }
    parentPort!.postMessage({ id, sha256: hash.digest('hex'), byte_count });
  } catch (error) {
    parentPort!.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
});
