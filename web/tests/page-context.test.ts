import {expect,it} from 'vitest';
import type {HeadlineStatus,MeasureValue,PageReadingsResponse} from '../src/lib/pageKit/contracts';
import {createPageContext} from '../src/lib/pageKit/pageContext';
import {createPageRequestSessions} from '../src/lib/pageKit/requestSessions';
import type {PageContext} from '../src/lib/pageKit/context';

type Page={revision:number;completed:boolean;status:HeadlineStatus;status_date?:string};
function page(_id:string):Page{
 return {revision:1,completed:false,status:'neutral',status_date:'2026-10-31'};
}
function readings(id:string,value:number):PageReadingsResponse{
 const reading:MeasureValue={measure_id:'measure',date:'2026-10-31',definition_revision:1,status:'value',value,inputs:[],missing_inputs:[],query_start_at:null,query_end_at:null,limitation:null,coverage_status:'not_applicable',coverage_reasons:[]};
 return {page_id:id,revision:1,status:'neutral',status_date:'2026-10-31',next_refresh_at:1,values:[reading],sources:[],charts:{}};
}

it('reads replacement accepted page and readings values without replacing the context',()=>{
 let accepted:Page|undefined,projection:PageReadingsResponse|undefined,narrow=false;
 const sessions=createPageRequestSessions();
 const context=createPageContext({pageId:()=> 'first',page:()=>accepted,readings:()=>projection,narrow:()=>narrow,sessions:()=>sessions});
 expect({revision:context.revision,values:context.values,charts:context.charts,completed:context.completed,status:context.status,date:context.statusDate,narrow:context.narrow}).toEqual({revision:0,values:[],charts:undefined,completed:false,status:'neutral',date:undefined,narrow:false});
 accepted=page('first');projection=readings('first',3);
 expect(context.revision).toBe(1);
 expect(context.values).toBe(projection.values);
 expect(context.charts).toBe(projection.charts);
 accepted={...accepted,revision:2,completed:true,status:'good',status_date:'2026-11-01'};
 projection=readings('first',8);narrow=true;
 expect({revision:context.revision,completed:context.completed,status:context.status,date:context.statusDate,narrow:context.narrow}).toEqual({revision:2,completed:true,status:'good',date:'2026-11-01',narrow:true});
 expect(context.values).toBe(projection.values);
 expect(context.values[0].value).toBe(8);
 expect(context.charts).toBe(projection.charts);
});

it('routes captured and reactive identities through the current session registry',()=>{
 let id='first',sessions=createPageRequestSessions();
 const capturedId=id;
 const source={page:()=>page(id),readings:()=>undefined,narrow:()=>false,sessions:()=>sessions};
 const captured=createPageContext({...source,pageId:()=>capturedId});
 const reactive=createPageContext({...source,pageId:()=>id});
 const first=captured.checklistSession!('steps','item');
 const firstDeadline=captured.checklistDeadlineSession!('steps','item');
 expect(reactive.checklistSession!('steps','item')).toBe(first);
 expect(reactive.checklistDeadlineSession!('steps','item')).toBe(firstDeadline);
 id='second';
 expect(captured.pageId).toBe('first');
 expect(reactive.pageId).toBe('second');
 expect(captured.checklistSession!('steps','item')).toBe(first);
 expect(captured.checklistDeadlineSession!('steps','item')).toBe(firstDeadline);
 expect(reactive.checklistSession!('steps','item')).toBe(sessions.checklist('second','steps','item'));
 expect(reactive.checklistDeadlineSession!('steps','item')).toBe(sessions.checklistDeadline('second','steps','item'));
 sessions=createPageRequestSessions();
 expect(captured.checklistSession!('steps','item')).toBe(sessions.checklist('first','steps','item'));
 expect(captured.checklistSession!('steps','item')).not.toBe(first);
 expect(captured.checklistDeadlineSession!('steps','item')).toBe(sessions.checklistDeadline('first','steps','item'));
 expect(captured.checklistDeadlineSession!('steps','item')).not.toBe(firstDeadline);
 expect(reactive.checklistSession!('steps','item')).toBe(sessions.checklist('second','steps','item'));
 expect(reactive.checklistDeadlineSession!('steps','item')).toBe(sessions.checklistDeadline('second','steps','item'));
});

it('retains optional host capability references without granting absent capabilities',()=>{
 const sessions=createPageRequestSessions();
 const source={pageId:()=> 'first',page:()=>page('first'),readings:()=>undefined,narrow:()=>true,sessions:()=>sessions};
 const updateBlock:PageContext['updateBlock']=async()=>undefined;
 const manualSession:PageContext['manualSession']=measureId=>sessions.manual('first',measureId);
 const draft={value:null,error:null,saving:false};
 const authorText:PageContext['authorText']={draft:()=>draft,begin:()=>async()=>undefined};
 const card=createPageContext(source,{updateBlock});
 expect(card.updateBlock).toBe(updateBlock);
 expect('manualSession' in card).toBe(false);
 expect('authorText' in card).toBe(false);
 const workspace=createPageContext(source,{updateBlock,manualSession,authorText});
 expect(workspace.updateBlock).toBe(updateBlock);
 expect(workspace.manualSession).toBe(manualSession);
 expect(workspace.authorText).toBe(authorText);
 expect(workspace.manualSession!('measure')).toBe(sessions.manual('first','measure'));
});
