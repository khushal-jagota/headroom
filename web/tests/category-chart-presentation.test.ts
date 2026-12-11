import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CategoryChartProjection, CategoryChartRange, CategoryChartSummary, CategoryChartValue, ChartBlock } from '../src/lib/pageKit/contracts';
import { allocationData, chartData, chartHeadline, chartTone, chosenRange, comparisonText, formatAxisTick, hasCountAxis, rangeChoices, selectedSeries } from '../src/lib/charts/presentation';
import { AllocationCard, ProgressCard, TimeBudgetCard } from '../src/lib/charts/components/indicators';
import { ChartView } from '../src/lib/charts/ChartView';

const chart: ChartBlock = {
  type: 'chart', id: 'categories', kind: 'line', placement: 'primary',
  binding: { kind: 'dataset', dataset_id: 'sales', group_by: 'team', filters: [], aggregation: 'sum', metric: { numerator: 'won', denominator: 'offered' } },
  direction: 'atleast', target: 0.5, format: { decimals: 2 },
};
const reading = (value: number | null, partial = false, reasons: string[] = []): CategoryChartValue => ({
  status: value === null ? 'missing_input' : 'value', value, numerator: null, denominator: null,
  partial, missing_dates: partial ? ['2026-10-28'] : [], reasons,
});
const summary = (actual: CategoryChartValue, comparison: CategoryChartValue | null, difference: number | null, meets: boolean | null, date: string | null): CategoryChartSummary => ({
  actual, comparison, difference, meets_expectation: meets, date,
});
const dateRange: CategoryChartRange = {
  id: 'all', label: 'All time', first_date: '2026-10-28', last_date: '2026-10-29', axis: 'date',
  series: [
    { key: 'category:actual', label: 'Actual', summary: reading(0.4), points: [
      { key: '2026-10-28', label: '2026-10-28', date: '2026-10-28', actual: reading(0.3) },
      { key: '2026-10-29', label: '2026-10-29', date: '2026-10-29', actual: reading(0.6) },
    ] },
    { key: 'category:target', label: 'Target', summary: reading(0.8), points: [
      { key: '2026-10-28', label: '2026-10-28', date: '2026-10-28', actual: reading(0.7) },
      { key: '2026-10-29', label: '2026-10-29', date: '2026-10-29', actual: reading(0.9) },
    ] },
  ],
  summary: summary(reading(0.41), reading(0.5), -0.09, false, null),
  point_summaries: [
    { key: '2026-10-28', summary: summary(reading(0.32), reading(0.5), -0.18, false, '2026-10-28') },
    { key: '2026-10-29', summary: summary(reading(0.55), reading(0.5), 0.05, true, '2026-10-29') },
  ],
};
const projection = (range: CategoryChartRange, range_choices: CategoryChartProjection['range_choices'] = ['week', 'month', 'all']): CategoryChartProjection => ({ kind: 'category', today: '2026-10-29', timezone: 'UTC', range_choices, ranges: [range], dataset_results: [], measure_values: [] });
const retainedResult = (): CategoryChartProjection['dataset_results'][number] => ({
  dataset_id: 'sales', date: '2026-10-29', rows: [], query_start_at: null, query_end_at: Date.parse('2026-10-29T18:00:00Z') / 1000,
  unavailable_reason: null, limitation: 'Partial interval',
  provenance: { run_id: 'run', source_id: 'source', source_revision: 1, script_revision: 1, script_sha256: 'hash', definition_revision: 1, collected_at: 0 },
  output: { dataset_id: 'sales', definition_revision: 1, timezone: 'UTC', dimensions: [], fields: [], required_date: '2026-10-29' },
});

describe('category chart projection adapters', () => {
  it('uses supplied range and point summaries, preserving namespaced keys and corrected labels', () => {
    const source = projection(dateRange);
    const data = chartData(chart, [], 'all', source);
    expect(data.map(item => item.key)).toEqual(['2026-10-28', '2026-10-29']);
    expect(data[0].values).toEqual({ 'category:actual': 0.3, 'category:target': 0.7, target: 0.5 });
    expect(data[0].comparisons).toBeUndefined();
    expect(data.map(item => item.position)).toEqual([0, 1]);
    expect(chartHeadline(chart, data, null, source)).toMatchObject({ value: 0.41, target: 0.5, categorySummary: { difference: -0.09 } });
    expect(chartHeadline(chart, data, '2026-10-29', source)).toMatchObject({ value: 0.55, label: 'Oct 29' });
    expect(comparisonText(chart, 0.41, 0.5, undefined, dateRange.summary)).toBe('0.09 below target');
    const corrected = projection({ ...dateRange, series: dateRange.series.map(item => item.key === 'category:actual' ? { ...item, label: 'Revised Actual', points: item.points.map(point => point.key === '2026-10-29' ? { ...point, actual: reading(0.8) } : point) } : item), point_summaries: dateRange.point_summaries.map(item => item.key === '2026-10-29' ? { ...item, summary: summary(reading(0.75), reading(0.5), 0.25, true, '2026-10-29') } : item) });
    expect(selectedSeries(chart, 'all', corrected)[0]).toMatchObject({ key: 'category:actual', name: 'Revised Actual' });
    expect(chartHeadline(chart, chartData(chart, [], 'all', corrected), '2026-10-29', corrected).value).toBe(0.75);
    const week: CategoryChartRange = { ...dateRange, id: 'week', label: 'Week', summary: summary(reading(0.62), reading(0.5), 0.12, true, null) };
    const ranged = { ...source, ranges: [week, dateRange] };
    expect(chartHeadline(chart, chartData(chart, [], 'week', ranged), null, ranged, 'week').value).toBe(0.62);
    expect(chartHeadline(chart, chartData(chart, [], 'week', ranged), 'removed-key', ranged, 'week').value).toBe(0.62);
  });

  it('keeps category codes as opaque inspection keys even when they resemble dates or reserved series', () => {
    const grouped: ChartBlock = { ...chart, kind: 'bar' };
    const range: CategoryChartRange = {
      ...dateRange, axis: 'category',
      series: [{ key: 'actual', label: 'Current', summary: reading(9), points: [
        { key: 'category:2026-10-29', label: 'Revised label', date: null, actual: reading(4) },
        { key: 'category:target', label: 'Target code', date: null, actual: reading(5) },
      ] }],
      summary: summary(reading(9), null, null, null, null),
      point_summaries: [
        { key: 'category:2026-10-29', summary: summary(reading(4), null, null, null, null) },
        { key: 'category:target', summary: summary(reading(5), null, null, null, null) },
      ],
    };
    const source = projection(range), data = chartData(grouped, [], 'all', source);
    expect(data.map(item => item.axisLabel)).toEqual(['Revised label', 'Target code']);
    expect(data.map(item => item.position)).toEqual([undefined, undefined]);
    expect(chartHeadline(grouped, data, 'category:target', source)).toMatchObject({ value: 5, label: 'Target code' });
  });

  it('compares partial values and preserves provider limits in inspection details', () => {
    const partial = summary(reading(0.45, true, ['Provider returned a partial interval.']), reading(0.5), -0.05, false, null);
    expect(chartTone(chart, 0.45, 0.5, undefined, partial)).toBe('bad');
    expect(comparisonText(chart, 0.45, 0.5, undefined, partial)).toBe('0.05 below target');
    const pointsChart: ChartBlock = { ...chart, unit: '%', difference_unit: 'pp', comparison_decimals: 1 };
    expect(comparisonText(pointsChart, 45, 50, undefined, summary(reading(45, true), reading(50), -5, false, null))).toBe('5.0 pp below target');
    expect(comparisonText(pointsChart, 45, 50, undefined, summary(reading(45), reading(50), -5, false, null))).toBe('5.0 pp below target');
    expect(comparisonText(chart, 0.45, undefined, undefined, { ...partial, comparison: null, difference: null })).toBe('');
    expect(chartData(chart, [], 'all')).toEqual([]);
    expect(chartHeadline(chart, [], null, undefined).value).toBeUndefined();
  });

  it('keeps comparisons concise and draws no observation details', () => {
    const source = projection({ ...dateRange, summary: summary(reading(0.45, true), reading(0.5), -0.05, false, null) });
    source.dataset_results = [retainedResult()];
    source.ranges[0].summary.actual.reasons = ['Provider returned a partial interval.', 'The query covers only part of 2026-10-29.'];
    for (const placement of ['primary', 'supporting'] as const) {
      const markup = renderToStaticMarkup(createElement(ChartView, {
        block: { ...chart, placement }, values: [], projection: source, narrow: true, preferenceKey: `coverage-${placement}`,
      }));
      expect(markup).not.toContain('<details');
      expect(markup).not.toContain('Observation details');
      expect(markup.match(/0.05 below target/g)).toHaveLength(1);
      expect(markup).not.toContain('Provider returned');
    }
  });

  it('uses whole ticks for counts and whole readings, and keeps fractional ticks for fractional readings', () => {
    const source = projection(dateRange);
    source.dataset_results = [retainedResult()];
    const countChart: ChartBlock = { ...chart, binding: { kind: 'dataset', dataset_id: 'sales', group_by: 'team', filters: [], aggregation: 'sum', metric: { field: 'won' } } };
    source.dataset_results[0].output.fields = [{ name: 'won', label: 'Won', unit: 'tickets', kind: 'count' }];
    expect(hasCountAxis(countChart, source)).toBe(true);
    expect(hasCountAxis(chart, source)).toBe(false);
    source.ranges[0] = { ...dateRange, summary: summary(reading(2), null, null, null, null), series: [{ key: 'actual', label: 'Won', summary: reading(2), points: [
      { key: '2026-10-28', label: '2026-10-28', date: '2026-10-28', actual: reading(0) },
      { key: '2026-10-29', label: '2026-10-29', date: '2026-10-29', actual: reading(2) },
    ] }], point_summaries: [] };
    const countMarkup = renderToStaticMarkup(createElement(ChartView, { block: countChart, values: [], projection: source, narrow: false, preferenceKey: 'count-axis' }));
    expect([...countMarkup.matchAll(/<b>(.*?)<\/b>/g)].map(match => match[1])).toEqual(['0', '1', '2']);
    source.dataset_results[0].output.fields[0].kind = 'amount';
    expect(hasCountAxis(countChart, source)).toBe(false);
    // An amount whose readings on show are all whole still reads in whole steps.
    const wholeAmountMarkup = renderToStaticMarkup(createElement(ChartView, { block: countChart, values: [], projection: source, narrow: false, preferenceKey: 'whole-amount-axis' }));
    expect([...wholeAmountMarkup.matchAll(/<b>(.*?)<\/b>/g)].map(match => match[1])).toEqual(['0', '1', '2']);
    source.ranges[0].series[0].points[1].actual = reading(1.5);
    const fractionalMarkup = renderToStaticMarkup(createElement(ChartView, { block: countChart, values: [], projection: source, narrow: false, preferenceKey: 'amount-axis' }));
    expect([...fractionalMarkup.matchAll(/<b>(.*?)<\/b>/g)].map(match => match[1])).toEqual(['0', '0.5', '1', '1.5']);
    expect([0, 0.25, 0.5, 0.75, 1].map(value => formatAxisTick(chart, value))).toEqual(['0', '0.25', '0.5', '0.75', '1']);
    expect(formatAxisTick({ ...chart, unit: '%' }, 0.025)).toBe('0.025%');
    expect(formatAxisTick({ ...chart, format: { prefix: '€' }, stacked: true }, 0.25)).toBe('€0.25');
    expect(formatAxisTick({ ...chart, unit: 'tickets' }, 1000)).toBe('1k');
  });

  it('uses supplied allocation totals and excludes former snapshot members', () => {
    const allocation: ChartBlock = { ...chart, kind: 'allocation', binding: { ...chart.binding!, aggregation: 'latest' } };
    const range: CategoryChartRange = {
      ...dateRange, axis: 'date',
      series: [
        { key: 'category:2026-10-29', label: 'Date code', summary: reading(7), points: [{ key: '2026-10-29', label: '2026-10-29', date: '2026-10-29', actual: reading(4) }] },
        { key: 'category:old', label: 'Former', summary: null, points: [{ key: '2026-10-29', label: '2026-10-29', date: '2026-10-29', actual: reading(null) }] },
      ],
      summary: summary(reading(10), null, null, null, '2026-10-29'),
      point_summaries: [{ key: '2026-10-29', summary: summary(reading(6), null, null, null, '2026-10-29') }],
    };
    const data = chartData(allocation, [], 'all', projection(range));
    const series = selectedSeries(allocation, 'all', projection(range));
    expect(allocationData(data, series, range)).toMatchObject({ total: 10, series: [{ key: 'category:2026-10-29' }], reading: { values: { 'category:2026-10-29': 7 } } });
    expect(allocationData(data, series, range, '2026-10-29')).toMatchObject({ total: 6, reading: { values: { 'category:2026-10-29': 4 } } });
  });

  it('retains native indicator colors for partial values and keeps missing plans finite', () => {
    const partial = summary(reading(7, true), reading(10), -3, false, '2026-10-29');
    const progress = renderToStaticMarkup(createElement(ProgressCard, { block: { ...chart, kind: 'progress', target: 10 }, value: 7, summary: partial }));
    expect(progress).toContain('var(--chart-primary)');
    expect(progress).not.toContain('var(--chart-muted)');
    const budget = renderToStaticMarkup(createElement(TimeBudgetCard, { block: { ...chart, kind: 'time-budget', target: 10 }, value: 7, summary: { ...partial, meets_expectation: true } }));
    expect(budget).toContain('var(--chart-primary)');
    expect(budget).not.toContain('var(--chart-muted)');
    const missing = renderToStaticMarkup(createElement(TimeBudgetCard, { block: { ...chart, kind: 'time-budget', target: undefined }, value: 7, summary: summary(reading(7), reading(null), null, null, null) }));
    expect(missing).not.toMatch(/NaN|Infinity/);
    expect(missing).toContain('Planned reading unavailable');
  });

  it('uses the supplied planned reading for a named scalar budget target', () => {
    const budget: ChartBlock = {
      ...chart, kind: 'time-budget', target: 999,
      binding: { kind: 'scalar_inputs', aggregation: 'latest', inputs: [
        { key: 'spent', label: 'Spent', measure_id: 'spent', role: 'spent' },
        { key: 'planned', label: 'Planned', measure_id: 'planned', role: 'planned' },
      ] },
    };
    const range: CategoryChartRange = {
      ...dateRange, series: [], summary: summary(reading(7), reading(10), -3, true, '2026-10-29'), point_summaries: [],
    };
    const source = projection(range);
    const current = chartHeadline(budget, chartData(budget, [], 'all', source), null, source);
    expect(current).toMatchObject({ value: 7, target: 10 });
    expect(chartTone(budget, current.value, current.target, current.point, current.categorySummary)).toBe('good');
    const partial = summary(reading(7, true), reading(10), -3, true, '2026-10-29');
    expect(chartTone(budget, 7, 10, undefined, partial)).toBe('good');
  });
});

it('compares unknown scalar category values across all indicator readouts', () => {
  const unknown: CategoryChartValue = { ...reading(7), coverage_status: 'unknown', reasons: ['The scalar period lacks query bounds.'] };
  const uncertain = summary(unknown, reading(5), 2, true, '2026-10-29');
  const source = projection({ ...dateRange, summary: uncertain, point_summaries: [{ key: '2026-10-29', summary: uncertain }] });
  expect(chartTone(chart, 7, 5, undefined, uncertain)).toBe('good');
  expect(comparisonText(chart, 7, 5, undefined, uncertain)).toBe('2.00 above target');
  const headline = chartHeadline(chart, chartData(chart, [], 'all', source), null, source);
  expect(headline).toMatchObject({ value: 7, target: 5, coverage_status: 'unknown' });
  for (const kind of ['progress', 'time-budget', 'gauge'] as const) {
    const markup = renderToStaticMarkup(createElement(ChartView, { block: { ...chart, kind }, values: [], projection: source, narrow: false, preferenceKey: `unknown-${kind}` }));
    expect(markup).not.toContain('Coverage unavailable');
    expect(markup).not.toContain('Observation details');
    if(kind==='progress')expect(markup).toContain('var(--accent-done)');
    if(kind==='gauge')expect(markup).toContain('On target');
  }
});


it('passes the resolved suffix to headline counters, supporting counters, and the gauge unit span', () => {
  const block: ChartBlock = {
    ...chart, binding: undefined, unit: 'exception events', format: { decimals: 0 }, target: 10,
    series: [{ name: 'Current', points: [{ label: 'Today', value: 7 }] }],
  };
  for (const placement of ['primary', 'supporting'] as const) {
    const markup = renderToStaticMarkup(createElement(ChartView, {
      block: { ...block, placement }, values: [], narrow: true, preferenceKey: `unit-${placement}`,
    }));
    // Counter accessibility text and the separate visible suffix receive the same separator.
    expect(markup).toMatch(/<span[^>]*>7 exception events<\/span>/);
    expect(markup).toMatch(/<span[^>]*> exception events<\/span>/);
  }
  const gauge = renderToStaticMarkup(createElement(ChartView, {
    block: { ...block, kind: 'gauge' }, values: [], narrow: false, preferenceKey: 'unit-gauge',
  }));
  expect(gauge).toContain('aria-valuetext="7 exception events');
  expect(gauge).toMatch(/<span class="[^"]*unit[^"]*"> exception events<\/span>/);
});

it('keeps indicator counters, legends, and accessible readings consistent without changing percentage allocations', () => {
  const block: ChartBlock = { ...chart, binding: undefined, unit: 'hours', format: { decimals: 1 }, target: 10 };
  const progress = renderToStaticMarkup(createElement(ProgressCard, { block: { ...block, kind: 'progress' }, value: 7 }));
  expect(progress).toContain('aria-valuetext="7.0 hours of 10.0 hours"');
  const budget = renderToStaticMarkup(createElement(TimeBudgetCard, { block: { ...block, kind: 'time-budget' }, value: 7 }));
  expect(budget).toMatch(/<span[^>]*>7.0 hours<\/span>/);
  expect(budget).toContain('aria-label="7.0 hours spent of 10.0 hours planned. 3.0 hours remaining."');
  expect(budget).toContain('aria-label="Remaining, 3.0 hours"');
  const allocation: ChartBlock = { ...block, kind: 'allocation' };
  const data = [{ key: 'Today', label: 'Today', values: { actual: 7 } }];
  const series = [{ key: 'actual', name: 'Current', points: [] }];
  const absolute = renderToStaticMarkup(createElement(AllocationCard, { block: allocation, data, series }));
  expect(absolute).toMatch(/<span[^>]*>7.0 hours<\/span>/);
  expect(absolute).toContain('aria-label="Current, 7.0 hours, 100 percent"');
  const percentage = renderToStaticMarkup(createElement(AllocationCard, {
    block: { ...allocation, allocation_mode: 'percentage', format: { prefix: '€', suffix: 'ignored' } }, data, series,
  }));
  expect(percentage).toMatch(/<span[^>]*>100%<\/span>/);
  expect(percentage).toContain('aria-label="Current, 100%"');
  expect(percentage).not.toContain('ignored');
  const literal = renderToStaticMarkup(createElement(TimeBudgetCard, {
    block: { ...block, kind: 'time-budget', format: { suffix: 'h' } }, value: 7,
  }));
  expect(literal).toMatch(/<span[^>]*>7h<\/span>/);
});

// The switch offers what each chart can draw, in one place: the title row. A weekly
// dataset offers no Daily, and hand-written points with no ranges have no switch at all.
describe('chart units', () => {
  const stacked: ChartBlock = { ...chart, kind: 'bar', stacked: true };
  const weekly: CategoryChartRange = { ...dateRange, id: 'weekly', label: 'Weekly', series: dateRange.series.map(item => ({ ...item, points: item.points.map((point, index) => ({ ...point, key: ['2026-10-19', '2026-10-26'][index]!, date: ['2026-10-19', '2026-10-26'][index]! })) })), point_summaries: [] };
  it('offers each chart its own choices and opens on the smallest unit', () => {
    expect(rangeChoices(stacked, projection(weekly, ['daily', 'weekly', 'monthly']))).toEqual([['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly']]);
    expect(rangeChoices(stacked, projection(weekly, ['weekly', 'monthly'])).map(([id]) => id)).toEqual(['weekly', 'monthly']);
    expect(chosenRange('month', ['weekly', 'monthly'])).toBe('weekly');
    expect(chosenRange('monthly', ['daily', 'weekly', 'monthly'])).toBe('monthly');
    expect(chosenRange('week', ['week', 'month', 'all'])).toBe('week');
    expect(chosenRange('daily', ['week', 'month', 'all'])).toBe('month');
    expect(rangeChoices({ type: 'chart', id: 'authored', kind: 'bar', placement: 'primary', series: [{ name: 'A', points: [] }] })).toEqual([]);
  });
  it('names a weekly bar by its week and puts the switch in the title row', () => {
    const data = chartData(stacked, [], 'weekly', projection(weekly, ['weekly', 'monthly']));
    expect(data.map(item => [item.label, item.axisLabel])).toEqual([['Week of Oct 19', 'Oct 19'], ['Week of Oct 26', 'Oct 26']]);
    const monthly = chartData(stacked, [], 'monthly', projection({ ...weekly, id: 'monthly' }, ['weekly', 'monthly']));
    expect(monthly.map(item => [item.label, item.axisLabel])).toEqual([['October 2026', 'Oct'], ['October 2026', 'Oct']]);
    for (const compact of [false, true]) {
      const html = renderToStaticMarkup(createElement(ChartView, { block: stacked, values: [], projection: projection(weekly, ['weekly', 'monthly']), narrow: false, preferenceKey: 'units-test', compact }));
      const top = html.slice(html.indexOf('class="metric-top"'), html.indexOf('</div>', html.indexOf('aria-label="Time range"')));
      expect(top).toContain('>Weekly<');
      expect(top).toContain('>Monthly<');
      expect(html).not.toContain('>Daily<');
    }
  });
});

it('shows the server headline label, then the inspected date and value', () => {
  const block: ChartBlock = { ...chart, kind: 'bar', stacked: true, headline: 'most_recent' };
  const range = { ...dateRange, headline_label: 'Most recent week', summary: summary(reading(0.41), null, null, null, '2026-10-19') };
  const source = projection(range), data = chartData(block, [], 'all', source);
  expect(chartHeadline(block, data, null, source)).toMatchObject({ value: 0.41, figureLabel: 'Most recent week · Week of Oct 19' });
  expect(chartHeadline(block, data, '2026-10-29', source)).toMatchObject({ value: 0.55, figureLabel: 'Oct 29' });
  const markup = renderToStaticMarkup(createElement(ChartView, { block, values: [], projection: source, narrow: false, preferenceKey: 'headline-label' }));
  expect(markup).toContain('Most recent week · Week of Oct 19');
});
