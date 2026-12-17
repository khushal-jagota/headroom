<script lang="ts">
 import {setContext} from 'svelte';
 import {createQueries,createQuery} from '@tanstack/svelte-query';
 import type {ManagerPrincipal} from '../../lib/types';
 import {PAGE_CONTEXT,type PageContext} from '../../lib/pageKit/context';
 import {holderPageQuery,holderPagePath,createHolderEditor} from '../../lib/pageKit/holderEditing';
 import {versionedJsonQuery} from '../../lib/queryCatalogue';
 import {createPageRequestSessions} from '../../lib/pageKit/requestSessions';
 import {createPageContext} from '../../lib/pageKit/pageContext';
 import {refreshAtBoundary} from '../../lib/pageKit/presentation';
 import {blockScroll,scrollToBlock} from '../../lib/pageKit/blockScroll.svelte';
 import {chartDatasets,chosenRanges,mergeParts,partPath,type ChartPart} from '../../lib/pageKit/chartParts';
 import PageDocument from './PageDocument.svelte';
 import ErrorLine from '../ErrorLine.svelte';
 import { shownReadError } from '../../lib/connectionSign';
 let {holder}:{holder:ManagerPrincipal}=$props();
 let width=$state(0);
 let narrow=$derived(width<=640);
 const page=createQuery(()=>holderPageQuery(holder));
 // The page opens on part 0: what it shows first, in the ranges this viewer chose. It
 // starts with the page read. The other ranges and tabs follow, so a switch draws at once.
 let ranges=$derived(chosenRanges(`page-chart:holder:${holder.kind}:${holder.id}:`));
 const base=$derived(holderPagePath(holder));
 const first=createQuery(()=>versionedJsonQuery<ChartPart>(['holder-readings',holder.kind,holder.id,0,ranges],partPath(base,0,ranges)));
 // The other parts wait until the first view is on screen, so they never slow it down.
 let background=$state(false);
 $effect(()=>{if(first.data&&page.data&&!background){const frame=requestAnimationFrame(()=>requestAnimationFrame(()=>{background=true;}));return()=>cancelAnimationFrame(frame);}});
 const rest=createQueries(()=>({queries:Array.from({length:background?Math.max(0,(first.data?.parts??1)-1):0},(_,index)=>
  versionedJsonQuery<ChartPart>(['holder-readings',holder.kind,holder.id,index+1,ranges],partPath(base,index+1,ranges))),
  combine:results=>({data:results.map(result=>result.data),error:results.find(result=>result.error)?.error,refetch:()=>{for(const result of results)void result.refetch();}})}));
 let datasets=$derived(chartDatasets(page.data?.page));
 let readings=$derived({data:mergeParts([first.data,...rest.data],id=>datasets.get(id)),error:first.error??rest.error,refetch:()=>{void first.refetch();rest.refetch();}});
 let ownerId=$derived(`holder:${holder.kind}:${holder.id}`);
 let root=$state<HTMLDivElement|null>(null);
 // The sidebar's headline tag opens this page at its headline block.
 $effect(()=>{const request=blockScroll.request;if(!request||request.holder!==ownerId||!root||!page.data?.page)return;return scrollToBlock(root,request.blockId,()=>{if(blockScroll.request===request)blockScroll.request=null;});});
 let editor=$derived(createHolderEditor(holder));
 const sessions=createPageRequestSessions();
 $effect(()=>{if(readings.data)return refreshAtBoundary(readings.data.next_refresh_at,()=>void readings.refetch());});
 setContext<PageContext>(PAGE_CONTEXT,createPageContext({
  pageId:()=>ownerId,
  page:()=>page.data?{revision:page.data.page_revision,completed:false,status:'neutral',status_date:readings.data?.status_date}:undefined,
  readings:()=>readings.data,narrow:()=>narrow,sessions:()=>sessions,
 },{
  hasChart:blockId=>readings.data?.covered.has(blockId)??false,
  subscribeWriting:listener=>editor.subscribeWriting(listener),
  updateBlock:(id,update,revision)=>editor.updateBlock(id,update,revision),
  manualSession:measureId=>sessions.manual(ownerId,measureId)
 }));
</script>
<div bind:clientWidth={width} bind:this={root} data-holder-page={ownerId}>
 {#if shownReadError(page.error, page.data !== undefined)}<ErrorLine error={page.error}/>{/if}
 {#if shownReadError(readings.error, readings.data !== undefined)}<ErrorLine error={readings.error}/>{/if}
 {#if page.data?.page}<PageDocument document={page.data.page} showHeader={false}/>{/if}
</div>
