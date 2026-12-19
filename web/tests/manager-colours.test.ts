// @ts-expect-error -- the tests' type check has no Node types; vitest runs in Node.
import { readFileSync } from 'node:fs';
import { MANAGER_COLOURS, AVATAR_COLOURS } from '../../server/managers/logic/avatar';
import { describe, expect, it } from 'vitest';
import type { CategoryChartProjection, CategoryChartRange, CategoryChartValue } from '../src/lib/pageKit/contracts';
import { selectedSeries } from '../src/lib/charts/presentation';
import { LINE_PALETTE, seriesColor } from '../src/lib/charts/components/indicators';
import { projectBarColours, resolveTokens } from '../src/lib/charts/components/bar-chart';

describe('Manager and chart palettes', () => {
  it('covers every avatar with frame steps and uses series order for project charts', () => {
    const css = readFileSync(new URL('../../assets/tokens.css', import.meta.url), 'utf8') as string;
    const tokens = new Map([...css.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map(match => [match[1], match[2]]));
    const token = (name: string) => tokens.get(name) ?? 'missing';
    expect(MANAGER_COLOURS).toHaveLength(13);
    for (const colour of AVATAR_COLOURS) for (const step of ['deep','rest','lit','fill','light'])
      expect(token(`--${colour}-${step}`)).toMatch(/^(oklch\(.+\)|#[0-9a-f]{6})$/);
    // Keep the cross-client palette check on the series order that identifies chart parts.
    const theme = readFileSync(new URL('../../ios/Panels/Core/Theme/Theme.swift', import.meta.url), 'utf8') as string;
    expect(JSON.parse(theme.match(/static let seriesNames = (\[.*\])/)?.[1] ?? '[]')).toEqual(LINE_PALETTE);
    // The iPhone paints avatars from its own copy of each avatar colour's steps, in AVATAR_COLOURS order.
    // Avatars take the root steps (the first definition), not the gutter's softer overrides.
    const rootToken = (name: string) => css.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1] ?? 'missing';
    const avatars = readFileSync(new URL('../../ios/Panels/Core/Theme/AvatarPalette.swift', import.meta.url), 'utf8') as string;
    const copies = [...avatars.matchAll(/ColourSteps\(("[^\n]*")\)/g)].map(line => [...line[1].matchAll(/"([^"]+)"/g)].map(step => step[1]));
    expect(copies.slice(0, AVATAR_COLOURS.length)).toEqual(AVATAR_COLOURS.map(colour => ['deep','rest','lit','fill','light'].map(step => rootToken(`--${colour}-${step}`))));
    const reading: CategoryChartValue = { status: 'value', value: 1, numerator: null, denominator: null, partial: false, missing_dates: [], reasons: [] };
    const parts = [{code:'project_b', label:'Birch'}, {code:'project_a', label:'Apple'}, {code:'tools', label:'tools'}];
    const range = (axis: 'date' | 'category'): CategoryChartRange => ({
      id: 'all', label: 'All', first_date: '2026-10-29', last_date: '2026-10-29', axis, summary: {} as never, point_summaries: [],
      series: axis === 'date'
        ? parts.map(part => ({ key: `category:"${part.code}"`, label: part.label, summary: reading, points: [{ key: '2026-10-29', label: '2026-10-29', date: '2026-10-29', actual: reading }] }))
        : [{ key: 'actual', label: 'Commits', summary: reading, points: parts.map(part => ({ key: `category:"${part.code}"`, label: part.label, date: null, actual: reading })) }],
    });
    const projection = (axis: 'date' | 'category'): CategoryChartProjection => ({ kind: 'category', today: '2026-10-29', timezone: 'UTC', range_choices: ['all'], ranges: [range(axis)], dataset_results: [], measure_values: [], split_by_project: true });
    const expected = ['blue','orange','teal'].map(name => token('--chart-series-' + name));
    // Stacked bars and lines: one series a project.
    const chart = { type: 'chart' as const, id: 'c', kind: 'line' as const, placement: 'primary' as const, binding: {} as never };
    expect(selectedSeries(chart, 'all', projection('date')).map((item, index) => resolveTokens(seriesColor(item, index), token))).toEqual(expected);
    // Grouped bars: one bar a project.
    expect([...projectBarColours(range('category')).values()].map(colour => resolveTokens(colour, token))).toEqual(expected);
  });
});
