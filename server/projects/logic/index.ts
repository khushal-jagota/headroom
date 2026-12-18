import { PlannerError } from '../../core/contracts.ts';

/**
 * The project colours, in order: colour 1 is the first value. This is the one list. The web
 * copies it as --seam-project-1 to --seam-project-16 in assets/tokens.css, and the iPhone as
 * PanelsTheme.PageKit.projectColours; web/tests/project-colours.test.ts checks both copies.
 * Add a colour only at the end, so no project's colour moves.
 */
export const PROJECT_COLOUR_VALUES = [
  '#e0266f', // pink
  '#c8102e', // red
  '#ff5a1f', // orange
  '#0f8a4b', // green
  '#0098c8', // cyan
  '#1f46e0', // cobalt
  '#6b2bd9', // violet
  '#72ad04', // lime
  '#bb12bc', // magenta
  '#f075aa', // rose
  '#75caf2', // sky
  '#911b6a', // plum
  '#ac89e8', // lavender
  '#b64e10', // brick
  '#3932a0', // indigo
  '#26652b', // forest
] as const;
export const PROJECT_COLOURS = PROJECT_COLOUR_VALUES.length;
/** A part of a chart split by project whose code is no project's id. Copied like the list. */
export const PROJECT_UNMATCHED_COLOUR = '#6f6f6f';

export const PROJECT_COLUMNS =
  'id, name, summary, folder_path, repository_url, default_branch, created_at, updated_at';
/**
 * Every project with its colour: the next colour in the order projects were made (ties by
 * id), so a project made in a later second never moves another's. Two made in the same second
 * order by id: if the one made second has the smaller id, it moves the other's colour. Past the
 * last colour the list starts again.
 * Worked out on each read, so nothing is stored. Every screen paints this one number.
 *
 * The colour is the project's row position in creation order. Projects have no delete or
 * archive today. If one is added, it must keep the removed row in this count, or every
 * project made after it moves to a different colour.
 */
export const PROJECTS_WITH_COLOURS = `SELECT ${PROJECT_COLUMNS}, (ROW_NUMBER() OVER (ORDER BY created_at, id) - 1) % ${PROJECT_COLOURS} + 1 AS colour FROM projects`;

export function projectIdForName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!slug) throw new PlannerError('validation', 'project name is required');
  return `project_${slug}`;
}
export function bodyString(body: Record<string, unknown>, key: string, fallback = ''): string {
  const raw = key in body ? body[key] : fallback;
  if (typeof raw !== 'string')
    throw new PlannerError('validation', `invalid ${key}`, { [key]: raw });
  return raw;
}
export function optionalBodyString(body: Record<string, unknown>, key: string): string | null {
  return body[key] == null ? null : bodyString(body, key);
}
export function nullableString(raw: unknown, field: string): string | null {
  if (raw !== null && typeof raw !== 'string')
    throw new PlannerError('validation', `invalid ${field}`, { [field]: raw });
  return raw;
}
export function normalizeRepositoryUrl(raw: string | null): string | null {
  if (raw === null) return null;
  const value = raw.trim();
  if (!value) throw new PlannerError('validation', 'repository_url cannot be empty');
  if (value.startsWith('-') || /[\s\x00-\x1f\x7f]/.test(value))
    throw new PlannerError('validation', 'invalid repository_url', { repository_url: raw });
  return value;
}
export function normalizeDefaultBranch(raw: string | null): string | null {
  if (raw === null) return null;
  const value = raw.trim();
  if (!value) throw new PlannerError('validation', 'default_branch cannot be empty');
  if (
    value.startsWith('-') ||
    value.startsWith('/') ||
    value.endsWith('/') ||
    value.endsWith('.lock') ||
    value.includes('..') ||
    value.includes('@{') ||
    value.includes('\\') ||
    /[\s\x00-\x1f\x7f~^:?*[]/.test(value)
  )
    throw new PlannerError('validation', 'invalid default_branch', { default_branch: raw });
  return value;
}
export function resolveProjectRepository(
  current: { repository_url: string | null; default_branch: string | null },
  patch: { repository_url?: string | null; default_branch?: string | null },
): { repository_url: string | null; default_branch: string | null } {
  const repository_url =
    patch.repository_url !== undefined
      ? normalizeRepositoryUrl(patch.repository_url)
      : current.repository_url;
  const default_branch =
    patch.default_branch !== undefined
      ? normalizeDefaultBranch(patch.default_branch)
      : patch.repository_url === null
        ? null
        : current.default_branch;
  if (default_branch !== null && repository_url === null)
    throw new PlannerError('validation', 'default_branch requires repository_url');
  return { repository_url, default_branch };
}
