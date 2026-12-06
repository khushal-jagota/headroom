import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename } from 'node:path';
import { MAX_VIDEO_BYTES } from '../conversation/video_uploads/configuration.ts';

export async function with_message_attachment<T>(
  path: string,
  send: (filename: string, byte_count: number, chunks: AsyncIterable<Uint8Array>) => Promise<T>,
  filename = basename(path),
): Promise<T> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Choose a regular file.');
    if (stat.size > MAX_VIDEO_BYTES) throw new Error('File exceeds the 250 MiB limit.');
    async function* chunks() {
      if (stat.size === 0) return;
      const stream = handle.createReadStream({ autoClose: false, end: stat.size - 1 });
      let count = 0;
      for await (const chunk of stream) {
        count += chunk.length;
        yield chunk as Uint8Array;
      }
      if (count !== stat.size) throw new Error('The attachment changed during the upload.');
    }
    return await send(filename, stat.size, chunks());
  } finally {
    await handle.close();
  }
}
