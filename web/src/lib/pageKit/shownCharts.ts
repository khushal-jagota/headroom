// The versioned route refuses longer keys (server/resource_versions/configuration.ts).
const MAX_RESOURCE_KEY_LENGTH=2048;

/**
 * The charts read of a holder page for the charts on screen: `show` names each chart once,
 * in the range its viewer chose. A key too long for the versioned route reads every chart.
 */
export function chartsReadPath(pagePath:string,shown:ReadonlyArray<readonly [string,'week'|'month'|'all']>):string{
 const byRange:Record<string,string[]>={},seen=new Set<string>();
 for(const [id,range] of shown){
  if(seen.has(id))continue;
  seen.add(id);
  (byRange[range]??=[]).push(id);
 }
 const show=JSON.stringify(Object.fromEntries(Object.entries(byRange).sort(([a],[b])=>a<b?-1:1).map(([range,ids])=>[range,ids.sort()])));
 const path=`${pagePath}/readings?show=${encodeURIComponent(show)}`;
 return path.length<=MAX_RESOURCE_KEY_LENGTH?path:`${pagePath}/readings`;
}
