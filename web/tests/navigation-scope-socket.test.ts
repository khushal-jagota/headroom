import {it,expect,vi} from 'vitest';
import {createScopedNavigationOwner,viewWindow} from '../src/lib/navigation/views/owner';
import {startLiveSocket,stopLiveSocket,subscribeLive} from '../src/lib/liveSocket';
import {FakeWebSocket,stubPage,stubPageDocument} from './support/fakeLiveSocket';
import {authority,continuity} from './support/navigation/fixtures';
import type {ViewRequest} from '../src/lib/navigation/contracts';

// The real socket and transport prove that a healthy heartbeat does not mask a silent
// navigation request, and that recovery does not close an unrelated feed.
it('recovers a silent navigation scope without dropping another socket feed',async()=>{
  vi.useFakeTimers();vi.stubGlobal('window',globalThis);vi.stubGlobal('navigator',{onLine:true,language:'en-US'});
  vi.stubGlobal('addEventListener',vi.fn());vi.stubGlobal('removeEventListener',vi.fn());stubPage();vi.stubGlobal('document',stubPageDocument());
  const frame=(scope:number,name:string)=>({event:'snapshot',wire_version:3,projection_version:7,view_id:name,scope_generation:scope,ordering_generation:'fixture',coverage:continuity,content_version:name,mode:'current',authority:authority(),content:{review_context:[],review_summary:{skipped:0,new:0},records:[],windows:[],counts:{running_conversations:0,out_claims:0,review:0,unread:0,settled:0}}});
  const fetch=vi.fn(async (path:string)=>{const view=JSON.parse(new URL(path,'https://panels.test').searchParams.get('view')!) as ViewRequest;return {ok:true,json:async()=>frame(view.scope_generation,'fallback')};});
  vi.stubGlobal('fetch',fetch);const owner=createScopedNavigationOwner();
  try {
    startLiveSocket({ready:vi.fn(),change:vi.fn(),updateNeeded:vi.fn()});await vi.advanceTimersByTimeAsync(0);const socket=FakeWebSocket.current;socket.ready();
    const other={frame:vi.fn(),lost:vi.fn()};const stopOther=subscribeLive({kind:'conversation_events',conversationId:'c'},other);
    const started=owner.start();const sub=socket.subscribes().find(item=>item.kind==='navigation') as {id:string};
    socket.serve(sub.id,'snapshot',frame(owner.getRequest().scope_generation,'initial'));await started;
    owner.setDemand('review',{review_skipped_keys:[{kind:'ticket',id:'s'}],windows:[viewWindow('review')]});await Promise.resolve();
    const recovery=owner.recover();expect(socket.sent.some(item=>item.op==='rescope')).toBe(true);
    await vi.advanceTimersByTimeAsync(14000);socket.heartbeat();await vi.advanceTimersByTimeAsync(1000);await recovery;
    expect(fetch).toHaveBeenCalledTimes(1);expect(socket.closed).toBe(false);expect(other.lost).not.toHaveBeenCalled();
    expect(owner.getState().publication!.view!.scopeGeneration).toBe(owner.getRequest().scope_generation);
    const otherId=(socket.subscribes().find(item=>item.kind==='conversation_events') as {id:string}).id;
    socket.serve(otherId,'conversation-event',{sequence:1});expect(other.frame).toHaveBeenCalled();stopOther();
  } finally {owner.dispose();stopLiveSocket();vi.useRealTimers();vi.unstubAllGlobals();}
});
