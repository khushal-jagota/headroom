<script lang="ts">
 import {setContext,tick} from 'svelte';
 import {SvelteMap} from 'svelte/reactivity';
 import {createQuery,keepPreviousData} from '@tanstack/svelte-query';
 import type {GoalReadingsResponse} from '../../lib/goals/contracts';
 import type {ManagerPrincipal} from '../../lib/types';
 import {PAGE_CONTEXT,type PageContext} from '../../lib/pageKit/context';
 import {holderPageQuery,holderPagePath,createHolderEditor} from '../../lib/pageKit/holderEditing';
 import {versionedJsonQuery} from '../../lib/queryCatalogue';
 import {createGoalRequestSessions} from '../../lib/goals/requestSessions';
 import {createGoalPageContext} from '../../lib/goals/pageContext';
 import {refreshAtBoundary} from '../../lib/goals/presentation';
 import {shownRange} from '../../lib/charts/presentation';
 import {chartsReadPath} from '../../lib/pageKit/shownCharts';
 import PageDocument from './PageDocument.svelte';
 import ErrorLine from '../ErrorLine.svelte';
 let {holder}:{holder:ManagerPrincipal}=$props();
 let width=$state(0);
 let narrow=$derived(width<=640);
 const page=createQuery(()=>holderPageQuery(holder));
 // The charts on screen, each in its range. Charts in other tabs are not read.
 const shown=new SvelteMap<symbol,[string,'week'|'month'|'all']>();
 function showChart(blockId:string,range:string):()=>void{
  const token=Symbol(blockId);
  shown.set(token,[blockId,shownRange(range)]);
  return()=>{shown.delete(token);};
 }
 // Ask once the page's charts have mounted and said what they show.
 let mounted=$state(false);
 $effect(()=>{if(page.data&&!mounted)void tick().then(()=>{mounted=true;});});
 let readingsPath=$derived(chartsReadPath(holderPagePath(holder),[...shown.values()]));
 const readings=createQuery(()=>({
  ...versionedJsonQuery<GoalReadingsResponse>(['holder-readings',holder.kind,holder.id,readingsPath],readingsPath),
  enabled:mounted,
  placeholderData:keepPreviousData,
 }));
 let ownerId=$derived(`holder:${holder.kind}:${holder.id}`);
 let editor=$derived(createHolderEditor(holder));
 const sessions=createGoalRequestSessions();
 $effect(()=>{if(readings.data)return refreshAtBoundary(readings.data.next_refresh_at,()=>void readings.refetch());});
 setContext<PageContext>(PAGE_CONTEXT,createGoalPageContext({
  goalId:()=>ownerId,
  goal:()=>page.data?{revision:page.data.page_revision,completed:false,status:'neutral',status_date:readings.data?.status_date}:undefined,
  readings:()=>readings.data,narrow:()=>narrow,sessions:()=>sessions,
 },{
  showChart,
  subscribeWriting:listener=>editor.subscribeWriting(listener),
  updateBlock:(id,update,revision)=>editor.updateBlock(id,update,revision),
  manualSession:measureId=>sessions.manual(ownerId,measureId)
 }));
</script>
<div bind:clientWidth={width}>
 {#if page.error}<ErrorLine error={page.error}/>{/if}
 {#if readings.error}<ErrorLine error={readings.error}/>{/if}
 {#if page.data?.page}<PageDocument document={page.data.page} showHeader={false}/>{/if}
</div>
