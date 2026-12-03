// Maintained by hand. It mirrors server/goals/contracts.ts.
import type { LaunchConfiguration } from "../../../../server/drivers/core/launch_configuration.ts";

export interface GoalCompletionRule {
  actual: FormulaExpression;
  target: FormulaExpression;
  direction: "atleast" | "atmost";
  first_date: string;
}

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

export interface GoalOutcomeSummary {
  hits: number;
  misses: number;
  rate: number | null;
}

export interface ChartPoint {
  label: string;
  value: number | null;
  axis?: string;
}

export interface ChartSeries {
  key?: string;
  color?: "blue" | "blue-muted" | "blue-dark";
  name: string;
  points: Array<ChartPoint>;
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

export interface TableBlock {
  type: "table";
  id: string;
  columns: Array<string>;
  rows: Array<Array<string>>;
  cell_tones?: Array<Array<"neutral" | "attention" | "bad" | "good" | "info" | null>>;
  caption?: string;
  empty_message?: string;
  column_widths?: Array<number>;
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
}

export interface GoalCommonFields {
  holder_kind?: "chief" | "manager";
  holder_id?: string | null;
  project_id?: string;
  title?: string;
  why?: string;
  active?: boolean;
  completed?: boolean;
  deadline?: string | null;
  page?: PageDocument;
}

export interface GoalWriteFields {
  holder_kind?: "chief" | "manager";
  holder_id?: string | null;
  project_id?: string;
  title?: string;
  why?: string;
  active?: boolean;
  completed?: boolean;
  deadline?: string | null;
  page?: PageDocument;
  completion_rule?: GoalCompletionRule | null;
  kind?: "binary" | "quantitative";
  primary_checklist_block_id?: string | null;
  primary_chart?: ChartBlock | null;
}

export interface GoalCreateFields {
  holder_kind?: "chief" | "manager";
  holder_id?: string | null;
  project_id?: string;
  title?: string;
  why?: string;
  active?: boolean;
  completed?: boolean;
  deadline?: string | null;
  page?: PageDocument;
}

export interface BinaryGoalCreateBody {
  holder_kind?: "chief" | "manager";
  holder_id?: string | null;
  project_id?: string;
  title?: string;
  why?: string;
  active?: boolean;
  completed?: boolean;
  deadline?: string | null;
  page?: PageDocument;
  kind: "binary";
  primary_checklist_block_id: string | null;
  primary_chart?: ChartBlock | null;
}

export interface QuantitativeGoalCreateBody {
  holder_kind?: "chief" | "manager";
  holder_id?: string | null;
  project_id?: string;
  title?: string;
  why?: string;
  active?: boolean;
  completed?: boolean;
  deadline?: string | null;
  page?: PageDocument;
  completion_rule: GoalCompletionRule;
  kind: "quantitative";
  primary_chart: ChartBlock;
  primary_checklist_block_id?: string | null;
}

export type GoalCreateBody = BinaryGoalCreateBody | QuantitativeGoalCreateBody;

export interface GoalEditBody {
  holder_kind?: "chief" | "manager";
  holder_id?: string | null;
  project_id?: string;
  title?: string;
  why?: string;
  active?: boolean;
  completed?: boolean;
  deadline?: string | null;
  page?: PageDocument;
  completion_rule?: GoalCompletionRule | null;
  kind?: "binary" | "quantitative";
  primary_checklist_block_id?: string | null;
  primary_chart?: ChartBlock | null;
  expected_revision?: number;
}

export interface GoalResponse extends LaunchConfiguration {
  holder_kind: "chief" | "manager";
  holder_id: string | null;
  id: string;
  project_id: string;
  title: string;
  why: string;
  kind: "binary" | "quantitative";
  active: boolean;
  completed: boolean;
  completion_date: string | null;
  completion_rule: GoalCompletionRule | null;
  outcome: "hit" | "miss" | "pending" | "undated" | "unknown";
  primary_checklist_block_id: string | null;
  deadline: string | null;
  primary_chart: ChartBlock | null;
  page: PageDocument;
  revision: number;
  created_at: number;
  updated_at: number;
  status: "neutral" | "attention" | "bad" | "good";
  status_date: string;
  next_refresh_at: number;
}

export interface GoalsResponse {
  goals: Array<GoalResponse>;
  outcome_summary: GoalOutcomeSummary;
  status_date: string;
  next_refresh_at: number;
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
}

export interface CategoryChartSeries {
  key: string;
  label: string;
  points: Array<CategoryChartPoint>;
  summary: CategoryChartValue | null;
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

export interface GoalReadingsResponse {
  goal_id: string;
  revision: number;
  status: "neutral" | "attention" | "bad" | "good";
  status_date: string;
  next_refresh_at: number;
  values: Array<MeasureValue>;
  sources: Array<SourceHealthSummary>;
  charts: Record<string, ChartProjection>;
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
  kind: "owner" | "chief" | "manager" | "goal" | "ticket" | "unidentified";
  id: string;
}
