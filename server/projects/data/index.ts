import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import koffi from 'koffi';
import { PlannerError } from '../../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { CreateProjectBody, Project, UpdateProjectBody } from '../contracts.ts';
import {
  PROJECTS_WITH_COLOURS,
  projectIdForName,
  resolveProjectRepository,
} from '../logic/index.ts';

const libc = koffi.load(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
const passwordEntry = koffi.struct('CatalogPasswordEntry', {
  pw_name: 'str',
  pw_passwd: 'str',
  pw_uid: 'uint',
  pw_gid: 'uint',
  ...(process.platform === 'darwin' ? { pw_change: 'long', pw_class: 'str' } : {}),
  pw_gecos: 'str',
  pw_dir: 'str',
  pw_shell: 'str',
});
const getPasswordEntry = libc.func('getpwnam', 'void *', ['str']);
function accountHome(name: string): string | undefined {
  const pointer = getPasswordEntry(name);
  return pointer === null
    ? undefined
    : (koffi.decode(pointer, passwordEntry) as { pw_dir: string }).pw_dir;
}

/**
 * A short digest of every project's id, name and colour. A screen that shows project names or
 * colours keeps its answer only while this holds. It covers the names themselves, so a rename
 * in the same second as the last write still moves it (updated_at counts whole seconds).
 */
export function projectsRevision(sql: ReadSql): string {
  const digest = createHash('sha256');
  for (const row of sql.all<{ id: string; name: string; colour: number }>(
    `SELECT id, name, colour FROM (${PROJECTS_WITH_COLOURS}) ORDER BY id`,
  ))
    digest.update(`${row.id}\u0000${row.name}\u0000${row.colour}\u0000`);
  return digest.digest('hex').slice(0, 16);
}
export function listProjects(sql: ReadSql): Project[] {
  return sql.all<Project>(`SELECT * FROM (${PROJECTS_WITH_COLOURS}) ORDER BY lower(name), id`);
}
export function readProject(sql: ReadSql, id: string): Project {
  const project = sql.get<Project>(`SELECT * FROM (${PROJECTS_WITH_COLOURS}) WHERE id = ?`, [id]);
  if (!project) throw new PlannerError('validation', 'invalid project_id', { project_id: id });
  return project;
}
export function resolveProject(
  sql: ReadSql,
  project_id: string | null,
  project: string | null,
  required = false,
): Project | null {
  const byId = project_id === null ? null : readProject(sql, project_id);
  let byName: Project | null = null;
  if (project !== null) {
    byName =
      sql.get<Project>(`SELECT * FROM (${PROJECTS_WITH_COLOURS}) WHERE name = ? COLLATE NOCASE`, [
        project.trim(),
      ]) ?? null;
    if (!byName) throw new PlannerError('validation', 'invalid project', { project });
  }
  if (byId && byName && byId.id !== byName.id)
    throw new PlannerError('validation', 'project_id and project do not match', {
      project_id,
      project,
    });
  const result = byId ?? byName;
  if (!result && required) throw new PlannerError('validation', 'project is required');
  return result;
}

function normalizeFolderPath(raw: string | null): string | null {
  if (raw === null) return null;
  let value = raw;
  if (value.startsWith('~')) {
    const slash = value.indexOf('/');
    const name = value.slice(1, slash === -1 ? undefined : slash);
    let home: string | undefined;
    if (!name) home = process.env.HOME ?? homedir();
    else home = accountHome(name);
    if (!home) throw new PlannerError('validation', 'folder_path must be absolute or start with ~');
    value = home + (slash === -1 ? '' : value.slice(slash));
  }
  if (!value.startsWith('/'))
    throw new PlannerError('validation', 'folder_path must be absolute or start with ~');
  // PurePath removes redundant separators and dots but preserves '..' and leading '//'.
  const prefix = value.startsWith('//') && !value.startsWith('///') ? '//' : '/';
  return (
    prefix +
    value
      .split('/')
      .filter((part) => part !== '' && part !== '.')
      .join('/')
  );
}
export function createProject(tx: TransactionSql, body: CreateProjectBody, now: number): Project {
  const name = body.name.trim(),
    summary = body.summary.trim(),
    folder_path = normalizeFolderPath(body.folder_path ?? null),
    { repository_url, default_branch } = resolveProjectRepository(
      { repository_url: null, default_branch: null },
      { repository_url: body.repository_url ?? null, default_branch: body.default_branch ?? null },
    );
  if (!name) throw new PlannerError('validation', 'project name is required');
  if (tx.get('SELECT 1 FROM projects WHERE name = ? COLLATE NOCASE', [name]))
    throw new PlannerError('validation', 'project already exists', { name });
  const base = projectIdForName(name);
  let id = base,
    suffix = 2;
  while (tx.get('SELECT 1 FROM projects WHERE id = ?', [id])) id = `${base}_${suffix++}`;
  tx.run(
    'INSERT INTO projects (id, name, summary, folder_path, repository_url, default_branch, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [id, name, summary, folder_path, repository_url, default_branch, now, now],
  );
  return readProject(tx, id);
}
export function updateProject(
  tx: TransactionSql,
  id: string,
  body: UpdateProjectBody,
  now: number,
): Project {
  const updates: Record<string, string | number | null> = {};
  if (body.colour !== undefined) updates.colour_override = body.colour;
  if (body.name !== undefined) {
    const name = body.name.trim();
    if (!name) throw new PlannerError('validation', 'project name is required');
    updates.name = name;
  }
  if (body.summary !== undefined) updates.summary = body.summary.trim();
  if (body.folder_path !== undefined) updates.folder_path = normalizeFolderPath(body.folder_path);
  const current = readProject(tx, id);
  if (body.repository_url !== undefined || body.default_branch !== undefined) {
    const resolved = resolveProjectRepository(current, {
      ...(body.repository_url !== undefined ? { repository_url: body.repository_url } : {}),
      ...(body.default_branch !== undefined ? { default_branch: body.default_branch } : {}),
    });
    if (body.repository_url !== undefined) updates.repository_url = resolved.repository_url;
    if (body.default_branch !== undefined || resolved.default_branch !== current.default_branch)
      updates.default_branch = resolved.default_branch;
  }
  if (!Object.keys(updates).length)
    throw new PlannerError('validation', 'no project fields to update');
  if ('name' in updates) {
    const existing = tx.get<{ id: string }>(
      'SELECT id FROM projects WHERE name = ? COLLATE NOCASE',
      [updates.name],
    );
    if (existing && existing.id !== id)
      throw new PlannerError('validation', 'project already exists', { name: updates.name });
  }
  tx.run(
    `UPDATE projects SET ${Object.keys(updates)
      .map((key) => `${key} = ?`)
      .join(', ')}, updated_at = ? WHERE id = ?`,
    [...Object.values(updates), now, id],
  );
  return readProject(tx, id);
}
