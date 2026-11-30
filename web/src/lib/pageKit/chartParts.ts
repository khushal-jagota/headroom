import type {Block,ChartProjection,GoalReadingsResponse,PageDocument} from '../goals/contracts';
import {shownRange} from '../charts/presentation';

/** One part of a holder page's charts read. See server/goals/views.ts `PagePart`. */
export type ChartPart=GoalReadingsResponse&{parts?:number;chart_ids?:string[]};

/** The ranges this viewer chose for the page's charts this session. Month needs no word. */
export function chosenRanges(preferencePrefix:string):Record<string,string>{
 const chosen:Record<string,string>={};
 try{
  for(let index=0;index<sessionStorage.length;index++){
   const key=sessionStorage.key(index);
   if(!key?.startsWith(preferencePrefix))continue;
   const range=shownRange(JSON.parse(sessionStorage.getItem(key)??'null')?.range??'month');
   if(range!=='month')chosen[key.slice(preferencePrefix.length)]=range;
  }
 }catch{/* Storage may be unavailable. Every chart then opens on Month. */}
 return chosen;
}

export function partPath(pagePath:string,part:number,ranges:Record<string,string>):string{
 const chosen=Object.keys(ranges).length?`&ranges=${encodeURIComponent(JSON.stringify(ranges))}`:'';
 return `${pagePath}/readings?part=${part}${chosen}`;
}

const ORDER=['week','month','all'];
type Merged=GoalReadingsResponse&{covered:Set<string>};
/** Each merged chart and the part answers it came from, so an unchanged chart keeps its object. */
const made=new WeakMap<object,{inputs:object[];dataset:string|undefined;merged:ChartProjection}>();
function mergeChart(inputs:{projection:ChartProjection;part:ChartPart}[],dataset:string|undefined):ChartProjection{
 const sources=inputs.flatMap(input=>[input.projection,input.part]),known=made.get(inputs[0]!.projection);
 if(known&&known.dataset===dataset&&known.inputs.length===sources.length&&known.inputs.every((item,index)=>item===sources[index]))return known.merged;
 let merged=inputs[0]!.projection;
 if(merged.kind==='category'){
  const ranges=inputs.flatMap(input=>input.projection.kind==='category'?input.projection.ranges:[]);
  // A chart's raw results come with its own ranges, once beside the charts of each part.
  const results=dataset===undefined?[]:inputs.flatMap(input=>(input.part.dataset_results??[]).filter(item=>item.dataset_id===dataset));
  merged={...merged,ranges:ranges.filter((range,index)=>ranges.findIndex(item=>item.id===range.id)===index).sort((a,b)=>ORDER.indexOf(a.id)-ORDER.indexOf(b.id)),
   dataset_results:[...new Map(results.map(item=>[item.date,item])).values()].sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:0)};
 }
 made.set(inputs[0]!.projection,{inputs:sources,dataset,merged});
 return merged;
}
/** The same list again when its members are the same objects, so readers do not redraw. */
function stable<T>(next:T[],previous:T[]|undefined):T[]{
 return previous&&previous.length===next.length&&previous.every((item,index)=>item===next[index])?previous:next;
}
/**
 * The parts that have arrived, as one answer. A chart holds every range that its parts
 * brought, and the raw results of its data set. `covered` names the charts that arrived.
 */
export function mergeParts(parts:ReadonlyArray<ChartPart|undefined>,datasetOf:(chartId:string)=>string|undefined,previous?:Merged):Merged|undefined{
 const first=parts[0];
 if(!first)return undefined;
 const inputs=new Map<string,{projection:ChartProjection;part:ChartPart}[]>(),covered=new Set<string>();
 const values=new Map<string,GoalReadingsResponse['values'][number]>(),sources=new Map<string,GoalReadingsResponse['sources'][number]>();
 for(const part of parts){
  if(!part)continue;
  for(const id of part.chart_ids??[])covered.add(id);
  for(const value of part.values)values.set(`${value.measure_id}|${value.date}`,value);
  for(const source of part.sources)sources.set(source.source_id,source);
  for(const [id,projection] of Object.entries(part.charts))inputs.set(id,[...(inputs.get(id)??[]),{projection,part}]);
 }
 const charts:Record<string,ChartProjection>={};
 for(const [id,list] of inputs)charts[id]=mergeChart(list,datasetOf(id));
 return {...first,charts,values:stable([...values.values()],previous?.values),sources:stable([...sources.values()],previous?.sources),dataset_results:[],covered};
}

/** The data set of each bound chart on a page. */
export function chartDatasets(page:PageDocument|null|undefined):Map<string,string>{
 const found=new Map<string,string>();
 const visit=(blocks:Block[])=>{for(const block of blocks){
  if(block.type==='chart'&&block.binding?.kind==='dataset')found.set(block.id,block.binding.dataset_id);
  const body=block as {blocks?:Block[];views?:{blocks:Block[]}[]};
  if(body.blocks)visit(body.blocks);
  for(const view of body.views??[])visit(view.blocks);
 }};
 if(page)visit(page.blocks);
 return found;
}
