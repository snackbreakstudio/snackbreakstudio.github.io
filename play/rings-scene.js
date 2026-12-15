// The ring drop toy: a browser port of the ringdrop format (visuals/formats/ringdrop.mjs). A flat disc made of
// concentric rings of small balls falls onto a round pad. On the first impact every ring lands at once. After that
// each ring bounces at its own fixed rate, like a pendulum wave: the slowest ring makes n0 bounces per cycle, the
// next one n0 + 1, and so on. The rings drift apart into cones and layers and all land together again exactly one
// cycle after the first impact; then the disc rises back to where it started, so it can loop. Each ring is one note
// of a pentatonic scale (low on the outside) and plays it when it lands.
// The motion is a pure function of time (no physics steps), so any frame rate shows the same thing.
import { makeCanvas } from './view.js';

const TAU = Math.PI * 2;
export const SCALES = {
  'major pentatonic': [0, 2, 4, 7, 9],
  'minor pentatonic': [0, 3, 5, 7, 10],
  'suspended pentatonic': [0, 2, 5, 7, 10],
};
// ring colours: hue of the outermost ring -> hue of the innermost ring
export const PALETTES = [[330, 205], [48, -40], [170, 295], [290, 400], [205, 335], [15, -140], [150, 40]];
export const hsl = (h, s = 90, l = 60, a = 1) => `hsla(${((h % 360) + 360) % 360},${s}%,${l}%,${a})`;
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- the timeline (pure functions of t), as the video ----------
function timeline({ nRings, n0, cycle, fastIn, hMax, h0 }) {
  const bounces = Array.from({ length: nRings }, (_, k) => n0 + (fastIn ? nRings - 1 - k : k));
  const tMax = cycle / n0; // the slowest ring's period
  const g = (8 * hMax) / (tMax * tMax); // so the slowest ring peaks at hMax
  const period = bounces.map((b) => cycle / b);
  const apex = period.map((T) => (g * T * T) / 8);
  const fall = Math.sqrt((2 * h0) / g);
  const tHold = 0.6;
  const tImp = tHold + fall;
  const tAlign = tImp + cycle;
  const rest = 0.35;
  const tTop = tAlign + rest + fall;
  const seconds = tTop + 0.2;
  const v0 = g * fall;
  const state = (k, t, out) => {
    if (t < tHold) { out[0] = h0; out[1] = 0; return out; }
    if (t < tImp) { const u = t - tHold; out[0] = Math.max(0, h0 - 0.5 * g * u * u); out[1] = -g * u; return out; }
    if (t <= tAlign) {
      const T = period[k];
      const p = (t - tImp) % T;
      out[0] = 0.5 * g * p * (T - p); out[1] = g * (T / 2 - p); return out;
    }
    if (t < tAlign + rest) { out[0] = 0; out[1] = 0; return out; }
    const u = Math.min(t - tAlign - rest, fall);
    out[0] = Math.min(h0, v0 * u - 0.5 * g * u * u); out[1] = u < fall ? v0 - g * u : 0;
    return out;
  };
  const lastLanding = (k, t) => {
    if (t < tImp) return -1;
    if (t >= tAlign) return tAlign;
    const T = period[k];
    return tImp + Math.floor((t - tImp) / T + 1e-9) * T;
  };
  return { bounces, period, apex, g, fall, tHold, tImp, tAlign, tTop, seconds, state, lastLanding };
}

// camera behind and above the target, looking down by `tilt`; returns [screenX, screenY, pixelsPerUnit, depth]
function camera({ tiltDeg, dist, focal, ty, cx, cy }) {
  const th = (tiltDeg * Math.PI) / 180;
  const sn = Math.sin(th);
  const cs = Math.cos(th);
  const Cy = ty + dist * sn;
  const Cz = -dist * cs;
  const out = [0, 0, 0, 0];
  return (x, y, z, o = out) => {
    const dy = y - Cy;
    const dz = z - Cz;
    const zc = -dy * sn + dz * cs;
    const yc = dy * cs + dz * sn;
    const s = focal / zc;
    o[0] = cx + x * s; o[1] = cy - yc * s; o[2] = s; o[3] = zc;
    return o;
  };
}

function sphereSprite(hue, sat, light, size) {
  const c = makeCanvas(size, size);
  const g = c.getContext('2d');
  const r = size / 2;
  const gr = g.createRadialGradient(r * 0.68, r * 0.6, r * 0.05, r, r, r);
  gr.addColorStop(0, hsl(hue, sat, Math.min(97, light + 30)));
  gr.addColorStop(0.35, hsl(hue, sat, light));
  gr.addColorStop(0.85, hsl(hue, sat - 5, light * 0.55));
  gr.addColorStop(1, hsl(hue, sat - 10, light * 0.4));
  g.fillStyle = gr;
  g.beginPath(); g.arc(r, r, r - 0.5, 0, TAU); g.fill();
  return c;
}

// o: { nRings, n0, cycle, fastIn, scaleName, sound ('marimba' | 'pluck' | 'mixed'), palette, root, seed }
export function makeRingScene(o) {
  const nRings = o.nRings;
  const n0 = o.n0;
  const cycle = o.cycle;
  const fastIn = o.fastIn !== false;
  const scale = SCALES[o.scaleName] || SCALES['major pentatonic'];
  const sound = o.sound || 'marimba';
  const root = o.root ?? 50;
  const rng = mulberry32(o.seed || 1);
  const [hueOut, hueIn] = PALETTES[o.palette || 0];
  const hue0 = hueOut;
  const span = hueIn - hueOut;
  const tilt = 32;
  const spin = 0.08 * (rng() < 0.5 ? 1 : -1);

  // ---------- geometry (world units: outer ring radius = 1) ----------
  const rIn = 0.13;
  const gap = (1 - rIn) / (nRings - 1);
  const ballR = Math.min(gap * 0.36, 0.036); // with few rings, keep the balls small and use more of them
  const h0 = 1.05;
  const hMax = fastIn ? h0 : 1.45;
  const padR = 1 + Math.min(gap, 0.09) * 1.6;
  const padTh = 0.07;
  const rings = [];
  for (let k = 0; k < nRings; k++) {
    const r = rIn + gap * k;
    const j = nRings - 1 - k; // 0 = outermost = lowest note
    const midi = root + scale[j % scale.length] + 12 * Math.floor(j / scale.length);
    const hue = hue0 + (span * j) / Math.max(1, nRings - 1);
    rings.push({ r, midi, hue, off: rng() * TAU });
  }
  const tl = timeline({ nRings, n0, cycle, fastIn, hMax, h0 });

  // balls along each ring; density < 1 spaces them further apart (fewer balls on slow devices)
  let nb = 0;
  let bx = null; let bz = null; let bring = null; let keys = null; let sx; let sy; let sr; let sst;
  let totalBalls = 0;
  const buildBalls = (density) => {
    const spacing = (ballR * 2.55) / density;
    nb = 0;
    for (const rg of rings) { rg.count = Math.max(6, Math.round((TAU * rg.r) / spacing)); nb += rg.count; }
    bx = new Float32Array(nb); bz = new Float32Array(nb); bring = new Uint16Array(nb);
    keys = new Float64Array(nb); sx = new Float32Array(nb); sy = new Float32Array(nb); sr = new Float32Array(nb); sst = new Float32Array(nb);
    let n = 0;
    rings.forEach((rg, k) => {
      for (let j = 0; j < rg.count; j++) {
        const a = rg.off + (TAU * j) / rg.count;
        bx[n] = Math.cos(a) * rg.r; bz[n] = Math.sin(a) * rg.r; bring[n] = k; n++;
      }
    });
    if (density === 1) totalBalls = nb;
  };
  buildBalls(1);

  // ---------- sound: one note per ring landing (as the video) ----------
  const events = [];
  const hits = [];
  for (let k = 0; k < nRings; k++) for (let m = 0; m <= tl.bounces[k]; m++) hits.push({ k, t: tl.tImp + m * tl.period[k] });
  hits.sort((a, b) => a.t - b.t);
  const tMaxPeriod = cycle / n0;
  // when many notes ring at once, cut each one short so phones are not asked for hundreds of voices
  const perSec = hits.length / cycle;
  const noteLen = Math.max(0.35, Math.min(3, 45 / perSec));
  for (let a = 0; a < hits.length;) {
    let b = a;
    while (b < hits.length && hits[b].t - hits[a].t < 0.003) b++;
    const size = b - a;
    const t0 = hits[a].t;
    const accent = size < nRings ? 1 : Math.abs(t0 - tl.tAlign) < 0.01 ? 2.6 : 1;
    const share = accent / Math.sqrt(size);
    for (let q = a; q < b; q++) {
      const { k } = hits[q];
      const j = nRings - 1 - k;
      const vel = 0.36 * (0.7 + 0.3 * (tl.period[k] / tMaxPeriod)) * share;
      const must = size === nRings;
      if (accent > 1) events.push({ t: t0, midi: rings[k].midi + 12, vel: vel * 0.5, voice: 'bell', pan: (j % 2 ? -1 : 1) * 0.4, must });
      const voice = sound === 'mixed' ? (j >= nRings / 2 ? 'bell' : 'pluck') : sound;
      events.push({ t: t0, midi: rings[k].midi, vel: voice === 'bell' ? vel * 0.8 : vel, voice, pan: (j % 2 ? 1 : -1) * (0.15 + 0.35 * (j / nRings)), len: must ? 0 : noteLen, must });
    }
    a = b;
  }
  events.push({ t: tl.tHold, midi: root + 24, vel: 0.35, voice: 'tick', must: true });
  events.push({ t: tl.tImp, midi: root - 12, vel: 0.4, voice: 'boom', must: true });
  events.push({ t: tl.tAlign, midi: root - 12, vel: 1, voice: 'boom', must: true });
  events.push({ t: tl.tAlign, midi: root - 24, vel: 0.45, voice: 'boom', must: true });
  events.push({ t: tl.tAlign - 0.05, midi: root, vel: 0.45, voice: 'pad', pan: -0.3, must: true });
  events.push({ t: tl.tAlign - 0.05, midi: root + 19, vel: 0.3, voice: 'pad', pan: 0.3, must: true });
  events.push({ t: tl.tAlign, midi: root + 36, vel: 0.3, voice: 'bell', pan: -0.2, must: true });
  events.push({ t: tl.tAlign + 0.12, midi: root + 36 + scale[3], vel: 0.22, voice: 'bell', pan: 0.2, must: true });

  // ---------- camera ----------
  const proj = camera({ tiltDeg: tilt, dist: 4.4, focal: 1820, ty: 0.42, cx: 540, cy: 960 });
  const p = [0, 0, 0, 0];
  const q = [0, 0, 0, 0];
  const SEG = 96;
  const COS = Float64Array.from({ length: SEG + 1 }, (_, s) => Math.cos((TAU * s) / SEG));
  const SIN = Float64Array.from({ length: SEG + 1 }, (_, s) => Math.sin((TAU * s) / SEG));
  const circle = (ctx, r, y) => {
    ctx.beginPath();
    for (let s = 0; s <= SEG; s++) {
      proj(COS[s] * r, y, SIN[s] * r, p);
      if (s) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]);
    }
    ctx.closePath();
  };

  // design-space box around everything that moves: the pad and every ring at its highest point
  const box = (() => {
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    const add = (x, y, z, rr = 0) => { proj(x, y, z, p); const e = rr * p[2]; x0 = Math.min(x0, p[0] - e); x1 = Math.max(x1, p[0] + e); y0 = Math.min(y0, p[1] - e); y1 = Math.max(y1, p[1] + e); };
    for (let s = 0; s < SEG; s += 4) {
      add(COS[s] * padR, 0, SIN[s] * padR);
      add(COS[s] * padR, -padTh, SIN[s] * padR);
      rings.forEach((rg, k) => add(COS[s] * rg.r, Math.max(h0, tl.apex[k]) + ballR, SIN[s] * rg.r, ballR));
    }
    const m = 0.04 * (x1 - x0);
    return { x: x0 - m, y: y0 - m, w: x1 - x0 + 2 * m, h: y1 - y0 + 2 * m };
  })();
  const bgHue = hue0 + span / 2 + 180;

  // ---------- the page's canvas ----------
  let V = null;
  let bg = null;
  let density = 1;
  const paintBg = () => {
    bg = makeCanvas(V.w, V.h);
    const c = bg.getContext('2d');
    const grd = c.createLinearGradient(0, 0, 0, V.h);
    grd.addColorStop(0, hsl(bgHue, 22, 7));
    grd.addColorStop(0.55, hsl(bgHue, 18, 11));
    grd.addColorStop(1, hsl(bgHue, 22, 4));
    c.fillStyle = grd; c.fillRect(0, 0, V.w, V.h);
    c.setTransform(V.s, 0, 0, V.s, V.ox, V.oy);
    proj(0, 0, 0, p);
    const px = p[0];
    const py = p[1];
    c.save();
    c.translate(px, py); c.scale(1, 0.55);
    const pool = c.createRadialGradient(0, 0, 100, 0, 0, 900);
    pool.addColorStop(0, hsl(bgHue, 25, 22, 0.55)); pool.addColorStop(1, hsl(bgHue, 25, 10, 0));
    c.fillStyle = pool; c.beginPath(); c.arc(0, 0, 900, 0, TAU); c.fill();
    c.restore();
    c.fillStyle = hsl(bgHue, 12, 9);
    circle(c, padR, -padTh); c.fill();
    for (let s = 0; s < SEG; s++) { // side band of the pad, front half
      const a0 = (TAU * s) / SEG;
      const a1 = (TAU * (s + 1)) / SEG;
      if (Math.sin((a0 + a1) / 2) > 0.05) continue;
      c.beginPath();
      [[a0, 0], [a1, 0], [a1, -padTh], [a0, -padTh]].forEach(([a, y], k) => { proj(Math.cos(a) * padR, y, Math.sin(a) * padR, p); if (k) c.lineTo(p[0], p[1]); else c.moveTo(p[0], p[1]); });
      c.closePath();
      c.fillStyle = hsl(bgHue, 14, 10 + 8 * Math.max(0, -Math.cos((a0 + a1) / 2 + 0.6)));
      c.fill();
    }
    proj(0, 0, 0, p);
    const top = c.createRadialGradient(p[0], p[1] - 40, 20, p[0], p[1], 560);
    top.addColorStop(0, hsl(bgHue, 14, 20));
    top.addColorStop(1, hsl(bgHue, 16, 11));
    c.fillStyle = top; circle(c, padR, 0); c.fill();
    c.strokeStyle = hsl(bgHue, 20, 32, 0.9); c.lineWidth = 2.5; circle(c, padR, 0); c.stroke();
    c.lineWidth = 1.5; // a faint groove where each ring lands
    for (const rg of rings) { c.strokeStyle = hsl(rg.hue, 60, 55, 0.13); circle(c, rg.r, 0); c.stroke(); }
  };
  const makeSprites = () => {
    // sprite size: the largest ball on screen in device pixels, a little over
    proj(0, Math.max(h0, ...tl.apex), -1, p);
    const near = Math.max(p[2], proj(0, 0, -1, q)[2]);
    const size = Math.max(8, Math.min(96, Math.ceil(2 * ballR * near * V.s * 1.15)));
    for (const rg of rings) {
      rg.sprites = [sphereSprite(rg.hue, 82, 44, size), sphereSprite(rg.hue, 86, 52, size), sphereSprite(rg.hue, 90, 60, size)];
      rg.lit = sphereSprite(rg.hue, 100, 78, size);
    }
  };

  const hs = [0, 0];
  const ys = new Float64Array(nRings);
  const vys = new Float64Array(nRings);
  const litAmt = new Float32Array(nRings);

  return {
    tl, events, box, totalBalls, nRings, cycle,
    get balls() { return nb; },
    colours: [hsl(rings[nRings - 1].hue, 90, 62), hsl(rings[0].hue, 90, 62)],

    // view: { w, h } device pixels and the fit { s, ox, oy }
    setView(view) { V = view; paintBg(); makeSprites(); },

    // fewer balls per ring; false when already at the lowest
    lowerDetail() {
      if (density <= 0.5) return false;
      density = Math.max(0.5, density * 0.75);
      buildBalls(density);
      return true;
    },

    draw(ctx, t) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      ctx.drawImage(bg, 0, 0);
      ctx.setTransform(V.s, 0, 0, V.s, V.ox, V.oy);
      const sinceAlign = t - tl.tAlign;
      for (let k = 0; k < nRings; k++) { tl.state(k, t, hs); ys[k] = hs[0]; vys[k] = hs[1]; }
      // soft shadows under each ring: a higher ring casts a smaller, fainter one
      for (let k = 0; k < nRings; k++) {
        const hn = Math.min(1, ys[k] / hMax);
        proj(rings[k].r, 0, 0, q);
        const px = ballR * 2 * q[2];
        circle(ctx, rings[k].r, 0.002);
        ctx.strokeStyle = `rgba(0,0,0,${0.16 + 0.22 * (1 - hn) ** 1.5})`;
        ctx.lineWidth = px * (1.7 - 1.0 * hn);
        ctx.stroke();
        ctx.strokeStyle = `rgba(0,0,0,${0.12 + 0.3 * (1 - hn) ** 2})`;
        ctx.lineWidth = px * (0.9 - 0.55 * hn);
        ctx.stroke();
      }
      // pad glow where a ring has just landed
      ctx.globalCompositeOperation = 'lighter';
      for (let k = 0; k < nRings; k++) {
        const l0 = tl.lastLanding(k, t);
        litAmt[k] = l0 < 0 ? 0 : Math.exp(-(t - l0) / 0.12);
        if (l0 < 0) continue;
        const age = t - l0;
        const big = l0 === tl.tImp || l0 === tl.tAlign ? 1.6 : 1;
        const glow = Math.exp(-age / (0.22 * big));
        if (glow < 0.02) continue;
        proj(rings[k].r, 0, 0, q);
        const px = ballR * 2 * q[2];
        circle(ctx, rings[k].r, 0.003);
        ctx.strokeStyle = hsl(rings[k].hue, 95, 55, 0.35 * glow);
        ctx.lineWidth = px * 2.6 * (1 + age * 1.5);
        ctx.stroke();
        ctx.strokeStyle = hsl(rings[k].hue, 100, 70, 0.9 * glow);
        ctx.lineWidth = px * 0.9;
        ctx.stroke();
      }
      // a wave that runs out across the floor on the first impact and on the realignment
      for (const t0 of [tl.tImp, tl.tAlign]) {
        const age = t - t0;
        if (age < 0 || age > 1.2) continue;
        circle(ctx, padR + age * 1.4, 0);
        ctx.strokeStyle = `rgba(255,255,255,${0.35 * (1 - age / 1.2) * (t0 === tl.tAlign ? 1.6 : 0.8)})`;
        ctx.lineWidth = 5;
        ctx.stroke();
      }
      ctx.globalCompositeOperation = 'source-over';
      // balls, back to front: depth and index packed into one number so a plain numeric sort orders them
      const rot = spin * t;
      const cr = Math.cos(rot);
      const sr_ = Math.sin(rot);
      for (let i = 0; i < nb; i++) {
        const k = bring[i];
        const x = bx[i] * cr - bz[i] * sr_;
        const z = bx[i] * sr_ + bz[i] * cr;
        const y = ys[k] + ballR;
        proj(x, y, z, q);
        sx[i] = q[0]; sy[i] = q[1]; sr[i] = ballR * q[2];
        keys[i] = Math.round(q[3] * 1e5) * 8192 + i;
        const y2 = proj(x, y - vys[k] / 160, z, p)[1]; // short shutter
        sst[i] = y2 - q[1];
      }
      keys.sort();
      proj(0, 0, -1, q); const zNear = q[3];
      proj(0, 0, 1, q); const zFar = q[3];
      for (let n = nb - 1; n >= 0; n--) {
        const key = keys[n];
        const i = key % 8192;
        const depth = ((key - i) / 8192 / 1e5 - zNear) / (zFar - zNear);
        const k = bring[i];
        const rg = rings[k];
        const img = litAmt[k] > 0.35 ? rg.lit : rg.sprites[depth > 0.66 ? 0 : depth > 0.33 ? 1 : 2];
        const r = sr[i];
        const st = sst[i];
        if (Math.abs(st) > 1.5) ctx.drawImage(img, sx[i] - r, sy[i] - r + Math.min(0, st), 2 * r, 2 * r + Math.abs(st));
        else ctx.drawImage(img, sx[i] - r, sy[i] - r, 2 * r, 2 * r);
      }
      // flash on the realignment
      if (sinceAlign >= 0 && sinceAlign < 0.7) {
        const f = (1 - sinceAlign / 0.7) ** 2;
        proj(0, 0, 0, q);
        ctx.globalCompositeOperation = 'lighter';
        ctx.save();
        ctx.translate(q[0], q[1]); ctx.scale(1, 0.6);
        const bloom = ctx.createRadialGradient(0, 0, 0, 0, 0, 760);
        bloom.addColorStop(0, hsl(hue0 + span / 2, 80, 75, 0.55 * f));
        bloom.addColorStop(0.5, hsl(hue0 + span / 2, 80, 60, 0.25 * f));
        bloom.addColorStop(1, hsl(hue0 + span / 2, 80, 50, 0));
        ctx.fillStyle = bloom; ctx.fillRect(-1600, -2600, 3200, 5200);
        ctx.restore();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = `rgba(255,255,255,${0.08 * f})`; ctx.fillRect(0, 0, V.w, V.h);
        ctx.globalCompositeOperation = 'source-over';
      }
    },

    // countdown and progress bar along the top of the canvas (CSS pixels times dpr)
    hud(ctx, t, dpr, cssW) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      const aligned = t >= tl.tAlign;
      const left = Math.max(0, cycle - Math.max(0, t - tl.tImp));
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (!aligned || t >= tl.seconds - 0.25) {
        ctx.font = `700 17px ${FONT}`;
        ctx.fillStyle = 'rgba(255,255,255,.9)';
        ctx.fillText(`${(t >= tl.seconds - 0.25 ? cycle : left).toFixed(1)} s`, cssW / 2, 20);
      } else {
        const a = Math.min(1, (t - tl.tAlign) * 4);
        ctx.font = `800 ${Math.round(17 + 4 * (1 - a))}px ${FONT}`;
        ctx.fillStyle = hsl(hue0 + span / 2, 95, 72);
        ctx.fillText('Together again', cssW / 2, 20);
      }
      const bw = Math.min(300, cssW * 0.6);
      const x0 = (cssW - bw) / 2;
      const x1 = x0 + bw;
      const y = 42;
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(255,255,255,.16)'; ctx.lineWidth = 5;
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.35)';
      for (const f of [1 / 3, 1 / 2, 2 / 3]) { const x = x0 + bw * f; ctx.beginPath(); ctx.moveTo(x, y - 6); ctx.lineTo(x, y + 6); ctx.stroke(); }
      const prog = t >= tl.seconds - 0.25 ? 0 : Math.max(0, Math.min(1, (t - tl.tImp) / cycle));
      if (prog > 0) {
        const grd = ctx.createLinearGradient(x0, 0, x1, 0);
        grd.addColorStop(0, hsl(rings[nRings - 1].hue, 90, 62));
        grd.addColorStop(1, hsl(rings[0].hue, 90, 62));
        ctx.strokeStyle = grd; ctx.lineWidth = 5;
        const xe = x0 + bw * prog;
        ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(Math.max(x0 + 0.1, xe), y); ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(xe, y, aligned ? 5.5 : 4, 0, TAU); ctx.fill();
      }
    },
  };
}
