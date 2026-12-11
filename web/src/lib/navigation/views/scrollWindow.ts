import type {ViewWindow} from '../contracts';
import type {ScrollWindowCoordinator} from './scrollWindowRestoration';

const SCROLL_INPUT_IDLE_MS=200;

export type ScrollWindowOptions={window:ViewWindow|undefined;selector:string;key:(node:HTMLElement)=>string;move:(anchor:string,direction:'before'|'after')=>void;activate?:()=>void;
  /** Opt in only where an explicit controller owns the publication/measure phase. */
  pageRestoration?:{coordinator:ScrollWindowCoordinator;priority:'parent'|'card';publicationId:number|null;members:readonly string[]}};
/** Replace overlapping windows while retaining a real surviving row's screen position. */
export function navigationScrollWindow(root:HTMLElement,initial:ScrollWindowOptions) {
  let options=initial;
  let scroll:HTMLElement|null=root;
  while(scroll && !/(auto|scroll)/.test(getComputedStyle(scroll).overflowY))scroll=scroll.parentElement;
  const surface=scroll ?? document.scrollingElement as HTMLElement;
  const target:HTMLElement|Window=scroll ?? window;
  let pageIntent:{cursor:string;direction:'before'|'after';windowId:string;publicationId:number|null;
    previousAnchor:string|null;previousDirection:'before'|'after';anchor:{key:string;top:number}|null}|undefined;
  let frame=0;
  let disposed=false;
  let lastTop=surface.scrollTop;
  let lastScrollInput=-Infinity;
  let publicationSuspended=false;
  let releaseAnchoring:(()=>void)|undefined;
  const viewportTop=()=>scroll?scroll.getBoundingClientRect().top:0;
  const viewportBottom=()=>scroll?scroll.getBoundingClientRect().bottom:window.innerHeight;
  const hasScrollInput=()=>performance.now()-lastScrollInput<SCROLL_INPUT_IDLE_MS;
  const nodes=()=>[...root.querySelectorAll<HTMLElement>(options.selector)];
  const rowFor=(key:string)=>nodes().find(node=>options.key(node)===key);
  function isVisible(node:HTMLElement) {
    const bounds=node.getBoundingClientRect();
    return bounds.bottom>viewportTop() && bounds.top<viewportBottom();
  }
  function dropAnchor() {
    if(pageIntent)pageIntent.anchor=null;
    releaseAnchoring?.();
    releaseAnchoring=undefined;
  }
  function retirePage() {
    dropAnchor();
    pageIntent=undefined;
    lastTop=surface.scrollTop;
  }
  function checkAnchorStillVisible() {
    if(!pageIntent?.anchor)return;
    const node=rowFor(pageIntent.anchor.key);
    if(!node||!isVisible(node))dropAnchor();
  }
  function captureMovement():number {
    const current=surface.scrollTop;
    // A shrinking layout clamps the old position. Only travel beyond that
    // normalized baseline changes the explicit intent's viewport offset.
    const baseline=Math.min(Math.max(0,lastTop),Math.max(0,surface.scrollHeight-surface.clientHeight));
    const delta=current-baseline;
    lastTop=current;
    if(publicationSuspended)return 0;
    checkAnchorStillVisible();
    if(delta&&pageIntent?.anchor&&(options.pageRestoration||hasScrollInput()))pageIntent.anchor.top-=delta;
    return delta;
  }
  function demand(travel:number) {
    const view=options.window;
    if(disposed||pageIntent||!view)return;
    const direction=travel>0?'after':'before';
    const cursor=direction==='after'?(view.forward_overlap??view.next):(view.backward_overlap??view.previous);
    if(!cursor)return;
    const rows=nodes();
    const middle=rows[Math.floor(rows.length/2)];
    if(!middle)return;
    // The overlap retains the visible half. Fetch before its last rows leave the viewport.
    const middleTop=middle.getBoundingClientRect().top;
    const reached=direction==='after'?middleTop<=viewportTop()+1:middleTop>=viewportBottom();
    if(reached&&rows.some(isVisible))turn(direction,cursor);
  }
  function turn(direction:'before'|'after',cursor:string):boolean {
    const view=options.window;
    if(pageIntent||!view)return false;
    const row=nodes().find(isVisible);
    pageIntent={cursor,direction,windowId:view.window_id,publicationId:options.pageRestoration?.publicationId??null,
      previousAnchor:view.request.anchor,previousDirection:view.request.direction,
      anchor:row?{key:options.key(row),top:row.getBoundingClientRect().top-viewportTop()}:null};
    lastTop=surface.scrollTop;
    if(row)releaseAnchoring=options.pageRestoration?.coordinator.holdNativeAnchoring(surface);
    options.activate?.();options.move(cursor,direction);return true;
  }
  // A short page cannot produce native scroll events. Only explicit user intent
  // crosses its boundary; mounting or mutation never walks through archive pages.
  function boundary(direction:'before'|'after'):boolean {
    const view=options.window;if(disposed||pageIntent||!view)return false;
    const bounds=root.getBoundingClientRect(),top=viewportTop();
    const bottom=viewportBottom();
    if(bounds.bottom<=top||bounds.top>=bottom)return false;
    if(direction==='after' && surface.scrollTop+surface.clientHeight<surface.scrollHeight-1)return false;
    if(direction==='before' && surface.scrollTop>1)return false;
    if(!view.members.length && view.total>0){options.activate?.();return true;}
    const cursor=direction==='after'?(view.forward_overlap??view.next):(view.backward_overlap??view.previous);
    return cursor?turn(direction,cursor):false;
  }
  function wheel(event:WheelEvent){if(event.deltaY&&boundary(event.deltaY>0?'after':'before')){event.preventDefault();event.stopPropagation();}}
  let touchY:number|undefined;
  function touchStart(event:TouchEvent){touchY=event.touches[0]?.clientY;}
  function touchMove(event:TouchEvent){const next=event.touches[0]?.clientY;if(next===undefined||touchY===undefined)return;const delta=touchY-next;if(Math.abs(delta)>8&&boundary(delta>0?'after':'before')){touchY=next;event.preventDefault();event.stopPropagation();}}
  function key(event:KeyboardEvent){if((event.target as HTMLElement).closest('input,textarea,[contenteditable="true"]'))return;const direction=['ArrowDown','PageDown','End'].includes(event.key)?'after':['ArrowUp','PageUp','Home'].includes(event.key)?'before':undefined;if(direction&&boundary(direction)){event.preventDefault();event.stopPropagation();}}
  function activateEmpty(){if(options.window?.total&&!options.window.members.length)options.activate?.();}
  root.addEventListener('pointerenter',activateEmpty);root.addEventListener('focusin',activateEmpty);
  root.addEventListener('wheel',wheel,{passive:false});root.addEventListener('touchstart',touchStart,{passive:true});root.addEventListener('touchmove',touchMove,{passive:false});root.addEventListener('keydown',key);
  function matchesPage(view:ViewWindow) {
    return pageIntent?.windowId===view.window_id
      && view.request.anchor===pageIntent.cursor && view.request.direction===pageIntent.direction;
  }
  function schedule() {
    if(!pageIntent||options.pageRestoration)return;
    cancelAnimationFrame(frame);
    frame=requestAnimationFrame(()=>{
      if(eligible())restore();
    });
  }
  function markScrollInput(event:Event) {
    if(!event.defaultPrevented)lastScrollInput=performance.now();
  }
  function markScrollKey(event:Event) {
    const key=event as KeyboardEvent;
    if(['ArrowDown','ArrowUp','PageDown','PageUp','Home','End',' '].includes(key.key)
      && !(key.target instanceof Element && key.target.closest('input,textarea,[contenteditable="true"]')))markScrollInput(event);
  }
  function endScroll(){lastScrollInput=-Infinity;}
  function onScroll(){
    // The returned page can clamp the scroll range before the frame that restores it.
    const view=options.window;
    if(!options.pageRestoration&&view&&matchesPage(view))return;
    const travel=captureMovement();
    // A native scroll can also come from layout anchoring. Only reader input can
    // start a page request. Keep the gesture through its momentum and expire idle input.
    if(travel&&hasScrollInput()) {
      lastScrollInput=performance.now();
      demand(travel);
    }
  }
  target.addEventListener('wheel',markScrollInput,{passive:true});
  target.addEventListener('touchmove',markScrollInput,{passive:true});
  target.addEventListener('keydown',markScrollKey);
  target.addEventListener('scrollend',endScroll,{passive:true});
  target.addEventListener('scroll',onScroll,{passive:true});
  const observer=new MutationObserver(()=>schedule());observer.observe(root,{childList:true,subtree:true});
  function eligible() {
    if(disposed||!pageIntent)return false;
    const policy=options.pageRestoration,view=options.window;
    if(!root.isConnected||!view||view.window_id!==pageIntent.windowId) {retirePage();return false;}
    if(policy&&(policy.publicationId===null
      || (pageIntent.publicationId!==null&&policy.publicationId<=pageIntent.publicationId))) {
      checkAnchorStillVisible();
      return false;
    }
    if(!matchesPage(view)) {
      if(view.request.anchor!==pageIntent.previousAnchor||view.request.direction!==pageIntent.previousDirection)retirePage();
      else checkAnchorStillVisible();
      return false;
    }
    // Grouping can reorder or filter raw window members. The queued rail owns
    // projected membership, while the returned source page must retain the anchor.
    const held=pageIntent.anchor;
    if(!held||!view.members.some(member=>member.id===held.key)||!rowFor(held.key)) {retirePage();return false;}
    if(!policy)return true;
    const keys=nodes().map(node=>options.key(node));
    return keys.length===policy.members.length&&policy.members.every(key=>keys.includes(key));
  }
  function restore() {
    const held=pageIntent?.anchor;
    const node=held&&rowFor(held.key);
    if(!node)return;
    const delta=node.getBoundingClientRect().top-viewportTop()-held.top;
    if(delta)surface.scrollTop+=delta;
    retirePage();
  }
  function registerRestoration() {
    return options.pageRestoration?.coordinator.register({surface,
      get priority(){return options.pageRestoration!.priority;},
      eligible,
      restore,
      captureBeforePublication(){captureMovement();publicationSuspended=true;},
      synchronize(){lastTop=surface.scrollTop;publicationSuspended=false;},
      dispose(){retirePage();cancelAnimationFrame(frame);}
    });
  }
  let unregister=registerRestoration();
  return {update(next:ScrollWindowOptions){
    if(next.pageRestoration?.coordinator!==options.pageRestoration?.coordinator){unregister?.();retirePage();options=next;unregister=registerRestoration();}
    else options=next;
    schedule();
  },destroy(){
    disposed=true;retirePage();unregister?.();cancelAnimationFrame(frame);observer.disconnect();
    target.removeEventListener('scroll',onScroll);
    target.removeEventListener('scrollend',endScroll);
    target.removeEventListener('wheel',markScrollInput);
    target.removeEventListener('touchmove',markScrollInput);
    target.removeEventListener('keydown',markScrollKey);
    root.removeEventListener('pointerenter',activateEmpty);
    root.removeEventListener('focusin',activateEmpty);
    root.removeEventListener('wheel',wheel);
    root.removeEventListener('touchstart',touchStart);
    root.removeEventListener('touchmove',touchMove);
    root.removeEventListener('keydown',key);
  }};
}
