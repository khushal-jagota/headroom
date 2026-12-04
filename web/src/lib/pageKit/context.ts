import type {ManualMeasurementAdapter} from './manualMeasurements';
import type {ChecklistCommand,ChecklistDeadlineSession,ManualWriteCommand,RequestSession} from './requestSessions';
import type {PageReadingsResponse,MeasureValue,Block,HeadlineStatus} from './contracts';
import type {InlineEditDraft} from '../inlineEditDraft';
export const PAGE_CONTEXT=Symbol('page-document');
export type PageTextDraft=InlineEditDraft & {save?:(update:(block:Block)=>Block)=>Promise<unknown>;apply?:(block:Block,raw:string)=>Block};
export type PageContext={pageId:string;revision:number;narrow:boolean;values:MeasureValue[];charts?:PageReadingsResponse['charts'];tables?:PageReadingsResponse['tables'];hasChart?:(blockId:string)=>boolean;completed:boolean;status:HeadlineStatus;statusDate?:string;manualAdapter?:(measureId:string)=>ManualMeasurementAdapter;manualSession?:(measureId:string)=>RequestSession<ManualWriteCommand>;checklistSession?:(blockId:string,itemId:string)=>RequestSession<ChecklistCommand>;checklistDeadlineSession?:(blockId:string,itemId:string)=>ChecklistDeadlineSession;subscribeWriting?:(listener:(writing:boolean)=>void)=>()=>void;updateBlock?:(id:string,update:(block:Block)=>Block,revision?:number)=>Promise<unknown>;authorText?:{draft:(blockId:string,field:string)=>PageTextDraft;begin:(blockId:string)=>(update:(block:Block)=>Block)=>Promise<unknown>}};
