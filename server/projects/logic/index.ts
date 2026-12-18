import { PlannerError } from '../../core/contracts.ts';

/**
 * The project colours, in order: colour 1 is the first. This is the one list. Each colour has
 * five steps, from the gutter's depth up (DESIGN.md, "Colour steps"): deep (the gutter), rest (a small mark),
 * lit (a mark pointed at or open, a chart bar), fill (the brightest step, a chart bar pointed at)
 * and light (kept ready, used nowhere yet). Blue's and crimson's deep are the gutters they had
 * before steps. The web copies the list as --colour-<number>-<step> in
 * assets/tokens.css; web/tests/project-colours.test.ts checks the copy.
 */
export const PROJECT_COLOUR_STEPS = [
  {
    name: 'pink',
    deep: 'oklch(0.264 0.0945 0.5)',
    rest: 'oklch(0.330 0.1210 1.6)',
    lit: 'oklch(0.410 0.1542 2.8)',
    fill: 'oklch(0.520 0.2006 4.0)',
    light: 'oklch(0.710 0.2102 6.0)',
  },
  {
    name: 'crimson',
    deep: '#370b12',
    rest: 'oklch(0.330 0.1084 17.7)',
    lit: 'oklch(0.410 0.1465 20.0)',
    fill: 'oklch(0.520 0.2010 22.3)',
    light: 'oklch(0.710 0.1976 24.3)',
  },
  {
    name: 'orange',
    deep: 'oklch(0.256 0.0488 49.0)',
    rest: 'oklch(0.330 0.0718 47.7)',
    lit: 'oklch(0.410 0.1008 46.3)',
    fill: 'oklch(0.520 0.1435 45.0)',
    light: 'oklch(0.710 0.1897 47.0)',
  },
  {
    name: 'viridian',
    deep: 'oklch(0.220 0.0435 172.0)',
    rest: 'oklch(0.330 0.0679 172.0)',
    lit: 'oklch(0.410 0.0883 172.0)',
    fill: 'oklch(0.520 0.1169 172.0)',
    light: 'oklch(0.710 0.1563 174.0)',
  },
  {
    name: 'blue',
    deep: '#072b37',
    rest: 'oklch(0.330 0.0609 226.4)',
    lit: 'oklch(0.410 0.0832 228.0)',
    fill: 'oklch(0.520 0.1156 229.6)',
    light: 'oklch(0.710 0.1612 231.6)',
  },
  {
    name: 'cobalt',
    deep: 'oklch(0.255 0.1384 263.9)',
    rest: 'oklch(0.330 0.1820 265.2)',
    lit: 'oklch(0.410 0.2300 266.4)',
    fill: 'oklch(0.520 0.2432 267.7)',
    light: 'oklch(0.710 0.1388 269.7)',
  },
  {
    name: 'violet',
    deep: 'oklch(0.250 0.1180 282.8)',
    rest: 'oklch(0.330 0.1595 283.5)',
    lit: 'oklch(0.410 0.2029 284.3)',
    fill: 'oklch(0.520 0.2564 285.0)',
    light: 'oklch(0.710 0.1477 287.0)',
  },
  {
    name: 'leaf',
    deep: 'oklch(0.250 0.0602 128.0)',
    rest: 'oklch(0.330 0.0875 132.6)',
    lit: 'oklch(0.410 0.1215 137.3)',
    fill: 'oklch(0.520 0.1749 141.9)',
    light: 'oklch(0.710 0.2505 143.9)',
  },
  {
    name: 'magenta',
    deep: 'oklch(0.273 0.1135 311.7)',
    rest: 'oklch(0.330 0.1403 313.8)',
    lit: 'oklch(0.410 0.1779 315.9)',
    fill: 'oklch(0.520 0.2303 318.0)',
    light: 'oklch(0.710 0.2316 320.0)',
  },
  {
    name: 'rose',
    deep: 'oklch(0.238 0.0745 338.0)',
    rest: 'oklch(0.330 0.1132 340.7)',
    lit: 'oklch(0.410 0.1528 343.3)',
    fill: 'oklch(0.520 0.2092 346.0)',
    light: 'oklch(0.710 0.2486 348.0)',
  },
  {
    name: 'azure',
    deep: 'oklch(0.228 0.0497 247.9)',
    rest: 'oklch(0.330 0.0807 248.2)',
    lit: 'oklch(0.410 0.1118 248.4)',
    fill: 'oklch(0.520 0.1567 248.7)',
    light: 'oklch(0.710 0.1443 250.7)',
  },
  {
    name: 'chocolate',
    deep: 'oklch(0.210 0.0241 55.0)',
    rest: 'oklch(0.330 0.0390 55.0)',
    lit: 'oklch(0.410 0.0503 55.0)',
    fill: 'oklch(0.520 0.0661 55.0)',
    light: 'oklch(0.710 0.0882 57.0)',
  },
  {
    name: 'purple',
    deep: 'oklch(0.242 0.0835 300.8)',
    rest: 'oklch(0.330 0.1274 301.2)',
    lit: 'oklch(0.410 0.1752 301.6)',
    fill: 'oklch(0.520 0.2438 302.0)',
    light: 'oklch(0.710 0.1741 304.0)',
  },
] as const;
export const PROJECT_COLOURS = PROJECT_COLOUR_STEPS.length;
/** A part of a chart split by project whose code is no project's id: grey, on the same steps. */
export const PROJECT_UNMATCHED_COLOUR_STEPS = {
  deep: 'oklch(0.250 0 0)',
  rest: 'oklch(0.330 0 0)',
  lit: 'oklch(0.410 0 0)',
  fill: 'oklch(0.520 0 0)',
  light: 'oklch(0.710 0 0)',
} as const;

export const PROJECT_COLUMNS =
  'id, name, summary, folder_path, repository_url, default_branch, created_at, updated_at';
/**
 * Count every project in creation order, even those with a chosen colour. A choice or
 * reset then leaves every other colour alone. Keep this count if projects can be removed.
 * IDs break ties between projects created in the same second. A colour chosen when the list
 * was longer wraps round the list as the count does.
 */
export const PROJECTS_WITH_COLOURS = `SELECT ${PROJECT_COLUMNS},
  COALESCE((colour_override - 1) % ${PROJECT_COLOURS} + 1, (ROW_NUMBER() OVER (ORDER BY created_at, id) - 1) % ${PROJECT_COLOURS} + 1) AS colour
  FROM projects`;

export function projectColour(raw: unknown): number | null {
  if (raw === null) return null;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > PROJECT_COLOURS)
    throw new PlannerError(
      'validation',
      `colour must be an integer from 1 to ${PROJECT_COLOURS} or null`,
    );
  return raw;
}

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
