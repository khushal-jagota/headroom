/** Production adapter of the approved app.tsx BarCard (period and composition). */
import React, { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'motion/react';
import { Chart, registerables, type ChartDataset } from 'chart.js';
import type { CategoryChartRange, ChartBlock, ChartSeries, ChartProjection } from '../../pageKit/contracts';
import type { LineChartDatum } from './line-chart-integrated';
import { chartHeadline, chartTone, formatReading, formatAxisTick, hasWholeAxis, chartReadings, categoryRange, seriesKey } from '../presentation';
import { motionTokens } from '../lib/chart-motion';
import { SeriesLegend } from './series-legend';
import { ChartInspectionContent } from './chart-inspection-content';
import { chartProjectColour, PROJECT_BAR_STEP, seriesColor } from './indicators';
import { colourStep } from '../../stage/seams';

export const comparisonColor = seriesColor;

/** Grouped bars split by project: each bar is one project, by point key, and the value is its
 *  project's colour (chartProjectColour), whose steps the bar takes. */
export function projectBarColours(range: CategoryChartRange | undefined): Map<string, string> {
  return new Map(range?.series.flatMap(item => item.points.flatMap(point => point.project_colour !== undefined ? [[point.key, chartProjectColour(point.project_colour)] as const] : [])));
}

/** A canvas cannot read CSS variables, so each `var(--token)` becomes the token's value. Token
 *  names can hold digits, as the project colours do (`--colour-12-lit`). */
export function resolveTokens(css: string, value: (token: string) => string): string {
  return css.replace(/var\((--[a-z0-9-]+)\)/g, (_, name: string) => value(name));
}

Chart.register(...registerables);
// Clip each stack as a whole, so a stacked column reads as one bar: one outer shape, the corners
// round only at its top, and its segments meet edge to edge.
Chart.register({
  id: 'columnCaps',
  beforeDatasetDraw(chart, args) {
    if (!(chart.options.scales?.x && 'stacked' in chart.options.scales.x && chart.options.scales.x.stacked) || args.meta.type !== 'bar') return;
    const columns = new Map<number, { x: number; width: number; zero: number; top: number; bottom: number }>();
    chart.data.datasets.forEach((_, datasetIndex) => {
      const meta = chart.getDatasetMeta(datasetIndex);
      if (meta.type !== 'bar' || !chart.isDatasetVisible(datasetIndex)) return;
      meta.data.forEach((element, index) => {
        const p = element.getProps(['x', 'y', 'base', 'width'] as never) as unknown as { x: number; y: number; base: number; width: number };
        if (!Number.isFinite(p.y) || !Number.isFinite(p.base)) return;
        const zero = chart.scales.y.getPixelForValue(0);
        const column = columns.get(index) ?? { x: p.x - p.width / 2, width: p.width, zero, top: zero, bottom: zero };
        column.top = Math.min(column.top, p.y, p.base);
        column.bottom = Math.max(column.bottom, p.y, p.base);
        columns.set(index, column);
      });
    });
    const ctx = chart.ctx;
    const radius = Number.parseFloat(getComputedStyle(chart.canvas).getPropertyValue('--chart-mark-radius'));
    ctx.save(); ctx.beginPath();
    columns.forEach(c => {
      const up = c.zero - c.top, down = c.bottom - c.zero;
      // One shape per column: the radius stays small beside the bar's width, so a narrow column
      // never wears a round cap on a square pile.
      if (up > 0) { const r = Math.min(radius, c.width / 4, up); ctx.roundRect(c.x, c.top, c.width, up, [r, r, 0, 0]); }
      if (down > 0) { const r = Math.min(radius, c.width / 4, down); ctx.roundRect(c.x, c.zero, c.width, down, [0, 0, r, r]); }
    });
    ctx.clip();
  },
  afterDatasetDraw(chart, args) { if (chart.options.scales?.x && 'stacked' in chart.options.scales.x && chart.options.scales.x.stacked && args.meta.type === 'bar') chart.ctx.restore(); },
});

export function Bars({ block, data, series, compact, activeKey, onActive, projection, range = 'all', dateAxis, showLegend = false, loading = false }: {
  showLegend?: boolean; loading?: boolean; block: ChartBlock; data: LineChartDatum[]; series: ChartSeries[]; compact: boolean; dateAxis: boolean; activeKey: string | null; onActive: (d: LineChartDatum | null) => void; projection?: ChartProjection; range?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null), chart = useRef<Chart<'bar' | 'line'> | null>(null);
  const callback = useRef(onActive); callback.current = onActive;
  // Touch can synthesize mouse events without a mouse pointer transition.
  const pointerOrigin = useRef<string | null>(null);
  const inspectionSource = useRef<'mouse' | 'keyboard' | 'touch' | null>(null);
  const found = data.findIndex(datum => datum.key === activeKey);
  const index = found < 0 ? null : found;
  // Inspection repaints colours only. `shown` is the bar they were last resolved for. A repaint
  // waits while the bars move, so a bar that is still growing keeps its own motion.
  const shown = useRef<number | null>(null), wanted = useRef(index), moving = useRef(false), drawnKeys = useRef('');
  wanted.current = index;
  function repaint() {
    const c = chart.current;
    if (!c || moving.current || shown.current === wanted.current) return;
    shown.current = wanted.current;
    c.update('none');
  }
  const reduce = useReducedMotion();
  // A plot with no readings keeps its frame: its gridlines stay, its numbers go.
  const readingless = loading || chartReadings(data).length === 0;
  const plotted = series.length ? series : [{ name: block.title ?? 'Current', points: [] }];
  const latest = data.at(-1)?.values;
  const selectedRange = categoryRange(projection, range);
  const summaries = new Map(selectedRange?.point_summaries.map(item => [item.key, item.summary]));
  const projectBars = projectBarColours(selectedRange);
  const currentTone = chartTone(block, latest?.actual, latest?.target, undefined, summaries.get(data.at(-1)?.key ?? ''), data.at(-1)?.coverage_status);
  const latestSummary = summaries.get(data.at(-1)?.key ?? '');
  const unknownVerdict = (summary: typeof latestSummary) => !!block.binding && !!summary && summary.comparison !== null && summary.meets_expectation === null;
  const currentColor = latest?.actual === undefined ? 'var(--chart-muted)' : unknownVerdict(latestSummary) ? 'var(--chart-muted)' : latest.target === undefined ? 'var(--chart-primary)'
    : { good: 'var(--chart-good)', bad: 'var(--chart-bad)', attention: 'var(--chart-attention)', neutral: 'var(--chart-muted)' }[currentTone];
  const entries = plotted.map((item, i) => ({ key: block.measure_id && i === 0 ? 'actual' : seriesKey(item, i), label: item.name, color: block.stacked ? seriesColor(item, i, 'composition') : i === 0 && plotted.length === 1 && !showLegend ? currentColor : seriesColor(item, i), project: item.project_colour !== undefined ? chartProjectColour(item.project_colour) : null }));
  if (data.some(d => d.values.target !== undefined)) entries.push({ key: 'target', label: block.target_label ?? 'Target', color: 'var(--chart-reference)', project: null });

  const [legendInset, setLegendInset] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const tokens = getComputedStyle(ref.current), color = (token: string) => tokens.getPropertyValue(token).trim();
    const resolve = (css: string) => resolveTokens(css, color);
    // A chat snapshot (the one bar chart with its own key) reads its axes a step larger and
    // brighter: it stands alone in a conversation, with no page around it to carry the scale.
    const axis = { color: (showLegend && color('--chart-axis')) || color('--chart-muted'), font: showLegend ? { size: 13, lineHeight: 16 / 13 } : { size: 11 } }; // v10 (9): a chat snapshot's axis labels 13/16
    const datasets: ChartDataset<'bar' | 'line', (number | null)[]>[] = entries.map(entry => entry.key === 'target' ? {
      type: 'line', label: entry.label, data: data.map(d => d.values.target ?? null),
      borderColor: color('--chart-reference'), borderDash: [4, 5], borderWidth: 1.5, pointRadius: 0,
    } : {
      type: 'bar', label: entry.label, data: data.map(d => d.values[entry.key] ?? null),
      backgroundColor: block.stacked || plotted.length > 1 || entry.key !== 'actual' ? resolve(entry.color) : data.map(d => {
        if (projectBars.has(d.key)) return resolve(colourStep(projectBars.get(d.key)!, PROJECT_BAR_STEP.bar));
        if (unknownVerdict(summaries.get(d.key))) return color('--chart-muted');
        if (d.values.target === undefined) return color('--chart-primary');
        const point = projection?.kind === 'scalar' ? projection.points.find(item => item.date === d.key) : undefined;
        const tone = chartTone(block, d.values.actual, d.values.target, point, summaries.get(d.key), d.coverage_status);
        return color(tone === 'good' ? '--chart-good' : tone === 'neutral' ? '--chart-muted' : tone === 'attention' ? '--chart-attention' : '--chart-bad');
      }),
      borderRadius: block.stacked ? 0 : Number.parseFloat(color('--chart-mark-radius')),
      borderSkipped: 'start',
      maxBarThickness: 40, ...(block.stacked ? { stack: 'composition' } : {}),
    });
    // While a column is inspected the others step back: a project's bars to their deep step and
    // the inspected one to its fill step (PROJECT_BAR_STEP); any other bar fades to 45%.
    const grouped = (key: string) => !(block.stacked || plotted.length > 1 || key !== 'actual');
    datasets.forEach((dataset, datasetIndex) => {
      if (dataset.type !== 'bar') return;
      const entry = entries[datasetIndex];
      const solid = dataset.backgroundColor;
      const at = (i: number) => (Array.isArray(solid) ? solid[i] : solid) as string;
      const project = (i: number) => entry.project ?? (grouped(entry.key) ? projectBars.get(data[i]?.key ?? '') ?? null : null);
      const pointed = (i: number) => { const colour = project(i); return colour ? resolve(colourStep(colour, PROJECT_BAR_STEP.pointed)) : at(i); };
      dataset.backgroundColor = context => {
        const i = context.dataIndex, colour = project(i);
        if (shown.current === null) return at(i);
        if (shown.current === i) return pointed(i);
        return colour ? resolve(colourStep(colour, PROJECT_BAR_STEP.others)) : `${at(i)}73`;
      };
      dataset.hoverBackgroundColor = context => pointed(context.dataIndex);
    });
    const configuration = {
      type: 'bar', data: { labels: data.map(d => d.axisLabel), datasets },
      options: {
        responsive: true, maintainAspectRatio: false,
        events: ['mousemove', 'mouseout', 'touchstart', 'touchmove'],
        animation: reduce ? false : { duration: motionTokens.duration.bar * 1000, easing: 'easeInOutCubic', onComplete: () => { moving.current = false; repaint(); } },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          // The inspected column's popup is HTML (below), in the line chart's popup style.
          tooltip: { enabled: false },
        },
        scales: {
          x: { stacked: block.stacked, border: { display: false }, grid: { display: false }, ticks: { ...axis, maxRotation: 0, maxTicksLimit: dateAxis ? 4 : undefined } },
          y: { stacked: block.stacked, position: showLegend ? 'left' : 'right', beginAtZero: true, min: block.domain?.[0], max: block.domain?.[1], border: { display: false }, grid: { color: color('--chart-grid') }, ticks: { ...axis, display: !readingless, maxTicksLimit: 5, precision: hasWholeAxis(block, data, projection, range) ? 0 : undefined, callback: v => formatAxisTick(block, Number(v)) } },
        },
        onHover: (event, elements) => {
          const i = elements[0]?.index ?? null;
          inspectionSource.current = i === null ? null : event.native?.type.startsWith('touch') ? 'touch' : 'mouse';
          callback.current(i === null ? null : data[i]);
        },
      },
    } satisfies import('chart.js').ChartConfiguration<'bar' | 'line'>;
    shown.current = index;
    moving.current = !reduce;
    const current = chart.current;
    // The same days with new readings keep their bars. Other days, such as another range, grow afresh.
    const keys = data.map(d => d.key).join('\u0000'), sameDays = keys === drawnKeys.current;
    drawnKeys.current = keys;
    if (current) {
      // Chart.js keeps a dataset's bars only while the dataset object is the same one. A new
      // object draws new bars from zero, so each kept dataset takes its new settings in place
      // and its bars move to their new readings.
      current.data.labels = configuration.data.labels;
      current.data.datasets = !sameDays ? datasets : datasets.map((next, i) => {
        const kept = current.data.datasets[i] as unknown as Record<string, unknown> | undefined;
        if (!kept || kept.type !== next.type) return next;
        for (const key of Object.keys(kept)) if (!(key in next)) delete kept[key];
        return Object.assign(kept, next) as unknown as typeof next;
      });
      current.options = configuration.options;
      current.update();
    } else {
      // A Display P3 canvas, so a project's colour keeps on the chart the depth Apple screens show
      // everywhere else (DESIGN.md, "Colour steps"). Chart.js then takes this same context.
      ref.current.getContext('2d', { colorSpace: 'display-p3' });
      chart.current = new Chart<'bar' | 'line'>(ref.current, configuration);
    }
    // v5.2: a chat snapshot's key starts on the plot area's left edge (past the y-axis numbers).
    if (showLegend) setLegendInset(Math.max(0, Math.round(chart.current?.chartArea?.left ?? 0)));
  }, [data, block, series, reduce, projection, range, dateAxis, showLegend, readingless]);

  useEffect(repaint, [index]);

  useEffect(() => () => { chart.current?.destroy(); chart.current = null; }, []);

  function inspect(i: number | null, source: 'keyboard' | null = null) {
    inspectionSource.current = i === null ? null : source;
    callback.current(i === null ? null : data[i]);
    const c = chart.current;
    if (!c) return;
    const elements = i === null ? [] : c.data.datasets.map((_, datasetIndex) => ({ datasetIndex, index: i }))
      .filter(e => c.isDatasetVisible(e.datasetIndex) && c.data.datasets[e.datasetIndex].data[e.index] !== null);
    c.setActiveElements(elements);
    c.update('none');
  }
  const selected = index === null ? undefined : data[index];
  const reading = chartHeadline(block, data, selected?.key ?? null, projection, range).value;
  const readingLabel = selected?.label ?? (block.binding ? categoryRange(projection, range)?.label : data.at(-1)?.label) ?? 'No readings';
  // The key stands above the plot, under the title, so it is read before the bars and is
  // never the part a scrolled card leaves below the fold.
  return <>
    {/* A stacked chart names its parts, unless they are projects: their colours name them. */}
    {(showLegend || (block.stacked && !(projection?.kind === 'category' && projection.split_by_project))) && <SeriesLegend series={entries} inset={legendInset} />}
    {/* A chat snapshot is a figure in a sentence, not a dashboard: a shorter plot, so the
        whole of it, axis labels included, reads in one glance with the words around it. */}
    {/* A page chart's bars stand as tall as a line chart's plot and date axis together
        (120 + 26 compact, 216 + 26 full), so line and bar cards in one row line up. */}
    <div className="bar-plot" style={{ height: block.plot_height ?? (showLegend ? 156 : compact ? 146 : 242) }}>
      <canvas ref={ref} role="slider" tabIndex={data.length ? 0 : -1} aria-label={`${block.title ?? 'Chart'}, explore observations`}
        aria-valuemin={1} aria-valuemax={Math.max(1, data.length)} aria-valuenow={Math.max(1, (index ?? data.length - 1) + 1)}
        aria-valuetext={`${readingLabel}: ${reading === undefined ? 'No reading' : formatReading(block, reading)}`}
        onPointerEnter={event => { pointerOrigin.current = event.pointerType; }}
        onPointerMove={event => { pointerOrigin.current = event.pointerType; }}
        onPointerDown={event => { pointerOrigin.current = event.pointerType; }}
        onMouseMoveCapture={event => { if (pointerOrigin.current !== null && pointerOrigin.current !== 'mouse') event.stopPropagation(); }}
        onMouseOutCapture={event => { if (pointerOrigin.current !== null && pointerOrigin.current !== 'mouse') event.stopPropagation(); }}
        onPointerLeave={event => { if (event.pointerType === 'mouse' && inspectionSource.current === 'mouse') inspect(null); }}
        onBlur={() => { if (inspectionSource.current !== 'mouse') inspect(null); }} onKeyDown={event => {
          if (!data.length || !['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === 'Escape' ? null : event.key === 'Home' ? 0 : event.key === 'End' ? data.length - 1 : Math.max(0, Math.min(data.length - 1, (index ?? data.length - 1) + (event.key === 'ArrowLeft' ? -1 : 1)));
          inspect(next, 'keyboard');
        }} />
      {readingless && !loading && <p className="chart-plot-message">No data yet</p>}
      {selected && index !== null && <BarInspection label={selected.label} share={(index + 0.5) / data.length} area={chart.current?.chartArea}
        rows={entries.filter(entry => (selected.values[entry.key] ?? 0) !== 0).map(entry => ({ key: entry.key, label: entry.label, color: entry.key === 'actual' ? projectBars.get(selected.key) ?? entry.color : entry.color,
          value: formatReading(block, selected.values[entry.key]!), dashed: entry.key === 'target', square: entry.key !== 'target' }))} />}
    </div>
  </>;
}

/** The inspected column's popup: as wide as what it holds, listing only parts with a reading
 * other than 0. It stands over the column, and its own share of its width shifts with the
 * column's share of the plot, so it never leaves the plot. */
function BarInspection({ label, share, area, rows }: {
  label: string; share: number; area?: { left: number; right: number; top: number };
  rows: Array<{ key: string; label: string; value: string; color: string; dashed?: boolean; square?: boolean }>;
}) {
  if (!area) return null;
  return <div className="bar-tip" data-chart-tooltip aria-hidden="true"
    style={{ left: area.left + share * (area.right - area.left), top: area.top + 4, transform: `translateX(${-share * 100}%)` }}>
    <ChartInspectionContent label={label} rows={rows} empty="None" />
  </div>;
}
