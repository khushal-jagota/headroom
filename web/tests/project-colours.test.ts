// @ts-expect-error -- the tests' type check has no Node types; vitest runs in Node.
import { readFileSync } from 'node:fs';
// @ts-expect-error -- as above.
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { PROJECT_COLOUR_STEPS, PROJECT_COLOURS, PROJECT_UNMATCHED_COLOUR_STEPS, PROJECTS_WITH_COLOURS } from '../../server/projects/logic/index';
import type { CategoryChartProjection, CategoryChartRange, CategoryChartValue } from '../src/lib/pageKit/contracts';
import { selectedSeries } from '../src/lib/charts/presentation';
import { seriesColor } from '../src/lib/charts/components/indicators';
import { projectBarColours, resolveTokens } from '../src/lib/charts/components/bar-chart';
import { colourStep, projectSeamColour, type ColourStep } from '../src/lib/stage/seams';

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
  const tokens = Object.fromEntries([...source('assets/tokens.css').matchAll(/(--colour-[a-z0-9]+-[a-z]+):\s*([^;]+);/g)].map(match => [match[1], match[2].trim()]));
  const token = (name: string) => tokens[name] ?? `missing ${name}`;
  const STEPS: ColourStep[] = ['deep', 'rest', 'lit', 'fill', 'light'];
  const step = (steps: Record<ColourStep, string>, name: ColourStep) => steps[name];

  it('copies the one list on the web and the iPhone, every step, and paints the server number through to the chart', () => {
    PROJECT_COLOUR_STEPS.forEach((steps, index) => {
      for (const name of STEPS) expect(token(`--colour-${index + 1}-${name}`)).toBe(step(steps, name));
    });
    for (const name of STEPS) expect(token(`--colour-grey-${name}`)).toBe(step(PROJECT_UNMATCHED_COLOUR_STEPS, name));
    // The colour list holds no more numbers than the server gives.
    expect(token(`--colour-${PROJECT_COLOURS + 1}-deep`)).toBe(`missing --colour-${PROJECT_COLOURS + 1}-deep`);

    // The iPhone holds the numbered colours and grey, each step written as the server writes it.
    const theme = source('ios/Panels/Core/Theme/Theme.swift');
    const steps = (swift: string) => swift.split('\n').filter(line => line.includes('ColourSteps("')).map(line => [...line.matchAll(/"([^"]+)"/g)].map(value => value[1]));
    expect(steps(theme.match(/static let projectColours: \[ColourSteps\] = \[([\s\S]*?)\n\s*\]/)?.[1] ?? '')).toEqual(PROJECT_COLOUR_STEPS.map(colour => STEPS.map(name => step(colour, name))));
    expect(steps(theme.match(/static let unmatchedProject = .*/)?.[0] ?? '')).toEqual([STEPS.map(name => step(PROJECT_UNMATCHED_COLOUR_STEPS, name))]);

    // Seventeen projects through the server's own colour query: past the last colour, the list starts again.
    const Database = (createRequire as (url: URL) => (name: string) => new (path: string) => SqliteDatabase)(new URL('server/package.json', root))('better-sqlite3');
    const database = new Database(':memory:');
    database.exec('CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, summary TEXT, folder_path TEXT, repository_url TEXT, default_branch TEXT, created_at INTEGER, updated_at INTEGER, colour_override INTEGER)');
    const insert = database.prepare('INSERT INTO projects VALUES (?, ?, \'\', NULL, NULL, NULL, ?, ?, NULL)');
    for (let place = 1; place <= 17; place++) insert.run(`project_p${place}`, `P${place}`, 1000 + place, 1000 + place);
    const projects = database.prepare(`SELECT id, name, colour FROM (${PROJECTS_WITH_COLOURS}) ORDER BY created_at`).all() as Array<{ id: string; name: string; colour: number }>;
    database.close();
    expect(projects.map(project => project.colour)).toEqual(Array.from({ length: 17 }, (_, index) => index % PROJECT_COLOURS + 1));

    // The desktop gutter (deep) and the charts' bars (lit) paint the server's value for each number it sent.
    const server = projects.map(project => PROJECT_COLOUR_STEPS[project.colour - 1]!);
    expect(projects.map(project => resolveTokens(colourStep(projectSeamColour(project.id, projects)!, 'deep'), token))).toEqual(server.map(steps => steps.deep));
    const bars = server.map(steps => steps.lit);
    const reading: CategoryChartValue = { status: 'value', value: 1, numerator: null, denominator: null, partial: false, missing_dates: [], reasons: [] };
    const parts = [...projects.map(project => ({ code: project.id, label: project.name, project_colour: project.colour as number | null })), { code: 'tools-repo', label: 'tools-repo', project_colour: null }];
    const range = (axis: 'date' | 'category'): CategoryChartRange => ({
      id: 'all', label: 'All', first_date: '2026-10-29', last_date: '2026-10-29', axis, summary: {} as never, point_summaries: [],
      series: axis === 'date'
        ? parts.map(part => ({ key: `category:"${part.code}"`, label: part.label, summary: reading, project_colour: part.project_colour, points: [{ key: '2026-10-29', label: '2026-10-29', date: '2026-10-29', actual: reading }] }))
        : [{ key: 'actual', label: 'Commits', summary: reading, points: parts.map(part => ({ key: `category:"${part.code}"`, label: part.label, date: null, actual: reading, project_colour: part.project_colour })) }],
    });
    const projection = (axis: 'date' | 'category'): CategoryChartProjection => ({ kind: 'category', today: '2026-10-29', timezone: 'UTC', range_choices: ['all'], ranges: [range(axis)], dataset_results: [], measure_values: [], split_by_project: true });
    const expected = [...bars, PROJECT_UNMATCHED_COLOUR_STEPS.lit];
    // Stacked bars and lines: one series a project.
    const chart = { type: 'chart' as const, id: 'c', kind: 'line' as const, placement: 'primary' as const, binding: {} as never };
    expect(selectedSeries(chart, 'all', projection('date')).map((item, index) => resolveTokens(seriesColor(item, index), token))).toEqual(expected);
    // Grouped bars: one bar a project.
    expect([...projectBarColours(range('category')).values()].map(colour => resolveTokens(colourStep(colour, 'lit'), token))).toEqual(expected);
  });
});
