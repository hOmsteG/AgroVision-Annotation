'use strict';

function trackWorkTime(report) {
  const run = crypto.randomUUID();
  const elapsed = new Map();
  const listeners = new AbortController();
  const options = { signal: listeners.signal, passive: true, capture: true };
  let scene, lastInput = 0, lastTick = performance.now(), total = 0, reported = 0;

  function sample() {
    const now = performance.now();
    const duration = Math.floor(now - lastTick);
    if (scene && duration > 0 && duration <= 2000 && now - lastInput < 60_000 &&
      document.visibilityState === 'visible' && document.hasFocus()) {
      elapsed.set(scene, (elapsed.get(scene) || 0) + duration);
      total += duration;
    }
    lastTick = now;
  }

  async function flush() {
    sample();
    const snapshot = total;
    if (snapshot === reported) return;
    await report({ run, frames: Array.from(elapsed, ([id, ms]) => ({ id, ms })) });
    reported = Math.max(reported, snapshot);
  }

  function watch(surface) {
    const touch = () => { lastInput = performance.now(); };
    for (const event of ['pointerdown', 'pointermove', 'keydown', 'wheel']) surface.addEventListener(event, touch, options);
  }

  const clock = setInterval(sample, 1000);
  const heartbeat = setInterval(() => void flush().catch(() => {}), 10_000);
  document.addEventListener('visibilitychange', sample, options);
  window.addEventListener('pagehide', () => void flush().catch(() => {}), options);
  watch(document);
  return {
    watch, flush,
    select(id) {
      sample();
      scene = id;
      lastInput = performance.now();
    },
    stop() {
      listeners.abort();
      clearInterval(clock);
      clearInterval(heartbeat);
    }
  };
}
