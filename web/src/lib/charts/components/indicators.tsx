/** Adapted from the approved sheet's indicator components (ProgressCard, TimeBudgetCard, AllocationCard).
 * Example menus and sample state are replaced by the canonical chart contract.
 */
import React, { useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import type { ChartBlock, ChartSeries, CategoryChartRange, CategoryChartSummary, MeasureValue } from '../../pageKit/contracts';
import type { LineChartDatum } from './line-chart-integrated';
import { AnimatedCounter } from './animated-counter';
import { motionTokens } from '../lib/motion-tokens';
import { readingSuffix, formatReading, allocationData, seriesKey } from '../presentation';
import { colourStep, GREY_COLOUR, numberedColour, type ColourStep } from '../../stage/seams';

export const LINE_PALETTE = ['blue', 'orange', 'teal', 'plum', 'ochre', 'violet', 'green', 'red', 'sky', 'magenta'] as const;
/** A chart split by project paints each part in its project's colour (DESIGN.md, "Colour steps"): every bar
 *  at its lit step; while you point at a bar, that bar at its fill step and the others at their
 *  deep step. Lines and keys take the lit step. */
export const PROJECT_BAR_STEP = { bar: 'lit', pointed: 'fill', others: 'deep' } as const satisfies Record<string, ColourStep>;
/** The colour of a part of a chart split by project: its project's, or grey for a part whose code
 *  names no project. */
export const chartProjectColour = (project_colour: number | null) => project_colour === null ? GREY_COLOUR : numberedColour(project_colour);
export const seriesColor = (series: ChartSeries, index: number, _palette = 'allocation', _active = false) => {
  // A part of a chart split by project is its project's own colour, the one every screen paints.
  if (series.project_colour !== undefined) return colourStep(chartProjectColour(series.project_colour), PROJECT_BAR_STEP.bar);
  const name = series.color === 'blue-muted' ? 'orange' : series.color === 'blue-dark' ? 'teal' : series.color ?? LINE_PALETTE[index % LINE_PALETTE.length];
  return `var(--chart-series-${name})`;
};
export const lineColor = seriesColor;

function useTransition() {
  return useReducedMotion() ? { duration: 0 } : motionTokens.spring.smooth;
}

export function ProgressCard({ block, value, summary }: { block: ChartBlock; value: number | undefined; summary?: CategoryChartSummary; coverage_status?: MeasureValue['coverage_status'] }) {
  const target = block.target, transition = useTransition();
  const validTarget = target !== undefined && Number.isFinite(target) && target > 0;
  const good = block.binding ? summary?.meets_expectation === true : value !== undefined && validTarget && value >= target;
  const unavailableComparison = block.binding && summary?.meets_expectation == null;
  const tone = unavailableComparison ? 'var(--chart-muted)' : good ? 'var(--chart-good)' : 'var(--chart-primary)';
  return <div className="meter-plot">
    <div className="meter-track" role="progressbar" aria-label={block.title ?? 'Progress'}
      aria-valuemin={0} aria-valuemax={validTarget ? target : undefined} aria-valuenow={value === undefined || !validTarget ? undefined : Math.max(0, Math.min(value, target))}
      aria-valuetext={value === undefined ? 'No reading' : !validTarget ? `${formatReading(block, value)}. Target reading unavailable.` : `${formatReading(block, value)} of ${formatReading(block, target)}`}>
      <motion.div className="meter-fill" initial={false} animate={{ width: `${value === undefined || !validTarget ? 0 : Math.max(0, Math.min(value / target, 1)) * 100}%`, backgroundColor: tone }} transition={transition} />
    </div>
    <div className="meter-scale"><span>0</span><span>{block.scale_label ?? (validTarget ? formatReading(block, target) : '—')}</span></div>
  </div>;
}

export function TimeBudgetCard({ block, value, summary }: { block: ChartBlock; value: number | undefined; summary?: CategoryChartSummary; coverage_status?: MeasureValue['coverage_status'] }) {
  // A segment tap persists. A legend tap follows focus and clears on blur.
  const [inspection, setInspection] = useState<{ source: 'mouse' | 'keyboard' | 'touch-legend' | 'touch-segment'; key: number } | null>(null);
  const pointerOrigin = useRef<{ type: string; target: EventTarget } | null>(null);
  const active = inspection?.key ?? null;
  const inspectMouse = (key: number) => setInspection(current => current?.source === 'mouse' && current.key === key ? current : { source: 'mouse', key });
  const budget = block.target;
  const validBudget = budget !== undefined && Number.isFinite(budget) && budget > 0;
  const remaining = block.binding ? summary?.difference == null ? undefined : -summary.difference : value === undefined || !validBudget ? undefined : budget - value;
  const over = block.binding ? summary?.meets_expectation === false : remaining !== undefined && remaining < 0;
  const unavailableComparison = block.binding && summary?.meets_expectation == null;
  const tone = unavailableComparison ? 'var(--chart-muted)' : over ? 'var(--chart-bad)' : 'var(--chart-primary)';
  const transition = useTransition(), circumference = 2 * Math.PI * 80;
  const values = value === undefined || value < 0 || !validBudget || remaining === undefined ? [] : [Math.min(value, budget), Math.max(0, remaining)];
  const names = ['Spent', remaining !== undefined && remaining < 0 ? 'Over budget' : 'Remaining'];
  let offset = 0;
  const display = active === 1 ? (remaining === undefined ? undefined : Math.abs(remaining)) : value;
  return <div className="ring-layout allocation-layout">
    <div className="ring-chart" role="img" aria-label={value === undefined ? 'No reading' : !validBudget || remaining === undefined ? `${formatReading(block, value)} spent. Planned reading unavailable.` : `${formatReading(block, value)} spent of ${formatReading(block, budget)} planned. ${formatReading(block, Math.abs(remaining))} ${names[1].toLowerCase()}.`}>
      <svg viewBox="0 0 200 200" aria-hidden="true" onPointerLeave={event => { if (event.pointerType === 'mouse') setInspection(current => current?.source === 'mouse' ? null : current); }}>
        {values.map((amount, i) => {
          const start = offset; offset += amount / budget!;
          return <g key={i}>
            <motion.circle cx="100" cy="100" r="80" fill="none" transform="rotate(-90 100 100)" initial={false}
              animate={{ strokeDasharray: `${Math.max(0, amount / budget! * circumference)} ${circumference}`, strokeDashoffset: -start * circumference, stroke: i === 0 ? tone : 'var(--chart-budget-track)', strokeWidth: active === i ? 16 : 12, opacity: active === null || active === i ? 1 : .5 }}
              transition={transition} style={{ pointerEvents: 'none' }} />
            {amount > 0 && <circle data-segment={i} cx="100" cy="100" r="80" fill="none" stroke="transparent" strokeWidth="28" transform="rotate(-90 100 100)"
              strokeDasharray={`${amount / budget! * circumference} ${circumference}`} strokeDashoffset={-start * circumference} style={{ pointerEvents: 'stroke' }} onPointerEnter={event => { if (event.pointerType === 'mouse') inspectMouse(i); else setInspection({ source: 'touch-segment', key: i }); }}
              onPointerMove={event => { if (event.pointerType === 'mouse') inspectMouse(i); }}
              onPointerDown={event => { pointerOrigin.current = { type: event.pointerType, target: event.currentTarget }; }} onClick={event => { const origin = pointerOrigin.current; pointerOrigin.current = null; if (origin?.target === event.currentTarget && origin.type !== 'mouse') setInspection({ source: 'touch-segment', key: i }); }} />}
          </g>;
        })}
      </svg>
      <div className="ring-center">{display === undefined ? <span className="missing-value">—</span> : <AnimatedCounter value={display} prefix={block.format?.prefix} suffix={readingSuffix(block)} decimals={block.format?.decimals ?? 0} />}<span>{active === 1 ? names[1] : 'Spent'}</span></div>
    </div>
    <div className="allocation-legend" data-active={active ?? undefined}>{names.map((name, i) => {
      const amount = i === 0 ? value : remaining === undefined ? undefined : Math.abs(remaining);
      return <motion.button key={i} type="button" data-selected={active === i}
        onPointerEnter={event => { if (event.pointerType === 'mouse') inspectMouse(i); }}
        onPointerMove={event => { if (event.pointerType === 'mouse') inspectMouse(i); }}
        onPointerDown={event => { pointerOrigin.current = { type: event.pointerType, target: event.currentTarget }; }}
        onPointerLeave={event => { if (event.pointerType === 'mouse') setInspection(current => current?.source === 'mouse' ? null : current); }}
        onFocus={event => { const origin = pointerOrigin.current?.target === event.currentTarget ? pointerOrigin.current.type : null; if (origin !== 'mouse' && (origin !== null || event.currentTarget.matches(':focus-visible'))) setInspection({ source: origin === null ? 'keyboard' : 'touch-legend', key: i }); }}
        onBlur={event => { if (pointerOrigin.current?.target === event.currentTarget) pointerOrigin.current = null; setInspection(current => current?.source === 'keyboard' || current?.source === 'touch-legend' ? null : current); }}
        onKeyDown={event => { pointerOrigin.current = null; if (event.key === 'Escape') setInspection(null); }}
        onClick={event => { const origin = pointerOrigin.current; pointerOrigin.current = null; if (origin?.target === event.currentTarget && origin.type !== 'mouse') setInspection({ source: 'touch-legend', key: i }); }}
        animate={{ opacity: active === null || active === i ? 1 : .5 }} transition={transition}
        aria-label={`${name}, ${amount === undefined ? 'No reading' : formatReading(block, amount)}`}>
        <i style={{ background: i === 0 ? tone : unavailableComparison ? 'var(--chart-muted)' : over ? 'var(--chart-bad)' : 'var(--chart-budget-remaining)' }} /><span>{name}</span><strong>{amount === undefined ? '—' : formatReading(block, amount)}</strong>
      </motion.button>;
    })}</div>
  </div>;
}

export function AllocationCard({ block, data, series, range, activeKey = null }: { block: ChartBlock; data: LineChartDatum[]; series: ChartSeries[]; range?: CategoryChartRange; activeKey?: string | null }) {
  const [inspection, setInspection] = useState<{ source: 'mouse' | 'keyboard' | 'touch-legend' | 'touch-segment'; key: string } | null>(null);
  const pointerOrigin = useRef<{ type: string; target: EventTarget } | null>(null);
  const active = inspection?.key ?? null, transition = useTransition();
  const inspectMouse = (key: string) => setInspection(current => current?.source === 'mouse' && current.key === key ? current : { source: 'mouse', key });
  const geometry = allocationData(data, series, range, activeKey);
  const { reading, total } = geometry;
  const percentage = block.allocation_mode === 'percentage';
  const entries = geometry.series.map((item, index) => ({ item, key: seriesKey(item, index), color: seriesColor(item, index) }));
  if (active !== null && !entries.some(entry => entry.key === active)) setInspection(null);
  const activeEntry = entries.find(entry => entry.key === active);
  const displayValue = (value: number | undefined) => value === undefined || (percentage && !total) ? undefined : percentage ? value / total! * 100 : value;
  const format = (value: number | undefined) => {
    const display = displayValue(value);
    return display === undefined ? 'No reading' : percentage ? `${display.toLocaleString('en-US', { maximumFractionDigits: 1 })}%` : formatReading(block, display);
  };
  const activeValue = activeEntry ? displayValue(reading?.values[activeEntry.key]) : percentage ? (total ? 100 : undefined) : total;
  const circumference = 2 * Math.PI * 80;
  let offset = 0;
  return <div className="ring-layout allocation-layout">
    <div className="ring-chart" role="img" aria-label={entries.map(({ item, key }) => `${item.name}: ${format(reading?.values[key])}`).join(', ')}>
      <svg viewBox="0 0 200 200" aria-hidden="true" onPointerLeave={event => { if (event.pointerType === 'mouse') setInspection(current => current?.source === 'mouse' ? null : current); }}>{entries.map(({ item, key, color }, index) => {
        const amount = reading?.values[key], fraction = total && amount !== undefined ? amount / total : 0;
        const start = offset; offset += fraction;
        return <g key={key}>
          <motion.circle cx="100" cy="100" r="80" fill="none" transform="rotate(-90 100 100)" initial={false}
            animate={{ strokeDasharray: `${Math.max(0, fraction * circumference)} ${circumference}`, strokeDashoffset: -start * circumference, strokeWidth: active === key ? 16 : 12, stroke: active === key ? seriesColor(item, index, 'allocation', true) : color, opacity: active === null || active === key ? 1 : .5 }} transition={transition} style={{ pointerEvents: 'none' }} />
          {fraction > 0 && <circle data-segment={key} cx="100" cy="100" r="80" fill="none" stroke="transparent" strokeWidth="28" transform="rotate(-90 100 100)"
            strokeDasharray={`${fraction * circumference} ${circumference}`} strokeDashoffset={-start * circumference} style={{ pointerEvents: 'stroke' }} onPointerEnter={event => { if (event.pointerType === 'mouse') inspectMouse(key); else setInspection({ source: 'touch-segment', key }); }}
              onPointerMove={event => { if (event.pointerType === 'mouse') inspectMouse(key); }}
              onPointerDown={event => { pointerOrigin.current = { type: event.pointerType, target: event.currentTarget }; }} onClick={() => { if (pointerOrigin.current !== null && pointerOrigin.current.type !== 'mouse') setInspection({ source: 'touch-segment', key }); }} />}
        </g>;
      })}</svg>
      <div className="ring-center">{activeValue === undefined ? <span className="missing-value">—</span> : <AnimatedCounter value={activeValue} prefix={percentage ? undefined : block.format?.prefix} suffix={percentage ? '%' : readingSuffix(block)} decimals={percentage ? (activeEntry ? 1 : 0) : block.format?.decimals ?? 0} />}<span>{activeEntry?.item.name ?? (percentage ? 'Total' : block.total_label ?? 'Total')}</span></div>
    </div>
    <div className="allocation-legend" data-active={active ?? undefined}>{entries.map(({ item, key, color }) => <motion.button key={key} type="button" data-selected={active === key}
      onPointerEnter={event => { if (event.pointerType === 'mouse') inspectMouse(key); }}
        onPointerMove={event => { if (event.pointerType === 'mouse') inspectMouse(key); }}
      onPointerDown={event => { pointerOrigin.current = { type: event.pointerType, target: event.currentTarget }; }}
      onPointerLeave={event => { if (event.pointerType === 'mouse') setInspection(current => current?.source === 'mouse' ? null : current); }}
      onFocus={event => { const origin = pointerOrigin.current?.target === event.currentTarget ? pointerOrigin.current.type : null; if (origin !== 'mouse' && (origin !== null || event.currentTarget.matches(':focus-visible'))) setInspection({ source: origin === null ? 'keyboard' : 'touch-legend', key }); }}
      onBlur={event => { if (pointerOrigin.current?.target === event.currentTarget) pointerOrigin.current = null; setInspection(current => current?.source === 'keyboard' || current?.source === 'touch-legend' ? null : current); }}
      onKeyDown={event => {
        pointerOrigin.current = null;
        if (event.key === 'Escape') setInspection(null);
        else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setInspection(current => current?.key === key ? null : { source: 'keyboard', key }); }
      }}
      onClick={event => {
        const origin = pointerOrigin.current; pointerOrigin.current = null;
        if (origin?.target === event.currentTarget && origin.type !== 'mouse') setInspection(current => current?.key === key ? null : { source: 'touch-legend', key });
      }}
      animate={{ opacity: active === null || active === key ? 1 : .5 }} transition={transition}
      aria-label={`${item.name}, ${format(reading?.values[key])}${!percentage && total && reading?.values[key] !== undefined ? `, ${Math.round(reading.values[key]! / total * 100)} percent` : ''}`}>
      <i style={{ background: color }} /><span>{item.name}</span><strong>{format(reading?.values[key])}</strong>
    </motion.button>)}</div>
  </div>;
}
