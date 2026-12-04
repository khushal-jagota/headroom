import type {PageContext} from './context';
import type {HeadlineStatus,PageReadingsResponse} from './contracts';
import type {createPageRequestSessions} from './requestSessions';

/** Keep accepted values live while each host retains its identity and capabilities. */
export function createPageContext(source:{
 pageId:()=>string;
 page:()=>{revision:number;completed:boolean;status:HeadlineStatus;status_date?:string}|null|undefined;
 readings:()=>Pick<PageReadingsResponse,'values'|'charts'|'tables'>|null|undefined;
 narrow:()=>boolean;
 sessions:()=>ReturnType<typeof createPageRequestSessions>;
},capabilities:Pick<PageContext,'updateBlock'|'manualSession'|'authorText'|'subscribeWriting'|'hasChart'>={}):PageContext{
 return {
  get pageId(){return source.pageId();},
  get revision(){return source.page()?.revision??0;},
  get narrow(){return source.narrow();},
  get values(){return source.readings()?.values??[];},
  get charts(){return source.readings()?.charts;},
  get tables(){return source.readings()?.tables;},
  get completed(){return source.page()?.completed??false;},
  get status(){return source.page()?.status??'neutral';},
  get statusDate(){return source.page()?.status_date;},
  checklistSession:(blockId,itemId)=>source.sessions().checklist(source.pageId(),blockId,itemId),
  checklistDeadlineSession:(blockId,itemId)=>source.sessions().checklistDeadline(source.pageId(),blockId,itemId),
  ...capabilities,
 };
}
