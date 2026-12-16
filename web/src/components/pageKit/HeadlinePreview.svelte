<script lang="ts">
 import {setContext,untrack} from 'svelte';
 import {createQuery} from '@tanstack/svelte-query';
 import type {HolderHeadline,PageReadingsResponse} from '../../lib/pageKit/contracts';
 import type {ManagerPrincipal} from '../../lib/types';
 import {versionedJsonQuery} from '../../lib/queryCatalogue';
 import {createHolderEditor,holderPagePath,holderPageQuery} from '../../lib/pageKit/holderEditing';
 import {createPageRequestSessions} from '../../lib/pageKit/requestSessions';
 import {createPageContext} from '../../lib/pageKit/pageContext';
 import {findPageBlock,refreshAtBoundary} from '../../lib/pageKit/presentation';
 import {PAGE_CONTEXT,type PageContext} from '../../lib/pageKit/context';
 import PageChart from './PageChart.svelte';
 import PageChecklist from './PageChecklist.svelte';
 import ErrorLine from '../ErrorLine.svelte';
 import { shownReadError } from '../../lib/connectionSign';
 // The sidebar's preview of one holder's headline. The parent keys it by holder, so a late
 // checklist edit keeps the holder it began on.
 let {headline}:{headline:HolderHeadline}=$props();
 const holder:ManagerPrincipal=untrack(()=>headline.holder_kind==='chief'?{kind:'chief',id:'chief'}:{kind:'manager',id:headline.holder_id??''});
 const pageId=`holder:${holder.kind}:${holder.id}`;
 const chart=$derived(headline.block.type==='chart'?headline.block:null);
 // A chart reads its projection from the holder page's whole readings.
 const readings=createQuery(()=>({...versionedJsonQuery<PageReadingsResponse>(['holder-readings',holder.kind,holder.id,'all'],`${holderPagePath(holder)}/readings`),enabled:chart!==null}));
 $effect(()=>{if(readings.data)return refreshAtBoundary(readings.data.next_refresh_at,()=>void readings.refetch());});
 // A checklist edits through the holder page, so it shows the page's own accepted block.
 const page=createQuery(()=>({...holderPageQuery(holder),enabled:chart===null}));
 let checklist=$derived.by(()=>{
  if(headline.block.type!=='checklist')return null;
  const current=page.data?.page?findPageBlock(page.data.page.blocks,headline.block.id):null;
  return current?.type==='checklist'?current:headline.block;
 });
 const editor=createHolderEditor(holder);
 const sessions=createPageRequestSessions();
 setContext<PageContext>(PAGE_CONTEXT,createPageContext({
  pageId:()=>pageId,
  page:()=>({revision:page.data?.page_revision??headline.page_revision,completed:headline.completed,status:headline.status}),
  readings:()=>readings.data,narrow:()=>true,sessions:()=>sessions,
 },{subscribeWriting:editor.subscribeWriting,updateBlock:editor.updateBlock}));
</script>
{#if chart}
 <PageChart block={chart} {pageId} values={readings.data?.values??[]} projection={readings.data?.charts?.[chart.id]} narrow supporting integrated compact status={headline.status} completed={headline.completed}/>
 {#if shownReadError(readings.error, readings.data !== undefined)}<ErrorLine error={readings.error}/>{/if}
{:else if checklist}
 {#key checklist.id}<PageChecklist block={checklist} presentation="small" supplementary/>{/key}
 {#if shownReadError(page.error, page.data !== undefined)}<ErrorLine error={page.error}/>{/if}
{/if}
