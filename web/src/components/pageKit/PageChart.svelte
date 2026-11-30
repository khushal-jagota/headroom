<script lang="ts">
 import {getContext,onMount} from 'svelte';
 import {createRoot,type Root} from 'react-dom/client';
 import {createElement} from 'react';
 import {ManualMeasurement} from '../../lib/charts/components/manual-measurements';
 import type {ManualMeasurementAdapter} from '../../lib/goals/manualMeasurements';
 import type {ManualWriteCommand,RequestSession} from '../../lib/goals/requestSessions';
 import {GoalChart} from '../../lib/charts/GoalChart';
 import {readChartPreference,withDatasetResults} from '../../lib/charts/presentation';
 import type {ChartBlock,ChartProjection,MeasureValue,GoalResponse} from '../../lib/goals/contracts';
 import {PAGE_CONTEXT,type PageContext} from '../../lib/pageKit/context';
 let {block,supporting=false,inset=false,integrated=false,wide=false,chatSnapshot=false,projection,values,goalId,narrow,completed,status,compact=false,manualAdapter,manualSession}:{block:ChartBlock;supporting?:boolean;inset?:boolean;integrated?:boolean;wide?:boolean;chatSnapshot?:boolean;values?:MeasureValue[];projection?:ChartProjection;goalId?:string;narrow?:boolean;completed?:boolean;status?:GoalResponse['status'];compact?:boolean;manualAdapter?:ManualMeasurementAdapter;manualSession?:RequestSession<ManualWriteCommand>}=$props();
 const context=getContext<PageContext|undefined>(PAGE_CONTEXT);
 let resolvedSession=$derived(manualSession??(block.measure_id?context?.manualSession?.(block.measure_id):undefined));
 let preferenceKey=$derived(`goal-chart:${goalId??context?.goalId??'page'}:${block.id}`);
 // A holder page reads only the charts on screen, each in the range its viewer chose.
 let chosen=$state<string>();
 let range=$derived(chosen??readChartPreference(preferenceKey).range);
 const onRange=(value:string)=>{chosen=value;};
 $effect(()=>context?.showChart?.(block.id,range));
 let host:HTMLDivElement; let root=$state.raw<Root|null>(null);
 onMount(()=>{root=createRoot(host);return()=>root?.unmount();});
 $effect(()=>{if(block.manual&&!supporting){root?.render(createElement(ManualMeasurement,{key:`${goalId??context?.goalId??'page'}:${block.measure_id}:${block.manual.model}`,block,values:values??context?.values??[],narrow:narrow??context?.narrow??false,compact:compact||inset,integrated,preferenceKey,session:resolvedSession,adapter:manualAdapter??(block.measure_id?context?.manualAdapter?.(block.measure_id):undefined)}));return;}root?.render(createElement(GoalChart,{block:supporting?{...block,placement:'supporting'}:block,projection:projection??withDatasetResults(context?.charts?.[block.id],block,context?.datasetResults),values:values??context?.values??[],narrow:narrow??context?.narrow??false,preferenceKey,onRange,completed:completed??context?.completed,status:status??context?.status,compact:compact||inset,integrated,wide,chatSnapshot}));});
</script>
<div class="goal-chart-host" data-compact={compact} data-chart-id={block.id} bind:this={host}></div>
