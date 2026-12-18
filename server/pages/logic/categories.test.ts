import { prepare_document, validate_chart } from './documents.ts';
/** Retained category arithmetic and coverage. */
import { expect, test } from 'vitest';
import type {
  ChartBlock,
  CategoryChartProjection,
  MeasureValue,
} from '../../../web/src/lib/pageKit/contracts.ts';
import type { Dataset, DatasetField, DatasetResult, DatasetRow } from '../../datasets/contracts.ts';
import type { Measure } from '../../measures/contracts.ts';
import type { DatasetReading } from '../category_contracts.ts';
import {
  category_bounds,
  dataset_chart_projection,
  scalar_inputs_chart_projection,
  validate_category_chart,
  validate_category_references,
} from './categories.ts';
const NOW = Date.parse('2026-10-29T12:00:00Z') / 1000;
const FIELDS: DatasetField[] = ['n', 'd'].map((name) => ({
  name,
  label: name,
  unit: '',
  kind: 'count',
}));
function dataset(fields = FIELDS): Dataset {
  return {
    id: 'dataset',
    project_id: 'project',
    source_id: 'source',
    name: 'Counts',
    timezone: 'UTC',
    reports_every: 'day',
    dimensions: [
      { name: 'surface', label: 'Surface' },
      { name: 'country', label: 'Country' },
    ],
    fields,
    definition_revision: 2,
    created_at: NOW,
    updated_at: NOW,
  };
}
function result(day: string, rows: DatasetRow[] = [], fields = FIELDS): DatasetResult {
  return {
    dataset_id: 'dataset',
    date: day,
    rows,
    query_end_at: Date.parse(day + 'T00:00:00Z') / 1000 + 86400,
    query_start_at: null,
    unavailable_reason: null,
    limitation: null,
    provenance: {
      run_id: 'run-' + day,
      source_id: 'source',
      source_revision: 2,
      script_revision: 3,
      script_sha256: 'sha',
      definition_revision: 1,
      collected_at: NOW,
    },
    output: {
      dataset_id: 'dataset',
      definition_revision: 1,
      timezone: 'UTC',
      dimensions: dataset().dimensions,
      fields,
      required_date: day,
    },
  };
}
function row(code: string, n: number, d = 1, country = 'US'): DatasetRow {
  return { dimensions: { surface: code, country }, values: { n, d } };
}
function dataset_chart(
  options: {
    aggregation?: 'sum' | 'latest';
    kind?: ChartBlock['kind'];
    metric?: { field: string } | { numerator: string; denominator: string; scale?: number };
    filters?: { dimension: string; codes: string[] }[];
  } = {},
): ChartBlock {
  return {
    type: 'chart',
    id: 'chart',
    kind: options.kind ?? 'bar',
    placement: 'primary',
    binding: {
      kind: 'dataset',
      dataset_id: 'dataset',
      group_by: 'surface',
      filters: options.filters ?? [],
      aggregation: options.aggregation ?? 'sum',
      metric: options.metric ?? { field: 'n' },
    },
  };
}
function project(
  chart: ChartBlock,
  results: DatasetResult[],
  options: {
    definition?: Dataset;
    first?: string | null;
    last?: string;
    labels?: DatasetReading['labels'];
    ranges?: ReadonlySet<'week' | 'month' | 'all'>;
    now?: number;
    projects?: ReadonlyMap<string, { name: string }>;
  } = {},
): CategoryChartProjection {
  const reading: DatasetReading = {
    first_date: '2026-09-01',
    last_date: '2026-10-31',
    datasets: [options.definition ?? dataset()],
    results,
    labels: options.labels ?? [],
    missing_dates: [],
    sources: [],
    returned_rows: results.reduce((sum, item) => sum + item.rows.length, 0),
    matching_rows: results.reduce((sum, item) => sum + item.rows.length, 0),
    truncated: false,
  };
  return dataset_chart_projection(chart, reading, {
    now: options.now ?? NOW,
    earliest_date: results.map((item) => item.date).sort()[0] ?? null,
    first_date: options.first === null ? null : (options.first ?? '2026-10-28'),
    last_date: options.last ?? '2026-10-29',
    ranges: options.ranges,
    projects: options.projects,
  });
}
const selected = (projection: CategoryChartProjection, id = 'all') =>
  projection.ranges.find((item) => item.id === id)!;
function measure(id: string): Measure {
  return {
    id,
    project_id: 'project',
    name: id,
    unit: 'h',
    origin: 'manual',
    kind: 'reading',
    timezone: 'UTC',
    period: null,
    source_id: null,
    formula: null,
    definition_revision: 1,
    write_revision: 0,
    created_at: NOW,
    updated_at: NOW,
  };
}
function scalar(id: string, day: string, value: number | null): MeasureValue {
  return {
    measure_id: id,
    date: day,
    definition_revision: 1,
    status: value === null ? 'missing_input' : 'value',
    value,
    inputs: [],
    missing_inputs: [],
    query_start_at: null,
    query_end_at: null,
    limitation: null,
    coverage_status: 'not_applicable',
    coverage_reasons: [],
  };
}
function scalar_chart(
  kind: ChartBlock['kind'] = 'allocation',
  aggregation: 'sum' | 'latest' = 'latest',
): ChartBlock {
  return {
    type: 'chart',
    id: 'scalar-chart',
    kind,
    placement: 'primary',
    binding: {
      kind: 'scalar_inputs',
      aggregation,
      inputs: [
        {
          key: 'actual',
          label: 'Spent',
          measure_id: 'spent',
          ...(kind === 'time-budget' ? { role: 'spent' as const } : {}),
        },
        {
          key: 'target',
          label: 'Planned',
          measure_id: 'planned',
          ...(kind === 'time-budget' ? { role: 'planned' as const } : {}),
        },
      ],
    },
  };
}
function scalar_project(
  chart: ChartBlock,
  values: MeasureValue[],
  submitted: Map<string, Set<string>>,
) {
  return scalar_inputs_chart_projection(
    chart,
    new Map(['spent', 'planned'].map((key) => [key, measure(key)])),
    values,
    {
      now: NOW,
      earliest_date: '2026-10-28',
      submitted_dates: submitted,
      first_date: '2026-10-28',
      last_date: '2026-10-29',
    },
  );
}
const both = () =>
  new Map(['spent', 'planned'].map((key) => [key, new Set(['2026-10-28', '2026-10-29'])]));
test('joint filters weight ratios and preserve code identity across ranges', () => {
  const chart = dataset_chart({
    metric: { numerator: 'n', denominator: 'd', scale: 100 },
    filters: [
      { dimension: 'surface', codes: ['actual', 'target'] },
      { dimension: 'country', codes: ['US'] },
    ],
  });
  const results = [
    result('2026-10-01', [row('actual', 1, 2), row('actual', 100, 1, 'DE')]),
    result('2026-10-28', [row('target', 9, 10), row('other', 500, 1)]),
  ];
  const projection = project(chart, results, {
    first: '2026-10-01',
    last: '2026-10-28',
    labels: ['actual', 'target'].map((code) => ({
      dataset_id: 'dataset',
      dimension: 'surface',
      code,
      label: 'Renamed',
    })),
  });
  const total = selected(projection).summary.actual;
  expect([total.numerator, total.denominator]).toEqual([10, 12]);
  expect(total.value).toBeCloseTo(1000 / 12);
  expect(selected(projection, 'week').summary.actual.value).toBe(90);
  const points = selected(projection).series[0]!.points;
  expect(points.map((item) => item.key)).toEqual(['category:"actual"', 'category:"target"']);
  expect(points.map((item) => item.label)).toEqual(['Renamed', 'Renamed']);
  expect(points.every((item) => item.date === null)).toBe(true);
  const dated = project({ ...chart, kind: 'line' }, results, {
    first: '2026-10-01',
    last: '2026-10-28',
  });
  expect(selected(dated).series.map((item) => item.key)).toEqual(points.map((item) => item.key));
  expect(dated.dataset_results).toEqual(results);
});
// A selected read builds one range. Its values must be those of the same range in the
// full build, or the web and the iPhone draw different charts for one choice.
test('one selected range equals that range of the full build', () => {
  const chart = dataset_chart({ metric: { numerator: 'n', denominator: 'd', scale: 100 } });
  const results = [
    result('2026-10-01', [row('actual', 1, 2)]),
    result('2026-10-24', [row('actual', 3, 4), row('target', 5, 6)]),
    result('2026-10-28', [row('target', 9, 10)]),
  ];
  const full = project(chart, results, { first: '2026-10-01', last: '2026-10-28' });
  for (const id of ['week', 'month', 'all'] as const) {
    const one = project(chart, results, {
      first: '2026-10-01',
      last: '2026-10-28',
      ranges: new Set([id]),
    });
    expect(one.ranges).toEqual([selected(full, id)]);
  }
});
test('empty history uses captured names and missing dates never become zero', () => {
  const fields = [...FIELDS, { name: 'new', label: 'New', unit: '', kind: 'count' as const }];
  const projection = project(
    dataset_chart({ kind: 'line', metric: { field: 'new' } }),
    [result('2026-10-27'), result('2026-10-28', [], fields)],
    { definition: dataset(fields), first: '2026-10-27' },
  );
  const inspections = selected(projection).point_summaries;
  expect(inspections[0]!.summary.actual.status).toBe('missing_input');
  expect(inspections[0]!.summary.actual.reasons[0]).toContain('lacks: new');
  expect(inspections[1]!.summary.actual.value).toBe(0);
  expect(inspections[2]!.summary.actual.missing_dates).toEqual(['2026-10-29']);
  expect(selected(projection).summary.actual.value).toBe(0);
  expect(selected(projection).summary.actual.partial).toBe(true);
  const retained = project(dataset_chart(), [result('2026-10-29', [row('old', 6)])], {
    definition: dataset([fields.at(-1)!]),
    first: '2026-10-29',
  });
  expect(selected(retained).summary.actual.value).toBe(6);
});
test('latest snapshot uses one date and excludes disappeared current members', () => {
  const fields: DatasetField[] = [{ name: 'n', label: 'Balance', unit: 'USD', kind: 'snapshot' }];
  const older = result('2026-10-28', [row('actual', 100), row('target', 50)], fields),
    latest = { ...result('2026-10-29', [row('actual', 120)], fields), query_end_at: NOW };
  const chart = dataset_chart({ aggregation: 'latest', kind: 'allocation' });
  const view = selected(project(chart, [older, latest], { definition: dataset(fields) }));
  expect(view.summary.date).toBe('2026-10-29');
  expect(view.summary.actual.value).toBe(120);
  expect(view.summary.actual.partial).toBe(false);
  expect(view.series[1]!.summary).toBeNull();
  expect(view.series[1]!.points.map((point) => point.actual.value)).toEqual([50, null]);
  const empty = result('2026-10-30', [], fields),
    empty_view = selected(
      project(chart, [older, latest, empty], { definition: dataset(fields), last: '2026-10-30' }),
    );
  expect(empty_view.summary.date).toBe('2026-10-30');
  expect(empty_view.summary.actual.value).toBeNull();
  const unavailable = selected(
    project(chart, [latest, { ...empty, unavailable_reason: 'Provider unavailable' }], {
      definition: dataset(fields),
      last: '2026-10-30',
    }),
  );
  expect(unavailable.summary.actual.reasons[0]).toContain('Provider unavailable');
});
test('partial additive intervals keep subtotals without zero for omitted members', () => {
  const older = result('2026-10-28', [row('actual', 10), row('target', 20)]),
    latest = {
      ...result('2026-10-29', [row('actual', 5)]),
      query_end_at: NOW,
      query_start_at: NOW - 6 * 3600,
      limitation: 'Sampled population',
    };
  const chart = { ...dataset_chart({ kind: 'line' }), target: 40 };
  const view = selected(project(chart, [older, latest]));
  expect(view.summary.actual.value).toBe(35);
  expect(view.summary.actual.partial).toBe(true);
  expect(view.summary.difference).toBe(-5);
  expect(view.summary.meets_expectation).toBe(false);
  expect(view.series[1]!.points[1]!.actual.value).toBeNull();
  expect(view.summary.actual.reasons).toContain('Sampled population');
  const complete = selected(project(chart, [older, result('2026-10-29', latest.rows)]));
  expect(complete.series[1]!.points[1]!.actual.value).toBe(0);
  expect(complete.summary.actual.partial).toBe(false);
  expect(complete.summary.meets_expectation).toBe(false);
});
test('mixed ratio keeps additive coverage without changing snapshot emptiness', () => {
  for (const kind of ['count', 'snapshot'] as const) {
    const fields: DatasetField[] = [
        { name: 'n', label: 'Numerator', unit: '', kind },
        { name: 'd', label: 'Denominator', unit: '', kind: 'snapshot' },
      ],
      observed = { ...result('2026-10-29', [row('actual', 5, 10)], fields), query_end_at: NOW };
    const chart = {
      ...dataset_chart({
        aggregation: 'latest',
        kind: 'number',
        metric: { numerator: 'n', denominator: 'd' },
      }),
      target: 0.4,
    };
    const summary = selected(project(chart, [observed], { first: '2026-10-29' })).summary;
    expect(summary.actual.value).toBe(0.5);
    expect(summary.difference).toBeCloseTo(0.1);
    expect(summary.actual.partial).toBe(kind === 'count');
    expect(summary.meets_expectation).toBe(true);
    const empty = selected(project(chart, [{ ...observed, rows: [] }], { first: '2026-10-29' }));
    expect(empty.summary.actual.status).toBe('missing_input');
    expect(empty.summary.actual.value).toBeNull();
  }
});
test('named latest keeps unavailable submission and dynamic budget comparison', () => {
  const values = [
    scalar('spent', '2026-10-28', 3),
    scalar('planned', '2026-10-28', 8),
    scalar('spent', '2026-10-29', 4),
    scalar('planned', '2026-10-29', null),
  ];
  const budget = selected(scalar_project(scalar_chart('time-budget'), values, both()));
  expect(budget.summary.date).toBe('2026-10-29');
  expect(budget.summary.actual.value).toBe(4);
  expect(budget.summary.comparison?.value).toBeNull();
  expect(budget.summary.difference).toBeNull();
  const allocation = selected(scalar_project(scalar_chart(), values, both()));
  expect(allocation.summary.actual.value).toBeNull();
  expect(allocation.series.map((item) => item.key)).toEqual(['input:"actual"', 'input:"target"']);
  expect(allocation.series[0]!.summary).not.toBeNull();
  const good = selected(
    scalar_project(
      scalar_chart('time-budget'),
      values.slice(0, 2),
      new Map(['spent', 'planned'].map((key) => [key, new Set(['2026-10-28'])])),
    ),
  );
  expect(good.last_date).toBe('2026-10-29');
  expect(good.summary.date).toBe('2026-10-28');
  expect(good.summary.difference).toBe(-5);
  expect(good.summary.meets_expectation).toBe(true);
});
test('named additive summary supplies each allocation quantity and partial budget', () => {
  const values = [
    scalar('spent', '2026-10-28', 2),
    scalar('planned', '2026-10-28', 8),
    scalar('spent', '2026-10-29', 3),
    scalar('planned', '2026-10-29', null),
  ];
  const submitted = both();
  submitted.set('planned', new Set(['2026-10-28']));
  const allocation = selected(scalar_project(scalar_chart('allocation', 'sum'), values, submitted));
  expect(allocation.summary.actual.value).toBe(13);
  expect(allocation.summary.actual.partial).toBe(true);
  expect(allocation.series.map((item) => item.summary?.value ?? null)).toEqual([5, 8]);
  expect(allocation.summary.date).toBeNull();
  const budget = selected(scalar_project(scalar_chart('time-budget', 'sum'), values, submitted));
  expect(budget.summary.actual.value).toBe(5);
  expect(budget.summary.difference).toBe(-3);
  expect(budget.summary.meets_expectation).toBe(true);
});
test('ratio zero denominator and arithmetic limit remain explicit', () => {
  const chart = dataset_chart({ metric: { numerator: 'n', denominator: 'd', scale: 100 } });
  const view = selected(
    project(chart, [result('2026-10-29', [row('actual', 1, 0), row('target', 9, 10)])], {
      first: '2026-10-29',
    }),
  );
  expect(view.summary.actual.value).toBe(100);
  expect(view.series[0]!.points[0]!.actual.status).toBe('division_by_zero');
  const zero = selected(
    project(chart, [result('2026-10-29', [row('actual', 5, 0)])], { first: '2026-10-29' }),
  ).summary.actual;
  expect([zero.status, zero.value, zero.numerator, zero.denominator]).toEqual([
    'division_by_zero',
    null,
    5,
    0,
  ]);
  for (const current of [chart, dataset_chart()]) {
    const overflow = selected(
      project(current, [result('2026-10-29', [row('a', 1e308), row('b', 1e308)])], {
        first: '2026-10-29',
      }),
    ).summary.actual;
    expect(overflow.status).toBe('arithmetic_limit');
    expect(overflow.value).toBeNull();
  }
  const extreme = selected(
    project({ ...dataset_chart(), target: -1e308 }, [result('2026-10-29', [row('a', 1e308)])], {
      first: '2026-10-29',
    }),
  ).summary;
  expect(extreme.actual.value).toBe(1e308);
  expect(extreme.difference).toBeNull();
  expect(extreme.meets_expectation).toBe(true);
});
test('bounds clip literal calendars and refuse unbounded history', () => {
  expect(category_bounds('2026-10-29', '2026-10-01', null, null)).toEqual([
    ['week', '2026-10-23', '2026-10-29'],
    ['month', '2026-09-30', '2026-10-29'],
    ['all', '2026-10-01', '2026-10-29'],
    // 30 days.
    ['daily', '2026-09-30', '2026-10-29'],
    // 12 weeks and 12 months, but no further back than the period of the oldest data.
    ['weekly', '2026-09-28', '2026-10-29'],
    ['monthly', '2026-10-01', '2026-10-29'],
  ]);
  expect(category_bounds('0001-01-01', null, '0001-01-01', '0001-01-02')).toEqual(
    ['week', 'month', 'all', 'daily', 'weekly', 'monthly'].map((key) => [
      key,
      '0001-01-01',
      '0001-01-02',
    ]),
  );
  // A weekly dataset offers no Daily.
  expect(
    category_bounds('2026-10-29', '2026-10-01', null, null, 'week').map(([key]) => key),
  ).toEqual(['week', 'month', 'all', 'weekly', 'monthly']);
  expect(
    category_bounds('2026-10-29', '2020-01-01', null, null, 'week').filter(([key]) =>
      ['weekly', 'monthly'].includes(key),
    ),
  ).toEqual([
    ['weekly', '2026-08-10', '2026-10-29'],
    ['monthly', '2025-11-01', '2026-10-29'],
  ]);
  expect(() => category_bounds('2026-10-29', '2000-01-01', null, null)).toThrow(/narrower/);
  expect(() => category_bounds('2026-10-29', null, '2026-10-30', null)).toThrow(/reversed/);
});
test('read limits cannot produce apparently complete totals', () => {
  const reading: DatasetReading = {
    first_date: '2026-10-28',
    last_date: '2026-10-29',
    datasets: [dataset()],
    results: [],
    labels: [],
    missing_dates: [],
    sources: [],
    returned_rows: 0,
    matching_rows: 1,
    truncated: true,
  };
  expect(() =>
    dataset_chart_projection(dataset_chart(), reading, {
      now: NOW,
      earliest_date: null,
      first_date: '2026-10-28',
    }),
  ).toThrow(/complete dataset read/);
  expect(() =>
    dataset_chart_projection(
      dataset_chart(),
      { ...reading, truncated: false },
      { now: NOW, earliest_date: null, first_date: '2026-10-27' },
    ),
  ).toThrow(/complete projection interval/);
});
test('captured timezone controls DST interval coverage', () => {
  const observed = result('2026-10-25', [row('actual', 10)]),
    full = {
      ...observed,
      output: { ...observed.output, timezone: 'Europe/Berlin' },
      query_end_at: Date.parse('2026-10-25T23:00:00Z') / 1000,
    };
  expect(
    selected(project(dataset_chart(), [full], { first: '2026-10-25', last: '2026-10-25' })).summary
      .actual.partial,
  ).toBe(false);
  const partial = selected(
    project(dataset_chart(), [{ ...full, query_end_at: full.query_end_at - 1800 }], {
      first: '2026-10-25',
      last: '2026-10-25',
    }),
  );
  expect(partial.summary.actual.value).toBe(10);
  expect(partial.summary.actual.partial).toBe(true);
});
test('binding validation rejects ambiguous geometry without kind algebra', () => {
  // Shape validation precedes the ordered per-block identity and semantic checks.
  const text_block = { type: 'text', id: 'duplicate', text: 'First' };
  const bad_chart = {
    type: 'chart',
    id: 'duplicate',
    placement: 'supporting',
    kind: 'progress',
    target: -1,
    series: [],
  };
  const ordered_page = (blocks: unknown[]) => ({
    kind: 'headroom.page',
    version: 1,
    title: '',
    summary: '',
    blocks,
  });
  expect(() => prepare_document(ordered_page([text_block, bad_chart]), () => 'unused')).toThrow(
    'page: component IDs must be nonempty and unique',
  );
  expect(() => prepare_document(ordered_page([bad_chart, text_block]), () => 'unused')).toThrow(
    'progress and time-budget charts need a positive target',
  );
  // The shared plain preparer must reject JavaScript's extra year-zero calendar.
  const checklist_page = (deadline: string) => ({
    kind: 'headroom.page',
    version: 1,
    title: '',
    summary: '',
    blocks: [
      {
        type: 'checklist',
        id: 'checklist',
        items: [{ id: 'item', label: 'One', state: 'open', deadline }],
      },
    ],
  });
  expect(() => prepare_document(checklist_page('0000-01-01'), () => 'unused')).toThrow(
    'checklist item deadline must be an ISO calendar date or null',
  );
  expect(() => prepare_document(checklist_page('0001-01-01'), () => 'unused')).not.toThrow();
  for (const [date, message] of [
    ['2026-02-30', 'day is out of range for month'],
    ['2026-13-01', 'month must be in 1..12'],
    ['0000-01-01', 'year 0 is out of range'],
    ['20261029', 'reference dates must be ISO calendar dates'],
    ['2026-W44-4', 'reference dates must be ISO calendar dates'],
    ['invalid', "Invalid isoformat string: 'invalid'"],
  ]) {
    expect(() => validate_chart({ ...dataset_chart(), reference: [{ date, value: 1 }] })).toThrow(
      message,
    );
  }
  const ratio = dataset_chart({ metric: { numerator: 'n', denominator: 'd' } });
  for (const chart of [
    { ...ratio, stacked: true },
    { ...ratio, kind: 'allocation' as const },
  ])
    expect(() => validate_category_chart(chart)).toThrow(/ratio metrics/);
  expect(() => validate_category_chart({ ...ratio, measure_id: 'legacy' })).toThrow(
    /other live or authored/,
  );
  expect(() =>
    validate_category_references(
      dataset_chart({ metric: { field: 'absent' } }),
      new Map([['dataset', dataset()]]),
      new Map(),
    ),
  ).toThrow(/unknown dataset field/);
  expect(() => validate_category_chart({ ...scalar_chart(), kind: 'time-budget' })).toThrow(
    /one spent and one planned/,
  );
  validate_category_references(
    dataset_chart(),
    new Map([['dataset', dataset([{ name: 'n', label: 'Snapshot', unit: '', kind: 'snapshot' }])]]),
    new Map(),
  );
  validate_category_references(
    dataset_chart({ aggregation: 'latest' }),
    new Map([['dataset', dataset()]]),
    new Map(),
  );
  validate_category_chart(
    dataset_chart({ filters: [{ dimension: 'surface', codes: ['', 'actual', 'target'] }] }),
  );
});
test('named scalar coverage survives points comparisons and totals', () => {
  for (const coverage of ['partial', 'unknown'] as const) {
    const complete = [
      scalar('spent', '2026-10-28', 2),
      scalar('planned', '2026-10-28', 8),
      scalar('spent', '2026-10-29', 3),
      scalar('planned', '2026-10-29', 8),
    ].map((item) => ({ ...item, coverage_status: 'complete' as const }));
    for (const index of [2, 3]) {
      const values: MeasureValue[] = [...complete];
      values[index] = {
        ...values[index]!,
        coverage_status: coverage,
        coverage_reasons: ['Limited input'],
      };
      for (const aggregation of ['latest', 'sum'] as const) {
        const view = selected(
          scalar_project(scalar_chart('time-budget', aggregation), values, both()),
        );
        const summary = view.summary;
        expect(summary.actual.value).toBe(aggregation === 'latest' ? 3 : 5);
        expect(summary.difference).toBe(aggregation === 'latest' ? -5 : -11);
        expect(summary.meets_expectation).toBe(true);
        const affected = index === 2 ? summary.actual : summary.comparison!;
        expect(affected.coverage_status).toBe(coverage);
        expect(affected.partial).toBe(coverage === 'partial');
        expect(affected.reasons).toContain('Limited input');
        expect(view.point_summaries.at(-1)!.summary.meets_expectation).toBe(true);
      }
      const allocation = selected(
        scalar_project(scalar_chart('allocation', 'sum'), values, both()),
      );
      expect(allocation.summary.actual.coverage_status).toBe(coverage);
      expect(allocation.summary.actual.value).toBe(21);
    }
    expect(
      selected(scalar_project(scalar_chart('time-budget'), complete, both())).summary
        .meets_expectation,
    ).toBe(true);
  }
});

// Weekly and Monthly are the reason this unit exists: one bar per week or month, adding the
// days of a sum and taking the last snapshot of a latest. A weekly dataset keeps its own
// report dates and does not count its silent days as missing.
test('weekly and monthly bars combine the days of each calendar period', () => {
  const results = [
    result('2026-09-29', [row('a', 1)]),
    result('2026-10-05', [row('a', 2)]),
    result('2026-10-07', [row('a', 3)]),
    result('2026-10-28', [row('a', 4)]),
  ];
  const bars = (projection: CategoryChartProjection, id: string) =>
    selected(projection, id).series[0]!.points.map((point) => [point.date, point.actual.value]);
  const stacked = (aggregation: 'sum' | 'latest') => ({
    ...dataset_chart({ kind: 'bar', aggregation }),
    stacked: true,
  });
  const sum = project(stacked('sum'), results, {
    first: '2026-09-28',
    last: '2026-10-29',
  });
  expect(sum.range_choices).toEqual(['daily', 'weekly', 'monthly']);
  expect(bars(sum, 'weekly')).toEqual([
    ['2026-09-28', 1],
    ['2026-10-05', 5],
    ['2026-10-12', null],
    ['2026-10-19', null],
    ['2026-10-26', 4],
  ]);
  expect(bars(sum, 'monthly')).toEqual([
    ['2026-09-01', 1],
    ['2026-10-01', 9],
  ]);
  expect(bars(sum, 'daily')).toHaveLength(30);
  // A range that starts mid-week still groups by calendar week.
  const midweek = project(stacked('sum'), results, { first: '2026-09-30', last: '2026-10-29' });
  expect(bars(midweek, 'weekly').slice(0, 2)).toEqual([
    ['2026-09-28', null],
    ['2026-10-05', 5],
  ]);
  // A daily target compares with a day, never with a week's sum.
  const targeted = project({ ...stacked('sum'), target: 2 }, results, {
    first: '2026-09-28',
    last: '2026-10-29',
  });
  expect(selected(targeted, 'weekly').point_summaries[1]!.summary.comparison).toBeNull();
  expect(selected(targeted, 'daily').point_summaries.at(-2)!.summary.comparison?.value).toBe(2);
  const latest = project(stacked('latest'), results, {
    first: '2026-09-28',
    last: '2026-10-29',
  });
  expect(bars(latest, 'weekly').slice(0, 2)).toEqual([
    ['2026-09-28', 1],
    ['2026-10-05', 3],
  ]);
  expect(selected(latest, 'weekly').point_summaries[1]!.summary.date).toBe('2026-10-07');

  const weekly = project(stacked('sum'), [results[0]!, results[2]!, results[3]!], {
    definition: { ...dataset(), reports_every: 'week' },
    first: '2026-09-28',
    last: '2026-10-29',
  });
  expect(weekly.range_choices).toEqual(['weekly', 'monthly']);
  expect(weekly.ranges.map((item) => item.id)).not.toContain('daily');
  expect(bars(weekly, 'weekly')).toEqual([
    ['2026-09-29', 1],
    ['2026-10-07', 3],
    ['2026-10-12', null],
    ['2026-10-19', null],
    ['2026-10-28', 4],
  ]);
  const october = selected(weekly, 'monthly').series[0]!.points[1]!.actual;
  expect([october.value, october.partial, october.missing_dates]).toEqual([7, false, []]);
  // Grouped bars have no date axis. They total a window, as before.
  const grouped = project(dataset_chart({ kind: 'bar' }), results, { first: '2026-09-28' });
  expect(grouped.range_choices).toEqual(['week', 'month', 'all']);
  expect(grouped.ranges.map((item) => item.id)).toEqual(['week', 'month', 'all']);
});

test('dataset headlines use complete daily and weekly periods without changing inspection', () => {
  const results = Array.from({ length: 18 }, (_, i) => {
    const date = new Date(Date.UTC(2026, 9, 12 + i)).toISOString().slice(0, 10);
    return result(date, [row('a', i < 7 ? 1 : i < 14 ? 2 : 100)]);
  });
  const chart = { ...dataset_chart(), stacked: true };
  for (const [headline, daily, weekly] of [
    ['total', 421, 421],
    ['average', 321 / 17, 10.5],
    ['most_recent', 100, 14],
  ] as const) {
    const projection = project({ ...chart, headline }, results, {
      first: '2026-10-12',
      last: '2026-10-29',
    });
    const day = selected(projection, 'daily'),
      week = selected(projection, 'weekly');
    expect(day.summary.actual.value).toBeCloseTo(daily);
    expect(week.summary.actual.value).toBeCloseTo(weekly);
    expect(day.headline_label).toContain(
      headline === 'most_recent'
        ? 'Most recent day'
        : headline === 'average'
          ? 'Average a day'
          : 'Total',
    );
    expect(week.headline_label).toContain(
      headline === 'most_recent'
        ? 'Most recent week'
        : headline === 'average'
          ? 'Average a week'
          : 'Total',
    );
    expect(day.point_summaries.at(-1)?.summary.actual.value).toBe(100);
    expect(week.point_summaries.at(-1)?.summary.actual.value).toBe(400);
    if (headline === 'most_recent') {
      expect(day.summary.date).toBe('2026-10-28');
      expect(week.summary.date).toBe('2026-10-19');
    }
  }
  const missing = results.filter((item) => item.date !== '2026-10-27');
  missing[0] = result('2026-10-12');
  const average = selected(
    project({ ...chart, headline: 'average' }, missing, {
      first: '2026-10-12',
      last: '2026-10-29',
    }),
    'daily',
  );
  expect(average.summary.actual.value).toBeCloseTo(220 / 16);
  expect(average.summary.actual.partial).toBe(true);
  expect(average.summary.actual.missing_dates).toContain('2026-10-27');
  const original = selected(
    project(chart, results, { first: '2026-10-12', last: '2026-10-29' }),
    'daily',
  );
  expect(original.summary.actual.value).toBe(421);
  expect(original.headline_label).toBe('Total');
});

test('headline validation and empty complete periods preserve missing data', () => {
  const chart = dataset_chart();
  for (const headline of ['total', 'average', 'most_recent'] as const)
    expect(() => validate_chart({ ...chart, headline })).not.toThrow();
  expect(() => validate_chart({ ...chart, headline: 'latest' } as never)).toThrow();
  expect(() =>
    validate_chart({
      type: 'chart',
      id: 'x',
      kind: 'bar',
      placement: 'primary',
      headline: 'average',
    }),
  ).toThrow(/dataset binding/);
  for (const headline of ['average', 'most_recent'] as const) {
    const onlyToday = selected(
      project({ ...chart, headline }, [result('2026-10-29', [row('a', 8)])], {
        first: '2026-10-29',
        last: '2026-10-29',
      }),
    );
    expect(onlyToday.summary.actual.value).toBeNull();
  }
});

test('a legend line chart takes palette hues and dashed lines, a legend needs a line, and a chart split by project keeps project names without colours', () => {
  const line = (name: string, extra: object = {}) => ({
    name,
    points: [{ label: 'R1', value: 7 }],
    ...extra,
  });
  const chart = {
    type: 'chart' as const,
    id: 'council',
    kind: 'line' as const,
    placement: 'primary' as const,
    legend: true,
    series: [line('Overall'), line('Overall Opus', { color: 'teal', dashed: true })],
  };
  expect(() => validate_chart(chart)).not.toThrow();
  expect(() =>
    validate_chart({ ...chart, series: [line('Overall', { color: 'pink' })] } as never),
  ).toThrow();
  expect(() => validate_chart({ ...chart, kind: 'bar' })).toThrow(/legend needs a line chart/);

  // Distinct risk: a chart split by project must name
  // it, matching codes by exact project id only, in every form; any other split is unchanged.
  const projects = new Map([
    ['project_panels', { name: 'Panels' }],
    ['project_wren', { name: 'Wren' }],
  ]);
  const by_project: Dataset = { ...dataset(), dimensions: [{ name: 'project', label: 'Project' }] };
  const rows = ['project_panels', 'project_wren', 'panels', 'tools-repo'].map(
    (code, index): DatasetRow => ({
      dimensions: { project: code },
      values: { n: index + 1, d: 1 },
    }),
  );
  const split_chart = (group_by: string, stacked = true): ChartBlock => {
    const base = dataset_chart();
    return { ...base, stacked, binding: { ...base.binding!, group_by } } as ChartBlock;
  };
  const read = (block: ChartBlock, definition: Dataset) =>
    project(block, [result('2026-10-29', rows)], { definition, projects });
  const parts = [
    ['category:"panels"', 'panels'],
    ['category:"project_panels"', 'Panels'],
    ['category:"project_wren"', 'Wren'],
    ['category:"tools-repo"', 'tools-repo'],
  ];
  // Stacked bars and lines: each series is one part.
  for (const block of [
    split_chart('project'),
    { ...split_chart('project', false), kind: 'line' } as ChartBlock,
  ]) {
    const split = read(block, by_project);
    expect(split.split_by_project).toBe(true);
    expect(selected(split, 'week').series.every((item) => !('project_colour' in item))).toBe(true);
    expect(selected(split, 'week').series.map((item) => [item.key, item.label])).toEqual(parts);
  }
  // Grouped bars: each bar is one part.
  const grouped = read(split_chart('project', false), by_project);
  expect(grouped.split_by_project).toBe(true);
  expect(
    selected(grouped, 'week')
      .series.flatMap((item) => item.points)
      .every((point) => !('project_colour' in point)),
  ).toBe(true);
  expect(
    selected(grouped, 'week')
      .series.flatMap((item) => item.points)
      .map((point) => [point.key, point.label]),
  ).toEqual(expect.arrayContaining(parts));
  expect(selected(grouped, 'week').series.flatMap((item) => item.points)).toHaveLength(4);
  // The same codes under another dimension name keep their dataset labels.
  const other: Dataset = { ...dataset(), dimensions: [{ name: 'repo', label: 'Repo' }] };
  const renamed = rows.map((row) => ({ ...row, dimensions: { repo: row.dimensions.project! } }));
  const plain = project(split_chart('repo'), [result('2026-10-29', renamed)], {
    definition: other,
    projects,
  });
  expect(plain.split_by_project).toBeUndefined();
  expect(selected(plain, 'week').series.map((item) => item.label)).toContain('project_panels');
});

test('weekly dataset averages and most recent exclude unfinished and missing weeks', () => {
  const chart = { ...dataset_chart(), stacked: true };
  const definition = { ...dataset(), reports_every: 'week' as const };
  const rows = [result('2026-10-12', [row('a', 7)]), result('2026-10-26', [row('a', 99)])];
  const options = { definition, first: '2026-10-12', last: '2026-10-29' };
  const average = selected(project({ ...chart, headline: 'average' }, rows, options), 'weekly');
  expect(average.summary.actual.value).toBe(7);
  expect(average.summary.actual.partial).toBe(true);
  const recent = selected(project({ ...chart, headline: 'most_recent' }, rows, options), 'weekly');
  expect(recent.summary.actual.value).toBe(7);
  expect(recent.summary.date).toBe('2026-10-12');
  expect(recent.point_summaries.at(-1)?.summary.actual.value).toBe(99);
  const snapshots = Array.from({ length: 14 }, (_, i) =>
    result(new Date(Date.UTC(2026, 9, 12 + i)).toISOString().slice(0, 10), [row('a', i + 1)]),
  );
  const latestChart = {
    ...dataset_chart({ aggregation: 'latest' }),
    stacked: true,
    headline: 'average' as const,
  };
  const latestAverage = selected(
    project(latestChart, snapshots, { first: '2026-10-12', last: '2026-10-29' }),
    'weekly',
  );
  expect(latestAverage.summary.actual.value).toBe(10.5);
});

test('monthly headlines use the last complete calendar month', () => {
  const chart = { ...dataset_chart(), stacked: true };
  const rows = Array.from({ length: 59 }, (_, i) =>
    result(new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10), [
      row('a', i < 30 ? 1 : 2),
    ]),
  );
  const options = { first: '2026-09-01', last: '2026-10-29' };
  const average = selected(project({ ...chart, headline: 'average' }, rows, options), 'monthly');
  const recent = selected(project({ ...chart, headline: 'most_recent' }, rows, options), 'monthly');
  expect(average.summary.actual.value).toBe(30);
  expect(average.headline_label).toContain('Average a month');
  expect(recent.summary.actual.value).toBe(30);
  expect(recent.summary.date).toBe('2026-09-01');
});

test('weekly report periods start on their own Wednesday, including the first All result', () => {
  const chart = { ...dataset_chart(), stacked: true };
  const definition = { ...dataset(), reports_every: 'week' as const };
  const rows = [
    result('2026-10-07', [row('a', 14)]),
    {
      ...result('2026-10-14', [row('a', 28)]),
      query_start_at: Date.parse('2026-10-14T00:00:00Z') / 1000,
      query_end_at: Date.parse('2026-10-21T00:00:00Z') / 1000,
    },
    result('2026-10-21', [row('a', 3)]),
  ];
  for (const day of ['2026-10-26', '2026-10-27']) {
    const options = {
      definition,
      first: null,
      last: day,
      now: Date.parse(day + 'T12:00:00Z') / 1000,
    };
    for (const range of ['weekly', 'all']) {
      const average = selected(project({ ...chart, headline: 'average' }, rows, options), range);
      const recent = selected(project({ ...chart, headline: 'most_recent' }, rows, options), range);
      expect(average.summary.actual.value, `${day}/${range}`).toBe(21);
      expect(average.headline_label).toBe('Average a week');
      expect(recent.summary.actual.value).toBe(28);
      expect(recent.summary.date).toBe('2026-10-14');
    }
  }
});
