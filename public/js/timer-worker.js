// Timers for work that goes on while the window is minimised (js/background-timer.js): a page's own
// timers are slowed to one a minute then, a worker's aren't.
const running = new Map();
self.onmessage = ({ data: { id, ms } }) => {
  clearTimeout(running.get(id));
  running.delete(id);
  if (ms != null) running.set(id, setTimeout(() => { running.delete(id); self.postMessage(id); }, ms));
};
