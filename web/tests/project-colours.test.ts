// @ts-expect-error -- the tests' type check has no Node types; vitest runs in Node.
import { readFileSync } from 'node:fs';
// @ts-expect-error -- as above.
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { PROJECT_COLOUR_VALUES, PROJECT_UNMATCHED_COLOUR, PROJECTS_WITH_COLOURS } from '../../server/projects/logic/index';
import type { CategoryChartProjection, CategoryChartRange, CategoryChartValue } from '../src/lib/pageKit/contracts';
import { selectedSeries } from '../src/lib/charts/presentation';
import { seriesColor } from '../src/lib/charts/components/indicators';
import { projectBarColours, resolveTokens } from '../src/lib/charts/components/bar-chart';
import { projectSeamColour } from '../src/lib/stage/seams';

// Distinct risk: a project must be one colour on every screen. The server owns the list and the
// number; the web's tokens and the iPhone's table are copies, and nothing else compares them.
// A chart draws on a canvas, which cannot read CSS variables, so each colour is resolved to its
// value here as the canvas resolves it (a numbered token once failed and painted projects black).
interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): { run(...values: unknown[]): void; all(): unknown[] };
  close(): void;
}

describe('project colours', () => {
  const root = new URL('../../', import.meta.url);
  const source = (path: string): string => readFileSync(new URL(path, root), 'utf8') as string;
  const tokens = Object.fromEntries([...source('assets/tokens.css').matchAll(/(--seam-project-[a-z0-9]+):\s*(#[0-9a-f]{6})/g)].map(match => [match[1], match[2]]));
  const token = (name: string) => tokens[name] ?? `missing ${name}`;

  it('copies the one list on the web and the iPhone, and paints the server number through to the chart', () => {
    expect(PROJECT_COLOUR_VALUES.map((_, index) => token(`--seam-project-${index + 1}`))).toEqual([...PROJECT_COLOUR_VALUES]);
    expect(token('--seam-project-unmatched')).toBe(PROJECT_UNMATCHED_COLOUR);
    const theme = source('ios/Panels/Core/Theme/Theme.swift');
    const table = theme.match(/static let projectColours = \[([^\]]+)\]/)?.[1] ?? '';
    expect([...table.matchAll(/0x([0-9a-f]{6})/g)].map(match => `#${match[1]}`)).toEqual([...PROJECT_COLOUR_VALUES]);
    expect(theme.match(/static let unmatchedProject = Color\(hex: 0x([0-9a-f]{6})\)/)?.[1]).toBe(PROJECT_UNMATCHED_COLOUR.slice(1));

    // Seventeen projects through the server's own colour query: the seventeenth wraps to colour 1.
    const Database = (createRequire as (url: URL) => (name: string) => new (path: string) => SqliteDatabase)(new URL('server/package.json', root))('better-sqlite3');
    const database = new Database(':memory:');
    database.exec('CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, summary TEXT, folder_path TEXT, repository_url TEXT, default_branch TEXT, created_at INTEGER, updated_at INTEGER, colour_override INTEGER)');
    const insert = database.prepare('INSERT INTO projects VALUES (?, ?, \'\', NULL, NULL, NULL, ?, ?, NULL)');
    for (let place = 1; place <= 17; place++) insert.run(`project_p${place}`, `P${place}`, 1000 + place, 1000 + place);
    const projects = database.prepare(`SELECT id, name, colour FROM (${PROJECTS_WITH_COLOURS}) ORDER BY created_at`).all() as Array<{ id: string; name: string; colour: number }>;
    database.close();
    expect(projects.map(project => project.colour)).toEqual([...Array.from({ length: 16 }, (_, index) => index + 1), 1]);

    // The desktop gutter and the charts paint the same value for each number the server sent.
    const gutter = projects.map(project => resolveTokens(projectSeamColour(project.id, projects)!, token));
    expect(gutter).toEqual([...PROJECT_COLOUR_VALUES, PROJECT_COLOUR_VALUES[0]]);
    const reading: CategoryChartValue = { status: 'value', value: 1, numerator: null, denominator: null, partial: false, missing_dates: [], reasons: [] };
    const parts = [...projects.map(project => ({ code: project.id, label: project.name, project_colour: project.colour as number | null })), { code: 'tools-repo', label: 'tools-repo', project_colour: null }];
    const range = (axis: 'date' | 'category'): CategoryChartRange => ({
      id: 'all', label: 'All', first_date: '2026-10-29', last_date: '2026-10-29', axis, summary: {} as never, point_summaries: [],
      series: axis === 'date'
        ? parts.map(part => ({ key: `category:"${part.code}"`, label: part.label, summary: reading, project_colour: part.project_colour, points: [{ key: '2026-10-29', label: '2026-10-29', date: '2026-10-29', actual: reading }] }))
        : [{ key: 'actual', label: 'Commits', summary: reading, points: parts.map(part => ({ key: `category:"${part.code}"`, label: part.label, date: null, actual: reading, project_colour: part.project_colour })) }],
    });
    const projection = (axis: 'date' | 'category'): CategoryChartProjection => ({ kind: 'category', today: '2026-10-29', timezone: 'UTC', range_choices: ['all'], ranges: [range(axis)], dataset_results: [], measure_values: [], split_by_project: true });
    const expected = [...gutter, PROJECT_UNMATCHED_COLOUR];
    // Stacked bars and lines: one series a project.
    const chart = { type: 'chart' as const, id: 'c', kind: 'line' as const, placement: 'primary' as const, binding: {} as never };
    expect(selectedSeries(chart, 'all', projection('date')).map((item, index) => resolveTokens(seriesColor(item, index), token))).toEqual(expected);
    // Grouped bars: one bar a project.
    expect([...projectBarColours(range('category')).values()].map(css => resolveTokens(css, token))).toEqual(expected);
  });
});
