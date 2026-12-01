import {flushSync} from 'react-dom';

/** How many page charts draw for the first time in one frame. */
const GROUP=3;

const waiting=new Map<HTMLElement,()=>void>();
let frame=0;

/** On-screen charts first, then down the page. */
function rank(host:HTMLElement):number{
 const box=host.getBoundingClientRect();
 return (box.bottom>0&&box.top<innerHeight?0:1e6)+box.top;
}

function drain(){
 frame=0;
 const order=[...waiting.keys()].map(host=>[rank(host),host] as const).sort((a,b)=>a[0]-b[0]).slice(0,GROUP);
 for(const [,host] of order){const run=waiting.get(host)!;waiting.delete(host);flushSync(run);}
 if(waiting.size)frame=requestAnimationFrame(drain);
}

/**
 * A page's charts each draw in their own React root. Left to React, each root takes its
 * own task, so a page of charts mounts one chart per frame. All at once makes one long
 * task. This draws a few per frame, those on screen first. A later call for the same host
 * replaces its waiting draw.
 */
export function drawInTurn(host:HTMLElement,draw:()=>void){
 waiting.set(host,draw);
 if(!frame)frame=requestAnimationFrame(drain);
}

export function forgetDraw(host:HTMLElement){waiting.delete(host);}
