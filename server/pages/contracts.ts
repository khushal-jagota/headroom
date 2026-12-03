import type * as Wire from '../../web/src/lib/pageKit/contracts.ts';
import type { NumericJSON } from '../core/http/numeric_json.ts';
export type PageDocument = NumericJSON<Wire.PageDocument>;
export type ChartBlock = NumericJSON<Wire.ChartBlock>;
export type ChecklistBlock = NumericJSON<Wire.ChecklistBlock>;
export type ChecklistItem = NumericJSON<Wire.ChecklistItem>;
export type Block = NumericJSON<Wire.Block>;
export type Tone = Wire.HeadlineStatus;
export type HolderHeadline = NumericJSON<Wire.HolderHeadline>;
export type HeadlinesResponse = NumericJSON<Wire.HeadlinesResponse>;
export type ScalarChartProjection = Wire.ScalarChartProjection;
export type ScalarChartPoint = Wire.ScalarChartPoint;
export type ChartProjection = Wire.ChartProjection;
export type CategoryChartProjection = Wire.CategoryChartProjection;
export type DatasetResult = Wire.DatasetResult;
export type CategoryChartRange = Wire.CategoryChartRange;
export type CategoryChartValue = Wire.CategoryChartValue;
export type CategoryChartSummary = Wire.CategoryChartSummary;
/** A Manager or Chief page as the reading engine reads it. */
export interface ReadingSubject {
  id: string;
  page: PageDocument;
  revision: number;
}
