// setTimeout and clearTimeout that keep their pace while the window is minimised or covered
// (js/timer-worker.js). Without workers they are the ordinary ones.

const waiting = new Map(); // id → fn
let worker, last = 0;

function start() {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL('./timer-worker.js', import.meta.url));
    worker.onmessage = ({ data }) => { const fn = waiting.get(data); waiting.delete(data); fn?.(); };
    worker.onerror = () => { // it couldn't load: what waits goes on with ordinary timers
      worker = null;
      for (const [id, fn] of waiting) { waiting.delete(id); setTimeout(fn, 1000); }
    };
  } catch { worker = null; }
  return worker;
}

export function later(fn, ms) {
  const w = start();
  if (!w) return { timer: setTimeout(fn, ms) };
  const id = ++last;
  waiting.set(id, fn);
  w.postMessage({ id, ms: Math.max(0, ms) });
  return { id };
}

export function cancel(handle) {
  if (!handle) return;
  if (handle.timer) { clearTimeout(handle.timer); return; }
  if (waiting.delete(handle.id)) worker?.postMessage({ id: handle.id, ms: null });
}
