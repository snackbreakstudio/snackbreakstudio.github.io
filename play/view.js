// Canvas helpers shared by the toys: sharp drawing on high-DPI screens, following the canvas size through resizes and
// rotations, a frame loop that pauses in background tabs, and a watcher that asks for less detail when frames are slow.

export const makeCanvas = (w, h) => {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
};

// Keeps canvas.width/height equal to its CSS size times the device pixel ratio (capped at maxDpr) and calls
// onResize(view) whenever that changes. view.w / view.h are device pixels, view.cssW / view.cssH CSS pixels.
export function makeView(canvas, { maxDpr = 2, onResize } = {}) {
  const v = { canvas, ctx: canvas.getContext('2d', { alpha: false }), w: 0, h: 0, cssW: 0, cssH: 0, dpr: 1, maxDpr };
  const measure = (force = false) => {
    const r = canvas.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const dpr = Math.min(v.maxDpr, window.devicePixelRatio || 1);
    const w = Math.round(r.width * dpr);
    const h = Math.round(r.height * dpr);
    if (!force && w === v.w && h === v.h) return;
    canvas.width = w;
    canvas.height = h;
    Object.assign(v, { w, h, cssW: r.width, cssH: r.height, dpr });
    if (onResize) onResize(v);
  };
  v.measure = measure;
  v.setMaxDpr = (d) => { v.maxDpr = d; measure(true); };
  if (window.ResizeObserver) new ResizeObserver(() => measure()).observe(canvas);
  window.addEventListener('resize', () => measure());
  window.addEventListener('orientationchange', () => setTimeout(() => measure(), 250));
  measure(true);
  return v;
}

// The transform that fits the design-space box [x0, x0+bw] x [y0, y0+bh] into an area of the canvas (device
// pixels), centred: device = design * s + (ox, oy).
export function fitBox(area, box) {
  const s = Math.min(area.w / box.w, area.h / box.h);
  return { s, ox: area.x + (area.w - box.w * s) / 2 - box.x * s, oy: area.y + (area.h - box.h * s) / 2 - box.y * s };
}

// requestAnimationFrame loop; step(dt) gets the seconds since the last frame (at most 1/20 s, so a stall does not
// make the animation jump). Stops in background tabs and picks up where it was.
export function frameLoop(step) {
  let id = 0;
  let last = 0;
  let on = false;
  let work = 0; // milliseconds the last step took
  const tick = (now) => {
    id = requestAnimationFrame(tick);
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
    last = now;
    const a = performance.now();
    step(dt, now);
    work = performance.now() - a;
  };
  const run = () => { if (on && !id && !document.hidden) { last = 0; id = requestAnimationFrame(tick); } };
  const halt = () => { if (id) cancelAnimationFrame(id); id = 0; };
  document.addEventListener('visibilitychange', () => (document.hidden ? halt() : run()));
  return {
    start() { on = true; run(); },
    stop() { on = false; halt(); },
    get running() { return on; },
    get work() { return work; },
  };
}

// Watches frame intervals. When frames stay slower than `slowMs` (below about 48 fps) for about a second and the
// page's own drawing is part of the reason (it takes over `workMs`, or frames are very slow), it calls onSlow(); the
// page then lowers the detail one step. A phone that simply runs at 30 fps to save power is left alone.
export class FrameWatch {
  constructor(onSlow, { slowMs = 21, workMs = 6, settle = 1.5 } = {}) {
    this.onSlow = onSlow;
    this.slowMs = slowMs;
    this.workMs = workMs;
    this.settle = settle;
    this.reset();
  }

  reset() { this.avg = 16.7; this.work = 0; this.slowFor = 0; this.wait = this.settle; }

  frame(dt, workMs = 0) {
    this.avg += (dt * 1000 - this.avg) * 0.1;
    this.work += (workMs - this.work) * 0.1;
    if (this.wait > 0) { this.wait -= dt; return; }
    const slow = this.avg > this.slowMs && (this.work > this.workMs || this.avg > 40);
    if (slow) this.slowFor += dt; else this.slowFor = 0;
    if (this.slowFor > 1) {
      this.slowFor = 0;
      this.wait = 3;
      this.onSlow();
    }
  }
}

// Save a canvas as a PNG: the share sheet on phones (which offers "Save image"), a download elsewhere.
export async function saveCanvas(canvas, filename) {
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
  if (!blob) return false;
  const file = typeof File === 'function' ? new File([blob], filename, { type: 'image/png' }) : null;
  const touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  if (touch && file && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; } catch (e) { if (e && e.name === 'AbortError') return true; }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return true;
}
