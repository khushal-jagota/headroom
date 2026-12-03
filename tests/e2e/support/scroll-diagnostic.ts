// Temporary investigation instrumentation, used only by the two selected browser tests.
export function installScrollDiagnostic() {
  const w = window as any;
  w.__scrollDiagnostic = [];
  w.__paintSamples = [];
  w.__startPaintSamples = () => {
    const samples = w.__paintSamples = [];
    let last = 0;
    const start = performance.now();
    const read = (time: number) => {
      last = time;
      if (time - start < 3600) requestAnimationFrame(read);
      setTimeout(() => {
        if (time !== last) return;
        const thread = document.querySelector<HTMLElement>('[data-conversation-thread]');
        const sent = [...(thread?.querySelectorAll<HTMLElement>('[data-conversation-outgoing]') ?? [])].at(-1);
        const ancestors = [];
        for (let e = sent || thread; e && ancestors.length < 20; e = e.parentElement) {
          const box = e.getBoundingClientRect();
          const style = getComputedStyle(e);
          ancestors.push({tag:e.tagName, cls:e.className, top:box.top, bottom:box.bottom,
            overflow:style.overflow, overflowY:style.overflowY, visibility:style.visibility, opacity:style.opacity});
        }
        samples.push({time, readTime:performance.now(), wallTime:performance.timeOrigin + performance.now(), children: sent && thread && thread.clientHeight > 0 && sent.getBoundingClientRect().top < thread.getBoundingClientRect().top ? [...sent.querySelectorAll<HTMLElement>('*')].map(e => { const r=e.getBoundingClientRect(); return {cls:e.className, tag:e.tagName, top:r.top, bottom:r.bottom, text:e.textContent?.slice(0,100)}; }) : [], top:thread?.scrollTop, height:thread?.clientHeight,
          scrollHeight:thread?.scrollHeight, ancestors});
      }, 0);
    };
    requestAnimationFrame(read);
  };
}
