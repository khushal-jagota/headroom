import {versionedJsonQuery} from '../queryCatalogue';
import type {HeadlineStatus,HeadlinesResponse,HolderHeadline} from './contracts';

export const headlinesQuery=()=>versionedJsonQuery<HeadlinesResponse>(['headlines'],'/api/headlines');

/** The headline that one holder's page carries. The Chief's has no holder id. */
export function headlineFor(headlines:readonly HolderHeadline[]|undefined,holder:{kind:'chief'|'manager';id:string}):HolderHeadline|null{
 return headlines?.find(headline=>headline.holder_kind===holder.kind&&(holder.kind==='chief'||headline.holder_id===holder.id))??null;
}

/** The status tag on a Manager's or the Chief's hover card. A neutral status shows none. */
export function headlineTag(headline:HolderHeadline|null|undefined):{status:Exclude<HeadlineStatus,'neutral'>;label:string}|null{
 if(!headline||headline.status==='neutral')return null;
 const status=headline.status;
 return {status,label:status==='bad'?'Off track':status==='attention'?'At risk':'On track'};
}
