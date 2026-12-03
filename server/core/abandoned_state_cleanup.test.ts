import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { clear_abandoned_server_state } from './abandoned_state_cleanup.ts';

// The cleanup deletes recursively at every start, so it must never reach through a link.
test('boot cleanup deletes abandoned state and never follows a link', async () => {
  const root = await mkdtemp(join(tmpdir(), 'panels-abandoned-state-'));
  try {
    const served = join(root, 'files');
    await mkdir(served);
    await writeFile(join(served, 'kept'), 'kept');
    await mkdir(join(root, 'executor-uploads', 'machine'), { recursive: true });
    await writeFile(join(root, 'executor-uploads', 'machine', '.incoming-abandoned'), 'partial');
    await symlink(served, join(root, 'executor-uploads', 'link'));
    await mkdir(join(root, 'executor-upload-archive', 'startup-old'), { recursive: true });
    await writeFile(join(root, 'executor-upload-archive', 'startup-old', 'build.log'), 'log');
    await mkdir(join(root, 'cache', 'git-mirrors', 'project.git'), { recursive: true });
    await symlink(served, join(root, 'cache', 'git-mirrors', 'link'));
    await clear_abandoned_server_state(join(root, 'planning.db'));
    for (const path of ['executor-uploads', 'executor-upload-archive', 'cache/git-mirrors'])
      await expect(lstat(join(root, path))).rejects.toMatchObject({ code: 'ENOENT' });
    await symlink(served, join(root, 'executor-uploads'));
    await clear_abandoned_server_state(join(root, 'planning.db'));
    await expect(lstat(join(root, 'executor-uploads'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(served, 'kept'), 'utf8')).toBe('kept');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
