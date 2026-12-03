import type {Block,HeadlineStatus} from './contracts';
/** The server calendar owns date status. Undated values never acquire a tone. */
export function deadlineTone(deadline:string|null|undefined,completed:boolean,today:string|undefined):HeadlineStatus {
 if(!deadline||!today)return 'neutral';
 if(completed)return 'good';
 return deadline<today?'bad':deadline===today?'attention':'neutral';
}
export function deadlineColor(tone:HeadlineStatus):string {
 return tone==='bad'?'var(--accent-error)':tone==='attention'?'var(--accent-attention)':tone==='good'?'var(--accent-done)':'inherit';
}
/** The approved pages write a deadline as "Dec 31". Midday avoids a timezone day shift. */
export function pageDateText(deadline:string|null|undefined):string|null {
 if(!deadline)return null;
 const date=new Date(deadline+'T12:00:00');
 return Number.isNaN(date.getTime())?deadline:date.toLocaleDateString('en-US',{month:'short',day:'numeric'});
}
export function updatePageBlock(blocks:Block[],id:string,update:(block:Block)=>Block):Block[]{
 return blocks.map(block=>{
  if(block.id===id)return update(block);
  if(block.type==='grid')return {...block,blocks:updatePageBlock(block.blocks,id,update)};
  if(block.type==='section')return {...block,...(block.blocks?{blocks:updatePageBlock(block.blocks,id,update)}:{}),...(block.views?{views:block.views.map(v=>({...v,blocks:updatePageBlock(v.blocks,id,update)}))}:{})};
  if(block.type==='segmented')return {...block,views:block.views.map(v=>({...v,blocks:updatePageBlock(v.blocks,id,update)}))};
  return block;
 });
}
/** The server owns its calendar. Recheck at its next local midnight and after suspension. */
export function refreshAtBoundary(timestamp:number,refresh:()=>void):()=>void {
 const timer=window.setTimeout(refresh,Math.max(0,timestamp*1000-Date.now())+50);
 const visible=()=>{if(document.visibilityState==='visible')refresh();};
 document.addEventListener('visibilitychange',visible);
 return()=>{window.clearTimeout(timer);document.removeEventListener('visibilitychange',visible);};
}
/** The block with this id anywhere on a page, including inside sections, grids and tabs. */
export function findPageBlock(blocks:Block[],id:string):Block|null{
 for(const block of blocks){
  if(block.id===id)return block;
  const body=block as {blocks?:Block[];views?:{blocks:Block[]}[]};
  const found=(body.blocks?findPageBlock(body.blocks,id):null)??(body.views??[]).reduce<Block|null>((hit,view)=>hit??findPageBlock(view.blocks,id),null);
  if(found)return found;
 }
 return null;
}
