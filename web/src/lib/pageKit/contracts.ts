// Maintained by hand. The server reads these wire types for Manager and Chief pages.

export type FormulaExpression = ConstantExpression | ReferenceExpression | BinaryExpression | SumDailyExpression | ElapsedDaysExpression | ReferenceAtExpression | IfBeforeExpression;

export interface ConstantExpression {
  op: "constant";
  value: number;
}

export interface ReferenceExpression {
  op: "reference";
  measure_id: string;
  day_offset: number;
}

export interface BinaryExpression {
  op: "add" | "subtract" | "multiply" | "divide" | "power" | "min" | "max";
  left: FormulaExpression;
  right: FormulaExpression;
}

export interface SumDailyExpression {
  op: "sum_daily";
  measure_id: string;
  period: "day" | "week" | "month";
}

export interface ElapsedDaysExpression {
  op: "elapsed_days";
  start: string;
}

export interface ReferenceAtExpression {
  op: "reference_at";
  measure_id: string;
  date: string;
}

export interface IfBeforeExpression {
  op: "if_before";
  date: string;
  before: FormulaExpression;
  otherwise: FormulaExpression;
}

export interface ChartPoint {
  label: string;
  value: number | null;
  axis?: string;
}

/** The line palette's named hues, in order (assets/tokens.css, --chart-series-*). */
export type LinePaletteColor = "blue" | "orange" | "sky" | "red" | "teal" | "plum" | "green" | "violet" | "ochre" | "magenta";

export interface ChartSeries {
  key?: string;
  color?: "blue-muted" | "blue-dark" | LinePaletteColor;
  /** Draws the line dashed, so one hue can carry several related lines. */
  dashed?: boolean;
  name: string;
  points: Array<ChartPoint>;
  /** Read from a chart split by project (CategoryChartSeries.project_colour), never authored. */
  project_colour?: number | null;
}

export interface ChartRange {
  target?: number;
  domain?: [number, number];
  id: string;
  label: string;
  series: Array<ChartSeries>;
  caption?: string;
  period?: string;
}

export interface ChartReference {
  date: string;
  value: number;
}

export interface ChartFormat {
  prefix?: string;
  suffix?: string;
  decimals?: number;
}

export interface ManualChartControls {
  model: "daily_quota" | "cumulative_target" | "individual_readings";
  increments?: Array<number>;
}

export interface DatasetFilter {
  dimension: string;
  codes: Array<string>;
}

export interface DatasetFieldMetric {
  field: string;
}

export interface DatasetRatioMetric {
  numerator: string;
  denominator: string;
  scale?: number;
}

export interface DatasetChartBinding {
  kind: "dataset";
  dataset_id: string;
  group_by: string;
  filters: Array<DatasetFilter>;
  aggregation: "sum" | "latest";
  metric: DatasetFieldMetric | DatasetRatioMetric;
}

export interface ScalarChartInput {
  key: string;
  label: string;
  measure_id: string;
  role?: "spent" | "planned";
}

export interface ScalarInputsChartBinding {
  kind: "scalar_inputs";
  inputs: Array<ScalarChartInput>;
  aggregation: "sum" | "latest";
}

export type ChartBinding = DatasetChartBinding | ScalarInputsChartBinding;

export interface ChartBlock {
  type: "chart";
  id: string;
  kind: "line" | "bar" | "gauge" | "number" | "binary" | "progress" | "time-budget" | "allocation";
  placement: "primary" | "supporting";
  title?: string;
  caption?: string;
  period?: string;
  unit?: string;
  measure_id?: string;
  binding?: ChartBinding;
  headline?: "total" | "average" | "most_recent";
  target?: number;
  domain?: [number, number];
  direction?: "atleast" | "atmost";
  reference?: Array<ChartReference>;
  expectation?: FormulaExpression;
  format?: ChartFormat;
  series?: Array<ChartSeries>;
  ranges?: Array<ChartRange>;
  stacked?: boolean;
  /** A line chart only: each line takes its own palette hue, and a legend under the plot
   *  turns single lines on and off. */
  legend?: boolean;
  aggregate?: "sum";
  below_target_tone?: "attention" | "bad";
  target_label?: "target" | "floor" | "limit";
  difference_unit?: "pp";
  allocation_mode?: "value" | "percentage";
  total_label?: string;
  plot_height?: number;
  scale_label?: string;
  shortfall_label?: "below target" | "to target";
  comparison_decimals?: number;
  within_limit_label?: "under limit" | "remaining";
  emphasis?: "hero";
  manual?: ManualChartControls;
}

export interface ChecklistItem {
  id: string;
  label: string;
  state: "done" | "open" | "blocked";
  detail?: string;
  action?: string;
  deadline?: string | null;
}

export interface TextBlock {
  type: "text";
  id: string;
  text: string;
}

export interface ChecklistBlock {
  type: "checklist";
  id: string;
  items: Array<ChecklistItem>;
  title?: string;
  doneTitle?: string;
}

export type DatasetTableColumn =
  | { kind: "date" }
  | { kind: "dimension" | "field"; name: string };

export interface DatasetTableBinding {
  kind: "dataset";
  dataset_id: string;
  periods: number;
  columns: DatasetTableColumn[];
}

export type TableBlock = {
  type: "table";
  id: string;
  columns: string[];
  caption?: string;
  empty_message?: string;
  column_widths?: number[];
} & (
  | {
      rows: string[][];
      cell_tones?: Array<Array<"neutral" | "attention" | "bad" | "good" | "info" | null>>;
      binding?: never;
    }
  | { binding: DatasetTableBinding; rows?: never; cell_tones?: never }
);

export interface TableReading {
  rows: string[][];
  notice: string | null;
}

export interface SectionBlock {
  type: "section";
  id: string;
  title: string;
  summary?: string;
  blocks?: Array<Block>;
  views?: Array<SegmentedView>;
}

export type Block = TextBlock | ChecklistBlock | ChartBlock | TableBlock | SectionBlock | GridBlock | SegmentedBlock | CalloutBlock | MetricsBlock | PropertiesBlock | StatusBlock | RowsBlock;

export interface GridBlock {
  type: "grid";
  id: string;
  blocks: Array<Block>;
  columns?: 2 | 3 | 4;
  joined?: boolean;
  align?: "stretch" | "start";
}

export interface SegmentedBlock {
  type: "segmented";
  id: string;
  views: Array<SegmentedView>;
}

export interface SegmentedView {
  id: string;
  label: string;
  blocks: Array<Block>;
}

export interface PageHeadline {
  block_id: string;
  /** A checklist headline only. Without one, a checklist headline has no status. */
  deadline?: string;
}

export type HeadlineStatus = "neutral" | "attention" | "bad" | "good";

/** One holder's headline, its block, and the status computed from the block's rule. */
export interface HolderHeadline {
  holder_kind: "chief" | "manager";
  holder_id: string | null;
  block: ChartBlock | ChecklistBlock;
  deadline: string | null;
  status: HeadlineStatus;
  /** For a checklist headline, whether every item is done. */
  completed: boolean;
  page_revision: number;
}

export interface HeadlinesResponse {
  headlines: Array<HolderHeadline>;
  status_date: string;
  next_refresh_at: number;
}

export interface CalloutBlock {
  type: "callout";
  id: string;
  tone: "neutral" | "attention" | "bad" | "good";
  text: string;
  title?: string;
}

export interface MetricsBlock {
  type: "metrics";
  id: string;
  items: Array<MetricItem>;
}

export interface MetricItem {
  label: string;
  value: string;
  hint?: string;
  change?: string;
  tone?: "neutral" | "attention" | "bad" | "good";
}

export interface PropertiesBlock {
  type: "properties";
  id: string;
  items: Array<PropertyItem>;
}

export interface PropertyItem {
  label: string;
  value: string;
}

export interface StatusBlock {
  type: "status";
  id: string;
  label: string;
  tone: "neutral" | "attention" | "bad" | "good";
}

export interface RowsBlock {
  type: "rows";
  id: string;
  items: Array<RowItem>;
}

export interface RowItem {
  title: string;
  detail?: string;
  meta?: string;
  status?: string;
  tone?: "neutral" | "attention" | "bad" | "good";
}

export interface PageDocument {
  kind: "headroom.page";
  version: 1;
  title: string;
  summary: string;
  blocks: Array<Block>;
  /** The one chart or checklist block whose rule gives the holder its status. */
  headline?: PageHeadline;
}

export interface ScalarChartPoint {
  date: string;
  actual: MeasureValue;
  expected: ExpressionValue;
  difference: number | null;
  meets_expectation: boolean | null;
  break_before: boolean;
}

export interface MeasureValue {
  measure_id: string;
  date: string;
  definition_revision: number;
  status: "value" | "missing_input" | "division_by_zero" | "invalid_period" | "arithmetic_limit" | "invalid_value";
  value: number | null;
  inputs: Array<InputObservation>;
  missing_inputs: Array<MeasureDate>;
  query_start_at: number | null;
  query_end_at: number | null;
  limitation: string | null;
  coverage_status: "complete" | "partial" | "unknown" | "not_applicable";
  coverage_reasons: Array<string>;
}

export interface InputObservation {
  measure_id: string;
  date: string;
  definition_revision: number;
  value: number | null;
  run_id: string | null;
  manual_write_id: string | null;
  query_start_at: number | null;
  query_end_at: number | null;
  limitation: string | null;
  coverage_status: "complete" | "partial" | "unknown" | "not_applicable";
  coverage_reasons: Array<string>;
}

export interface MeasureDate {
  measure_id: string;
  date: string;
}

export interface ExpressionValue {
  status: "value" | "missing_input" | "division_by_zero" | "invalid_period" | "arithmetic_limit" | "invalid_value";
  value: number | null;
  inputs: Array<InputObservation>;
  missing_inputs: Array<MeasureDate>;
  coverage_status: "complete" | "partial" | "unknown" | "not_applicable";
  coverage_reasons: Array<string>;
}

export interface ScalarChartProjection {
  kind: "scalar";
  first_date: string;
  last_date: string;
  today: string;
  expected_source: "expectation";
  points: Array<ScalarChartPoint>;
  summary_date: string | null;
}

export interface CategoryChartValue {
  status: "value" | "missing_input" | "division_by_zero" | "invalid_period" | "arithmetic_limit" | "invalid_value";
  value: number | null;
  numerator: number | null;
  denominator: number | null;
  partial: boolean;
  missing_dates: Array<string>;
  reasons: Array<string>;
  coverage_status?: "complete" | "partial" | "unknown" | "not_applicable";
}

export interface CategoryChartSummary {
  actual: CategoryChartValue;
  comparison: CategoryChartValue | null;
  difference: number | null;
  meets_expectation: boolean | null;
  date: string | null;
}

export interface CategoryChartPoint {
  key: string;
  label: string;
  date: string | null;
  actual: CategoryChartValue;
  /** Set only on a grouped bar of a chart split by project: as CategoryChartSeries.project_colour. */
  project_colour?: number | null;
}

export interface CategoryChartSeries {
  key: string;
  label: string;
  points: Array<CategoryChartPoint>;
  summary: CategoryChartValue | null;
  /**
   * Set only on a chart split by project: the colour of the project whose id is this series'
   * code (1 to 16, the project's own colour), or null when the code names no project.
   */
  project_colour?: number | null;
}

export interface CategoryPointSummary {
  key: string;
  summary: CategoryChartSummary;
}

/** Daily, Weekly and Monthly draw one bar per day, week or month. Week, Month and All time
 * draw one bar per day and remain for older iPhone builds. */

export type ChartPeriod = "daily" | "weekly" | "monthly";

export interface CategoryChartRange {
  id: "week" | "month" | "all" | ChartPeriod;
  label: string;
  first_date: string;
  last_date: string;
  axis: "category" | "date";
  series: Array<CategoryChartSeries>;
  summary: CategoryChartSummary;
  headline_label?: string;
  point_summaries: Array<CategoryPointSummary>;
}

export interface CategoryChartProjection {
  kind: "category";
  today: string;
  timezone: string;
  /**
   * The ranges this chart offers, in order. A date axis offers its units (a weekly dataset
   * has no Daily). A chart without one keeps Week, Month and All time.
   */
  range_choices: Array<CategoryChartRange["id"]>;
  ranges: Array<CategoryChartRange>;
  dataset_results: Array<DatasetResult>;
  measure_values: Array<MeasureValue>;
  /**
   * Present on a chart whose dataset is split by a dimension named `project` or `project_id`.
   * Each series (each bar, when bars are grouped) is then one project, painted in that
   * project's colour, and needs no key.
   */
  split_by_project?: true;
}

export interface DatasetResult {
  dataset_id: string;
  date: string;
  rows: Array<DatasetRow>;
  query_end_at: number;
  query_start_at: number | null;
  unavailable_reason: string | null;
  limitation: string | null;
  provenance: DatasetProvenance;
  output: OutputDataset;
}

export interface DatasetRow {
  dimensions: Record<string, string>;
  values: Record<string, number>;
}

export interface DatasetProvenance {
  run_id: string;
  source_id: string;
  source_revision: number;
  script_revision: number;
  script_sha256: string;
  definition_revision: number;
  collected_at: number;
}

export interface OutputDataset {
  dataset_id: string;
  definition_revision: number;
  timezone: string;
  dimensions: Array<DatasetDimension>;
  fields: Array<DatasetField>;
  required_date: string;
}

export interface DatasetDimension {
  name: string;
  label: string;
}

export interface DatasetField {
  name: string;
  label: string;
  unit: string;
  kind: "count" | "amount" | "snapshot";
}

export type ChartProjection = ScalarChartProjection | CategoryChartProjection;

export interface PageReadingsResponse {
  page_id: string;
  revision: number;
  status: "neutral" | "attention" | "bad" | "good";
  status_date: string;
  next_refresh_at: number;
  values: Array<MeasureValue>;
  sources: Array<SourceHealthSummary>;
  charts: Record<string, ChartProjection>;
  tables?: Record<string, TableReading>;
  /** Present when the read named the charts it shows. Each chart's own list is then empty. */
  dataset_results?: Array<DatasetResult>;
}

export interface SourceHealthSummary {
  source_id: string;
  source_name: string;
  health: "disabled" | "never_collected" | "healthy" | "failed";
  latest_success_at: number | null;
  latest_failure_run_id: string | null;
}

export interface ManualMeasureState {
  measure_id: string;
  definition_revision: number;
  write_revision: number;
  timezone: string;
  current_date: string;
  date: string;
  observation: Observation | null;
  latest_observation: Observation | null;
}

export interface Observation {
  measure_id: string;
  date: string;
  value: number;
  run_id: string | null;
  observed_at: number;
  definition_revision: number;
  period_interval: PeriodInterval | null;
  manual_write_id: string | null;
  query_start_at: number | null;
  query_end_at: number | null;
  limitation: string | null;
  coverage_status: "complete" | "partial" | "unknown" | "not_applicable";
  coverage_reasons: Array<string>;
}

export interface PeriodInterval {
  start_date: string;
  end_date_exclusive: string;
}

export type ManualWriteBody = ManualReplaceBody | ManualIncrementBody;

export interface ManualReplaceBody {
  request_id: string;
  date: string;
  expected_definition_revision: number;
  basis: "date" | "latest";
  operation: "replace";
  value: number;
  expected_write_revision: number;
}

export interface ManualIncrementBody {
  request_id: string;
  date: string;
  expected_definition_revision: number;
  basis: "date" | "latest";
  operation: "increment";
  delta: number;
}

export interface ManualWriteResult {
  receipt: ManualWriteReceipt;
  state: ManualMeasureState;
  replayed: boolean;
}

export interface ManualWriteReceipt {
  request_id: string;
  measure_id: string;
  actor: Principal;
  payload_fingerprint: string;
  date: string;
  value: number;
  write_revision: number;
  accepted_at: number;
}

export interface Principal {
  kind: "owner" | "chief" | "manager" | "ticket" | "unidentified";
  id: string;
}
