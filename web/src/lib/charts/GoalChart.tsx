import React, { useState, useMemo, useRef, useLayoutEffect, useEffect } from 'react';
import type { ChartBlock, MeasureValue, ChartProjection, GoalResponse } from '../goals/contracts';
import { LineChart, type LineChartDatum, type LineChartSeries } from './components/line-chart-integrated';
import { AnimatedCounter } from './components/animated-counter';
import { CompletionReading } from './components/completion-reading';
import { SupportingMetric } from './components/supporting-metric';
import { Gauge } from './components/gauge';
import { ProgressCard, TimeBudgetCard, AllocationCard, seriesColor } from './components/goal-indicators';
import { SeriesLegend } from './components/series-legend';
import { Bars, comparisonColor } from './components/bar-chart';
import { chartData, chartHeadline, chartTone, comparisonText, readingSuffix, formatReading, formatTrimmedReading, formatAxisTick, hasCountAxis, missingReadingText, readChartPreference, selectedSeries, selectedTarget, selectedDomain, allocationSummary, categoryRange, hasDateAxis, seriesKey, allocationData } from './presentation';
import './theme.css';

const colors = { good: 'var(--accent-done)', bad: 'var(--accent-error)', attention: 'var(--accent-attention)', neutral: 'var(--text-muted)' };
// A trend line keeps its per-reading status, drawn in calmer tones than the status text.
const lineColors = { good: 'var(--chart-line-good)', bad: 'var(--chart-line-bad)', attention: 'var(--chart-line-attention)', neutral: colors.neutral };
const C = { green: colors.good, blue: 'var(--accent-bright)', reference: 'var(--chart-reference)' };
export type GoalChartProps = { block: ChartBlock; values: MeasureValue[]; projection?: ChartProjection; narrow: boolean; preferenceKey: string; completed?: boolean; status?: GoalResponse['status']; compact?: boolean; integrated?: boolean; wide?: boolean; chatSnapshot?: boolean };

/** Plot heights, as staging: a goal card's (compact) and every full chart's. */
// A goal card's chart is a glance, not the page's main surface: 120px (the goal page keeps 216).
const PLOT_HEIGHT = { compact: 120, regular: 216, wide: 216 };

/** The period switch is the shared segmented control (app.css, .segmented), in React. */
export function Range({ value, onChange, block }: { value: string; onChange: (v: string) => void; id: string; block: ChartBlock; projection?: ChartProjection }) {
  // A bound chart always offers all three. A selected read sends only the one on screen.
  const choices = (block.binding ? undefined : block.ranges)?.map(r => [r.id, r.label]) ?? [['week', 'Week'], ['month', 'Month'], ['all', 'All time']];
  return <div className="ranges segmented" role="group" aria-label="Time range">{choices.map(([key, label]) => <button type="button" className="segmented-option" key={key} aria-pressed={value === key} onClick={() => onChange(key)}>
    {label}
  </button>)}</div>;
}

function Comparison({ block, data, headline, supporting = false }: { block: ChartBlock; data: LineChartDatum[]; headline: ReturnType<typeof chartHeadline>; supporting?: boolean }) {
  const { value, target, label, missingCount } = headline;
  const text = value === undefined ? supporting ? 'Current reading unavailable' : missingReadingText(data, label) : block.expectation && target === undefined ? 'Expected reading unavailable' : comparisonText(block, value, target, headline.point, headline.categorySummary, headline.coverage_status);
  const tone = !block.binding && block.kind === 'progress' && value !== undefined && target !== undefined && value < target ? C.blue : colors[chartTone(block, value, target, headline.point, headline.categorySummary, headline.coverage_status)];
  return <div className="comparison" style={{ color: tone }}>{text}
    {block.aggregate === 'sum' && !label && value !== undefined && missingCount > 0 && <span className="partial-reading"> · {missingCount} missing {missingCount === 1 ? 'reading' : 'readings'}</span>}
  </div>;
}


export function GoalChart({ block, values, projection, narrow, preferenceKey, completed = false, status = 'neutral', compact: small = false, integrated = false, wide = false, chatSnapshot = false }: GoalChartProps) {
  const [preferences, setPreferences] = useState(() => {
    const saved = chatSnapshot ? { range: 'all', expanded: false } : readChartPreference(preferenceKey);
    return block.ranges?.length && !block.ranges.some(r => r.id === saved.range) ? { ...saved, range: block.ranges[0].id } : saved;
  });
  // A range still on its way keeps the last drawn one on screen. Nothing empty shows.
  const drawnRef = useRef<string | null>(null);
  const loaded = projection?.kind !== 'category' || projection.ranges.some(item => item.id === preferences.range);
  const drawn = loaded ? preferences.range : drawnRef.current ?? preferences.range;
  useEffect(() => { drawnRef.current = drawn; }, [drawn]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const setActive = (datum: LineChartDatum | null) => setActiveKey(datum?.key ?? null);
  const root = useRef<HTMLElement>(null), focusInside = useRef(false);
  const compact = small || block.placement === 'supporting', foldable = block.placement === 'supporting' && narrow;
  const data = useMemo(() => chartData(block, values, drawn, projection), [block, values, drawn, projection]);
  const authoredSeries = useMemo(() => selectedSeries(block, drawn, projection), [block, drawn, projection]);
  if (activeKey !== null && !data.some(item => item.key === activeKey)) setActiveKey(null);
  const selectedRange = categoryRange(projection, drawn);
  const headline = chartHeadline(block, data, activeKey, projection, drawn), summary = chartHeadline(block, data, null, projection, drawn);
  const { value, target } = headline;
  const displayBlock = useMemo(() => ({ ...block, target: block.binding || block.measure_id || block.expectation ? target : selectedTarget(block, drawn), domain: selectedDomain(block, drawn) }), [block, drawn, target]);
  const title = block.title ?? 'Reading';
  const hasRange = !chatSnapshot && (!!block.binding || !!block.ranges?.length || !!block.measure_id && (block.kind === 'line' || block.kind === 'bar') || (block.kind === 'line' || block.kind === 'bar') && !block.stacked);
  const indicator = block.kind === 'allocation' || block.kind === 'time-budget';
  // A full chart whose range on screen holds no readings, or only zeros, shows one line, not a flat plot.
  // No readings is missing data; all zeros is a real reading.
  const readings = data.flatMap(datum => Object.entries(datum.values).filter(([key, reading]) => key !== 'target' && reading !== undefined));
  const quiet = !chatSnapshot && (block.kind === 'line' || block.kind === 'bar') && readings.every(([, reading]) => reading === 0) ? readings.length ? '0 in this range' : 'No data yet' : null;

  function preference(patch: Partial<typeof preferences>) {
    setActive(null);
    setPreferences(current => {
      const next = { ...current, ...patch };
      try { sessionStorage.setItem(preferenceKey, JSON.stringify(next)); } catch { /* Storage may be unavailable. */ }
      return next;
    });
  }
  const trackFocus = {
    onFocusCapture: () => { focusInside.current = true; },
    onBlurCapture: (event: React.FocusEvent<HTMLElement>) => {
      if (event.relatedTarget && !root.current?.contains(event.relatedTarget as Node)) focusInside.current = false;
    },
  };
  useLayoutEffect(() => {
    if (foldable && !preferences.expanded && focusInside.current) root.current?.querySelector<HTMLButtonElement>('.support-summary')?.focus();
  }, [foldable, preferences.expanded]);

  const badColor = lineColors[block.below_target_tone ?? 'bad'];
  const latestReading = block.expectation ? undefined : data.at(-1)?.values;
  const datedComparisons = !!block.expectation || !!block.measure_id;
  const actualKey = block.measure_id ? 'actual' : authoredSeries[0] ? seriesKey(authoredSeries[0], 0) : 'actual';
  const categorySeries: LineChartSeries[] = authoredSeries.map((item, index) => ({ key: seriesKey(item, index), label: item.name, color: seriesColor(item, index), area: index === 0 }));
  const series: LineChartSeries[] = [
    ...(block.binding ? categorySeries : [
    { key: actualKey, label: authoredSeries[0]?.name ?? 'Current', color: block.expectation ? lineColors[chartTone(block, summary.value, summary.target, summary.point, summary.categorySummary, summary.coverage_status)] : latestReading?.target === undefined ? C.blue : latestReading[actualKey] === undefined ? badColor : lineColors[chartTone(block, latestReading[actualKey], latestReading.target, undefined, undefined, data.at(-1)?.coverage_status)], area: true,
      datedComparisons, neutralColor: colors.neutral, compareTo: !datedComparisons && data.some(d => d.values.target !== undefined) ? 'target' : undefined, higherIsBetter: block.direction !== 'atmost', goodColor: lineColors.good, badColor },
    ...authoredSeries.slice(1).map((item, index) => ({ key: seriesKey(item, index + 1), label: item.name, area: false, color: chatSnapshot ? comparisonColor(item, index + 1) : seriesColor(item, index + 1) })),
    ]),
    ...(data.some(d => d.values.target !== undefined) ? [{ key: 'target', label: block.expectation ? 'Expected' : block.binding || block.reference?.length || block.aggregate === 'sum' ? 'Target' : `${formatTrimmedReading(block, displayBlock.target!)} ${block.target_label ?? (block.direction === 'atmost' ? 'limit' : 'target')}`, color: C.reference, dashed: true, area: false, curve: block.expectation ? 'linear' as const : undefined }] : []),
  ];
  const counter = (number: number | undefined) => number === undefined ? <span className="missing-value">—</span> : <AnimatedCounter value={number} prefix={block.format?.prefix} suffix={readingSuffix(block)} decimals={block.format?.decimals ?? 0} />;
  const range = <Range value={selectedRange?.id ?? drawn} onChange={range => preference({ range })} id={preferenceKey} block={block} projection={projection} />;
  let chart: React.ReactNode;
  if (block.kind === 'allocation') chart = <AllocationCard block={block} data={data} series={authoredSeries} range={block.binding ? selectedRange : undefined} activeKey={activeKey} />;
  else if (block.kind === 'time-budget') chart = <TimeBudgetCard block={displayBlock} value={value} summary={headline.categorySummary} coverage_status={headline.coverage_status} />;
  else if (block.kind === 'progress') chart = <ProgressCard block={displayBlock} value={value} summary={headline.categorySummary} coverage_status={headline.coverage_status} />;
  else if (block.kind === 'gauge') chart = value === undefined ? <p className="chart-empty-value">{missingReadingText(data, headline.label)}</p> : <Gauge value={value} min={displayBlock.domain?.[0]} max={displayBlock.domain?.[1]} formatValue={v => formatTrimmedReading(block, v)} unit={readingSuffix(block)} label={title}
    target={displayBlock.target === undefined ? undefined : { value: displayBlock.target, label: `${formatTrimmedReading(block, displayBlock.target)} ${block.target_label ?? 'target'}` }}
    thresholds={displayBlock.target === undefined || block.binding && headline.categorySummary?.meets_expectation == null ? undefined : [
      { from: Math.min(0, value), tone: block.direction === 'atmost' ? 'success' : 'danger', label: block.direction === 'atmost' ? 'Within limit' : 'Below target' },
      { from: displayBlock.target! + (block.direction === 'atmost' ? .00001 : 0), tone: block.direction === 'atmost' ? 'danger' : 'success', label: block.direction === 'atmost' ? 'Above limit' : 'On target' },
    ]} />;
  else if (block.kind === 'bar') chart = <Bars showLegend={chatSnapshot} block={displayBlock} data={data} series={authoredSeries} compact={compact} activeKey={activeKey} onActive={setActive} projection={projection} range={drawn} dateAxis={hasDateAxis(block, data, projection, drawn)} />;
  else if (block.kind === 'number') chart = null;
  else chart = <LineChart data={data} series={series} label={title} height={block.plot_height ?? (compact ? PLOT_HEIGHT.compact : wide ? PLOT_HEIGHT.wide : PLOT_HEIGHT.regular)} domain={displayBlock.domain} integerTicks={hasCountAxis(block, projection, drawn)} formatValue={v => foldable ? formatTrimmedReading(block, v) : formatReading(block, v)} formatTick={v => formatAxisTick(block, v)} onActiveChange={(_, datum) => setActive(datum)} emptyLabel="No readings yet" />;
  // The period switch stands where staging put it: at the top right of a full chart, and as
  // one full-width row under the plot of a compact (card) chart.
  const rangeOnTop = !compact;
  const plot = <>{chatSnapshot && block.kind === 'line' && <SeriesLegend series={series} />}{chart}{!rangeOnTop && hasRange && <div className="chart-range-footer">{range}</div>}</>;

  if (block.kind === 'binary') return <article className={`metric-card indicator-card completion-card ${compact ? 'compact ' : ''}${foldable ? 'completion-summary ' : ''}${integrated ? 'integrated-card' : ''}`}>{block.title && <div className="metric-top"><h2>{block.title}</h2></div>}<CompletionReading done={completed} tone={colors[status]} context={completed ? null : status === 'bad' ? 'Overdue' : status === 'attention' ? 'Due today' : null} /></article>;
  if (foldable) {
    const visible = preferences.expanded ? headline : summary;
    const allocation = allocationData(data, authoredSeries, block.binding ? selectedRange : undefined, preferences.expanded ? activeKey : null);
    return <section ref={root} {...trackFocus} className={integrated ? 'integrated-supporting' : undefined}><SupportingMetric title={title} reading={block.kind === 'allocation' && visible.value !== undefined ? formatReading(block, visible.value) : counter(visible.value)}
      status={<>{block.kind === 'allocation' && visible.value !== undefined ? <><span style={{ color: C.blue }}>{allocationSummary(allocation.series, allocation.reading, allocation.summary)}</span></> : <Comparison block={block} data={data} headline={visible} supporting />}</>}
      open={preferences.expanded} onToggle={() => preference({ expanded: !preferences.expanded })}>{plot}</SupportingMetric></section>;
  }
  if (quiet) return <article ref={root} {...trackFocus} className={`metric-card empty-card ${integrated ? 'integrated-card ' : ''}${compact ? 'compact' : ''}`}>
    <div className="metric-top"><h2>{title}</h2>{rangeOnTop && hasRange && range}</div>
    <p className="caption chart-empty-note">{quiet}</p>
    {!rangeOnTop && hasRange && <div className="chart-range-footer">{range}</div>}
  </article>;
  return <article ref={root} {...trackFocus} className={`metric-card ${integrated ? 'integrated-card ' : ''}${compact ? 'compact ' : ''}${block.emphasis === 'hero' ? 'hero-card ' : ''}${block.kind === 'gauge' ? 'gauge-card ' : ''}${indicator || block.kind === 'progress' ? `indicator-card ${block.kind}-card` : ''}`}>
    <div className="metric-top"><h2>{title}</h2>{rangeOnTop && hasRange && range}</div>
    {!chatSnapshot && block.kind !== 'gauge' && !indicator && <div className="headline">
      {block.kind === 'progress' && <div className="caption">Completed</div>}
      <div className={block.kind === 'progress' ? 'meter-value' : 'metric-value'} data-current={value ?? 'missing'}>{counter(value)}{block.kind === 'progress' && displayBlock.target !== undefined && displayBlock.target > 0 && <span className="meter-denominator">of {formatReading(block, displayBlock.target)}</span>}</div>
      {!block.stacked && <Comparison block={block} data={data} headline={headline} />}
    </div>}
    {plot}
    {(indicator || block.kind === 'gauge') && <>{block.binding && <Comparison block={block} data={data} headline={headline} />}</>}
    {block.caption && <div className="caption">{block.caption}</div>}
  </article>;
}
