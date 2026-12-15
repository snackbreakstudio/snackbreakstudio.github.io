// The soap toy: a browser port of the pixelcut format (visuals/formats/pixelcut.mjs), with the same camera, timing,
// knife, flakes and sound events as the videos. A square bar of soap is cut round by round; each round cuts every
// piece in half both ways, so the grid goes 1x1, 2x2 ... 64x64: 126 cuts and 4,096 pieces. Every piece has the
// average colour of the picture over its square (in linear light), so the picture sharpens with each round. At the
// end the mosaic moves aside and the original is shown next to it.
// Changes for the browser: the video fills every face of every piece separately (up to 12,000 fills a frame). Here
// the tops of all pieces are painted into one texture per frame, built row by row from the column and row layout,
// and the gaps between pieces show the colour of the side face you would see down the gap. Only the outer side faces
// are drawn as faces. Flakes are stepped at a fixed 60 Hz whatever the screen's frame rate.
import { makeCanvas, fitBox } from './view.js';

export const GRID = 64;
export const PIC = 512;
const ROUNDS = 6; // 2^6 = 64
const CX = 510; // design space is the video frame, 1080 x 1920
const TOP_Y = 628;
const YAW = (15 * Math.PI) / 180;
const PITCH = (57 * Math.PI) / 180;
const CA = Math.cos(YAW);
const SA = Math.sin(YAW);
const SP = Math.sin(PITCH);
const CP = Math.cos(PITCH);
const EX = [CA, SA * SP]; // screen step per world unit along x (right)
const EY = [SA, -CA * SP]; // ...along y (away from the camera)
const EZ = [0, -CP]; // ...along z (up)
const CELL = 9.8;
const L = GRID * CELL; // the uncut bar
const T = 136; // soap thickness
const GAP = [0, 22, 13, 7, 4, 2.4, 1.4];
const PERIOD = [0.85, 0.5, 0.3, 0.17, 0.1, 0.055];
const CLEAR = [55, 45, 34, 24, 15, 10];
const TURN = [0.5, 0.45, 0.4, 0.34, 0.3, 0.3];
const INTRO = 0.8;
const PAUSE = 0.25;
const LB = 900;
const HB = 230;
const HANDLE = 600;
const G = 2400;
const DT = 1 / 60;
const TAU = Math.PI * 2;
const INK = '#2c2833';
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, f) => a + (b - a) * f;
const smooth = (k) => { const x = clamp(k, 0, 1); return x * x * (3 - 2 * x); };
const easeIO = (k) => (1 - Math.cos(Math.PI * clamp(k, 0, 1))) / 2;
const backOut = (k) => { const x = clamp(k, 0, 1) - 1; return 1 + 2.2 * x * x * x + 1.2 * x * x; };
export const fmt = (n) => n.toLocaleString('en-US');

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
const rngFor = (seed, salt) => { let x = (seed * 0x9e3779b1 + salt * 0x85ebca6b) | 0; x = Math.imul(x ^ (x >>> 16), 0x7feb352d); x = Math.imul(x ^ (x >>> 15), 0x846ca68b); return mulberry32((x ^ (x >>> 16)) >>> 0); };

const A_END = (L + (GRID - 1) * GAP[ROUNDS]) / 2;
const OX = CX;
const OY = TOP_Y + A_END * (SA + CA) * SP + T * CP;
const proj = (x, y, z) => [OX + x * EX[0] + y * EY[0], OY + x * EX[1] + y * EY[1] + z * EZ[1]];

// The part of the video frame the page shows: the bar, the knife above it and the reveal.
export const BOX = { x: 40, y: 425, w: 940, h: 1030 };

// Sample pictures: pets from our game Purrsonnel (code-drawn SVG, written out from game-purrsonnel/src/pets.js).
export const SAMPLES = [
  { file: 'samples/fox.svg', label: 'The fox from Purrsonnel', sub: 'Works in Sales', bg: '#d3e2ef' },
  { file: 'samples/owl.svg', label: 'The owl from Purrsonnel', sub: 'Works in Accounting', bg: '#cde9e6' },
  { file: 'samples/raccoon.svg', label: 'The raccoon from Purrsonnel', sub: 'Works on the Cleaning Crew', bg: '#f3d3d8' },
  { file: 'samples/penguin.svg', label: 'The penguin from Purrsonnel', sub: 'Works in the IT Helpdesk', bg: '#f8d9b5' },
];

// The hiss clouds (see audio.js): grains a second and pitch band, as the hiss() calls in the video.
export const CLOUDS = {
  high: { rate: 1300, lo: 2000, hi: 8000, spread: 0.5, seed: 11, seconds: 0.6 },
  low: { rate: 450, lo: 280, hi: 1400, spread: 0.4, seed: 12, seconds: 0.6 },
  turn: { rate: 220, lo: 300, hi: 1200, spread: 0.4, seed: 13, seconds: 0.8 },
  intro: { rate: 260, lo: 220, hi: 900, spread: 0.3, seed: 14, seconds: 0.8 },
  land: { rate: 90, lo: 1400, hi: 4800, spread: 0.7, seed: 15, seconds: 2 },
};

// ---------- the picture ----------
const LIN = new Float64Array(256).map((_, i) => { const x = i / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
const SRGB = new Uint8Array(4097).map((_, i) => { const x = i / 4096; return Math.round(255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055)); });
const toSRGB = (v) => SRGB[Math.max(0, Math.min(4096, Math.round(v * 4096)))];
const toHex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));

// The picture: a centre-cropped square of any image (or a plain colour when source is null), averaged into a 64 x 64
// grid in linear light, with prefix sums so any rectangle of cells averages in four lookups.
export function makePicture(source, sw, sh, info = {}) {
  const cv = makeCanvas(PIC, PIC);
  const c = cv.getContext('2d', { willReadFrequently: true });
  c.fillStyle = info.fill || '#e9e4dc';
  c.fillRect(0, 0, PIC, PIC);
  if (source) {
    const s = Math.min(sw, sh);
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    c.drawImage(source, (sw - s) / 2, (sh - s) / 2, s, s, 0, 0, PIC, PIC);
  }
  const d = c.getImageData(0, 0, PIC, PIC).data;
  const k = PIC / GRID;
  const S = GRID + 1;
  const pre = new Float64Array(S * S * 3);
  for (let j = 0; j < GRID; j++) {
    for (let i = 0; i < GRID; i++) {
      let r = 0; let g = 0; let b = 0;
      for (let y = j * k; y < (j + 1) * k; y++) {
        for (let x = i * k; x < (i + 1) * k; x++) { const o = (y * PIC + x) * 4; r += LIN[d[o]]; g += LIN[d[o + 1]]; b += LIN[d[o + 2]]; }
      }
      const n = k * k;
      const o = ((j + 1) * S + (i + 1)) * 3;
      const a = (j * S + (i + 1)) * 3; const l = ((j + 1) * S + i) * 3; const al = (j * S + i) * 3;
      pre[o] = r / n + pre[a] + pre[l] - pre[al];
      pre[o + 1] = g / n + pre[a + 1] + pre[l + 1] - pre[al + 1];
      pre[o + 2] = b / n + pre[a + 2] + pre[l + 2] - pre[al + 2];
    }
  }
  // the picture's own background: the average of a 24 px band along its edges (as lib/pixelcut-picture.mjs)
  let bg = info.bg;
  if (!bg) {
    let r = 0; let g = 0; let b = 0; let n = 0;
    for (let y = 0; y < PIC; y += 2) {
      for (let x = 0; x < PIC; x += 2) {
        if (x >= 24 && x < PIC - 24 && y >= 24 && y < PIC - 24) continue;
        const o = (y * PIC + x) * 4;
        r += d[o]; g += d[o + 1]; b += d[o + 2]; n++;
      }
    }
    bg = toHex(r / n, g / n, b / n);
  }
  return { cv, pre, bg, label: info.label || '', sub: info.sub || '', plain: !source };
}

function rectAvg(pic, u0, v0, u1, v1, out) {
  const S = GRID + 1;
  const p = pic.pre;
  const n = (u1 - u0) * (v1 - v0);
  const a = (v1 * S + u1) * 3; const b = (v0 * S + u1) * 3; const c = (v1 * S + u0) * 3; const e = (v0 * S + u0) * 3;
  out[0] = (p[a] - p[b] - p[c] + p[e]) / n;
  out[1] = (p[a + 1] - p[b + 1] - p[c + 1] + p[e + 1]) / n;
  out[2] = (p[a + 2] - p[b + 2] - p[c + 2] + p[e + 2]) / n;
  return out;
}

// ---------- timing (as the video) ----------
function schedule() {
  const cuts = [];
  const rounds = [];
  const turns = [];
  let t = INTRO;
  for (let k = 1; k <= ROUNDS; k++) {
    const n = 2 ** (k - 1);
    const P = PERIOD[k - 1];
    const step = GRID / n;
    const zh = T + CLEAR[k - 1];
    const r = { k, n, t0: t, cuts: [] };
    for (const dir of ['v', 'h']) {
      if (dir === 'h') { turns.push({ t0: t, t1: t + TURN[k - 1], from: cuts[cuts.length - 1] }); t += TURN[k - 1]; }
      for (let i = 0; i < n; i++) {
        const c = { k, dir, i, n, P, zh, b: step / 2 + i * step, t0: t, tMove: t + 0.2 * P, tContact: t + (0.2 + 0.45 * 0.35) * P,
          tBottom: t + 0.65 * P, tUp: t + 0.7 * P, t1: t + P, fade: clamp(0.6 * P, 0.08, 0.35), open: clamp(0.5 * P, 0.07, 0.3) };
        if (i > 0) c.prev = cuts[cuts.length - 1];
        cuts.push(c);
        r.cuts.push(c);
        t += P;
      }
    }
    r.t1 = t;
    rounds.push(r);
    if (k < ROUNDS) { t += PAUSE; turns.push({ t0: t, t1: t + TURN[k], from: cuts[cuts.length - 1] }); t += TURN[k]; }
  }
  for (const tr of turns) tr.to = cuts[cuts.indexOf(tr.from) + 1];
  return { cuts, rounds, turns, tCutEnd: t };
}

function bladeZ(c, t) {
  if (t < c.tMove) return c.zh;
  if (t < c.tBottom) {
    const f = (t - c.tMove) / (c.tBottom - c.tMove);
    const a = 0.35;
    if (f < a) return c.zh - (c.zh - T) * (f / a) ** 2;
    const g = (f - a) / (1 - a);
    return T * (1 - (1 - (1 - g) ** 2) * 0.35 - g * 0.65);
  }
  if (t < c.tUp) return 0;
  return c.zh * easeIO((t - c.tUp) / (c.t1 - c.tUp));
}

// ---------- pieces drawn once per page ----------
function shadowSprite(r, alpha) {
  const S = 256;
  const m = 64;
  let a = new Float32Array(S * S);
  for (let y = m; y < S - m; y++) for (let x = m; x < S - m; x++) a[y * S + x] = 1;
  for (let pass = 0; pass < 6; pass++) {
    const b = new Float32Array(S * S);
    const horiz = pass % 2 === 0;
    for (let i = 0; i < S; i++) {
      let acc = 0;
      const at = (k) => (horiz ? a[i * S + k] : a[k * S + i]);
      for (let k = -r; k <= r; k++) if (k >= 0 && k < S) acc += at(k);
      for (let k = 0; k < S; k++) {
        if (horiz) b[i * S + k] = acc / (2 * r + 1); else b[k * S + i] = acc / (2 * r + 1);
        const add = k + r + 1;
        const sub = k - r;
        if (add < S) acc += at(add);
        if (sub >= 0) acc -= at(sub);
      }
    }
    a = b;
  }
  const cv = makeCanvas(S, S);
  const c = cv.getContext('2d');
  const img = c.createImageData(S, S);
  for (let i = 0; i < S * S; i++) { img.data[i * 4] = 45; img.data[i * 4 + 1] = 32; img.data[i * 4 + 2] = 50; img.data[i * 4 + 3] = Math.round(255 * alpha * a[i]); }
  c.putImageData(img, 0, 0);
  return { cv, S, m };
}

function bladeTexture() {
  const k = 1.5;
  const cv = makeCanvas(Math.round(LB * k), Math.round(HB * k));
  const c = cv.getContext('2d');
  c.scale(k, k);
  c.beginPath();
  if (c.roundRect) c.roundRect(0, 0, LB, HB, [4, 4, 22, 22]); else c.rect(0, 0, LB, HB);
  c.clip();
  const g = c.createLinearGradient(0, 0, 0, HB);
  g.addColorStop(0, '#7c858e'); g.addColorStop(0.07, '#aab3ba'); g.addColorStop(0.3, '#eaeff3'); g.addColorStop(0.5, '#c4cbd1');
  g.addColorStop(0.8, '#a3acb4'); g.addColorStop(0.855, '#8f98a0'); g.addColorStop(0.87, '#dce2e7'); g.addColorStop(0.97, '#f7f9fb'); g.addColorStop(1, '#9aa3ab');
  c.fillStyle = g; c.fillRect(0, 0, LB, HB);
  const r = mulberry32(4242);
  for (let i = 0; i < 300; i++) {
    c.fillStyle = r() < 0.5 ? `rgba(255,255,255,${0.04 + r() * 0.06})` : `rgba(60,70,80,${0.03 + r() * 0.05})`;
    c.fillRect(r() * LB - 40, r() * HB * 0.84, 40 + r() * 280, 0.9);
  }
  c.save(); c.transform(1, 0, -0.7, 1, 0, 0);
  const rg = c.createLinearGradient(LB * 0.3, 0, LB * 0.5, 0);
  rg.addColorStop(0, 'rgba(255,255,255,0)'); rg.addColorStop(0.5, 'rgba(255,255,255,0.32)'); rg.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = rg; c.fillRect(0, 0, LB * 2, HB);
  c.restore();
  c.strokeStyle = 'rgba(70,78,86,0.75)'; c.lineWidth = 2.5;
  c.beginPath();
  if (c.roundRect) c.roundRect(1, 1, LB - 2, HB - 2, [4, 4, 22, 22]); else c.rect(1, 1, LB - 2, HB - 2);
  c.stroke();
  return cv;
}

let SPRITES = null;
const sprites = () => SPRITES || (SPRITES = { shSoft: shadowSprite(7, 0.36), shTight: shadowSprite(2, 0.42), blade: bladeTexture() });

const TABLES = [
  { name: 'oat', c: '#ebe3d6', rgb: [235, 227, 214] },
  { name: 'sage', c: '#dde5d9', rgb: [221, 229, 217] },
  { name: 'mist', c: '#dce3ec', rgb: [220, 227, 236] },
  { name: 'blush', c: '#efdedb', rgb: [239, 222, 219] },
  { name: 'lilac', c: '#e5dfee', rgb: [229, 223, 238] },
];
const HANDLES = [['#b98a5a', '#dcb487', '#7a5534'], ['#9c6b45', '#c79a70', '#5f3e25'], ['#c9a274', '#e7c99f', '#8a6640']];

// table colour, a soft light pool and a fine speckle, for a canvas of w x h device pixels under fit f
function paintBackdrop(c, w, h, f, table, rng) {
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.fillStyle = table;
  c.fillRect(0, 0, w, h);
  c.setTransform(f.s, 0, 0, f.s, f.ox, f.oy);
  const g = c.createRadialGradient(CX, 860, 60, CX, 900, 1350);
  g.addColorStop(0, 'rgba(255,255,255,0.45)'); g.addColorStop(0.5, 'rgba(255,255,255,0.1)'); g.addColorStop(1, 'rgba(60,45,60,0.2)');
  c.fillStyle = g;
  c.fillRect(-f.ox / f.s, -f.oy / f.s, w / f.s, h / f.s);
  c.setTransform(1, 0, 0, 1, 0, 0);
  const dot = Math.max(1, 1.6 * f.s);
  const n = Math.round((w * h) / (130 * Math.max(1, f.s * f.s)));
  for (let i = 0; i < n; i++) {
    c.fillStyle = rng() < 0.5 ? 'rgba(255,255,255,0.06)' : 'rgba(40,30,40,0.035)';
    c.fillRect(rng() * w, rng() * h, dot, dot);
  }
}

// packed RGBA (little-endian) and a blend of two packed colours
const B8 = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0);
const pack = (r, g, b) => (0xff000000 | (B8(b) << 16) | (B8(g) << 8) | B8(r));
const mix = (a, b, w) => {
  const iw = 1 - w;
  return 0xff000000 | ((((a >>> 16) & 255) * iw + ((b >>> 16) & 255) * w + 0.5) << 16)
    | ((((a >>> 8) & 255) * iw + ((b >>> 8) & 255) * w + 0.5) << 8) | (((a & 255) * iw + (b & 255) * w + 0.5) | 0);
};

// For texels covering [start, start + n*d): the piece each texel's centre falls in (its slot runs up to the next
// piece, so the gap after a piece is in its slot), how much of the texel is gap, which piece's side face shows down
// that gap, and whether the texel is in the light or shaded bevel band along the piece's edge.
// x axis (upper = false): the gap shows the right face of the left piece; the shaded band is the right edge.
// y axis, front to back (upper = true): the gap shows the front face of the piece behind; the shaded band is the front.
function classify(np, lo, hi, start, d, n, upper, bw, P, GW, GO, B) {
  let i = 0;
  for (let p = 0; p < n; p++) {
    const a = start + p * d;
    const b = a + d;
    const c = a + d * 0.5;
    while (i < np - 1 && c >= lo[i + 1]) i++;
    let ga = 0;
    let gb = 0;
    if (i < np - 1) { const x0 = Math.max(a, hi[i]); const x1 = Math.min(b, lo[i + 1]); if (x1 > x0) ga = x1 - x0; }
    if (i > 0) { const x0 = Math.max(a, hi[i - 1]); const x1 = Math.min(b, lo[i]); if (x1 > x0) gb = x1 - x0; }
    P[p] = i;
    GW[p] = Math.min(1, (ga + gb) / d);
    GO[p] = ga === 0 && gb === 0 ? i : ga >= gb ? (upper ? i + 1 : i) : (upper ? i : i - 1);
    // 1 = light band, 2 = shaded band (the shaded one is drawn last in the video, so it wins at corners)
    if (upper) B[p] = c - lo[i] < bw ? 2 : hi[i] - c < bw ? 1 : 0;
    else B[p] = hi[i] - c < bw ? 2 : c - lo[i] < bw ? 1 : 0;
  }
}

// texture and scratch arrays for painting the tops at k texels per world unit
function makeTex(k) {
  const mw = Math.ceil(760 * k) + 2;
  const cv = makeCanvas(mw, mw);
  const c = cv.getContext('2d');
  const img = c.createImageData(mw, mw);
  const strip = () => { const s = makeCanvas(mw, 1); const sc = s.getContext('2d'); const si = sc.createImageData(mw, 1); return { s, sc, si, u: new Uint32Array(si.data.buffer) }; };
  return {
    k, mw, cv, c, img, u32: new Uint32Array(img.data.buffer), lines: new Uint32Array(4 * GRID * mw),
    colP: new Int16Array(mw), colGW: new Float32Array(mw), colGO: new Int16Array(mw), colB: new Uint8Array(mw),
    rowP: new Int16Array(mw), rowGW: new Float32Array(mw), rowGO: new Int16Array(mw), rowB: new Uint8Array(mw),
    front: strip(), right: strip(), tw: 2, th: 2,
  };
}

export function makeSoapScene(pic, seed = 1) {
  const SP_ = sprites();
  const rng = rngFor(seed, 1);
  const { cuts, rounds, turns, tCutEnd } = schedule();
  const lastCut = cuts[cuts.length - 1];
  const cutU = new Array(GRID + 1).fill(null);
  const cutV = new Array(GRID + 1).fill(null);
  for (const c of cuts) (c.dir === 'v' ? cutU : cutV)[c.b] = c;
  const totalCuts = cuts.length;

  // table colour: one of the two furthest from the picture's own background
  const bgRGB = hex(pic.bg);
  const dist = (t) => t.rgb.reduce((s, v, i) => s + (v - bgRGB[i]) ** 2, 0);
  const tables = [...TABLES].sort((a, b) => dist(b) - dist(a));
  const table = tables[Math.floor(rng() * 2)];
  const handle = HANDLES[Math.floor(rng() * HANDLES.length)];

  // ---------- sound, known in advance (as the video; hiss bursts as cloud slices) ----------
  const events = [];
  const srng = rngFor(seed, 5);
  const root = [57, 60, 62][Math.floor(rng() * 3)];
  const SCALE = [0, 2, 4, 7, 9, 12, 14];
  const grains = (o) => { // individual grains, for the sparse crunch (hiss() in lib/grain.mjs)
    let t = o.t0 - Math.log(1 - srng()) / o.rate;
    while (t < o.t1) {
      events.push({ t, freq: o.lo * (o.hi / o.lo) ** srng(), vel: o.vel * (0.45 + 0.55 * srng()), voice: 'tick', pan: clamp(o.pan + (srng() * 2 - 1) * o.spread, -1, 1) });
      t -= Math.log(1 - srng()) / o.rate;
    }
  };
  if (!pic.plain) {
    events.push({ t: 0.05, midi: root - 12, vel: 0.12, voice: 'pad', pan: 0 });
    events.push({ t: 0.1, cloud: 'intro', dur: 0.6, vel: 0.012, pan: 0.3 });
  }
  for (const c of cuts) {
    const w = [1, 0.9, 0.8, 0.68, 0.56, 0.46][c.k - 1];
    const pan = c.dir === 'v' ? clamp((c.b / GRID - 0.5) * 1.1, -0.55, 0.55) : (srng() - 0.5) * 0.3;
    const dur = c.tBottom - c.tContact;
    events.push({ t: c.tContact, cloud: 'high', dur, vel: 0.05 * w, pan }, { t: c.tContact, cloud: 'low', dur, vel: 0.08 * w, pan });
    grains({ t0: c.tContact, t1: c.tBottom, rate: 40, vel: 0.2 * w, lo: 900, hi: 3000, pan, spread: 0.5 });
    events.push({ t: c.tBottom, midi: 40 + Math.floor(srng() * 3), vel: 0.13 * w, voice: 'boom', pan },
      { t: c.tBottom, freq: 1050 + srng() * 400, vel: 0.06 * w, voice: 'tick', pan });
  }
  for (const tr of turns) events.push({ t: tr.t0, cloud: 'turn', dur: tr.t1 - tr.t0, vel: 0.009, pan: 0 });
  rounds.forEach((r, k) => {
    const tb = r.cuts[r.cuts.length - 1].tBottom + 0.12;
    if (k < ROUNDS - 1) events.push({ t: tb, midi: root + SCALE[k], vel: 0.14, voice: 'bell', pan: 0, must: true }, { t: tb, midi: root + SCALE[k], vel: 0.08, voice: 'marimba', pan: 0, must: true });
  });
  const tFin = lastCut.tBottom + 0.15;
  for (const [m, v] of [[root + 12, 0.22], [root + 16, 0.16], [root + 19, 0.16], [root + 24, 0.13]]) events.push({ t: tFin, midi: m, vel: v, voice: 'bell', pan: 0, must: true });
  events.push({ t: tFin, midi: root - 12, vel: 0.16, voice: 'pad', pan: 0, must: true });
  const tGlint = tCutEnd + 0.75;
  events.push({ t: tGlint + 0.3, midi: root + 31, vel: 0.05, voice: 'bell', pan: 0.3, must: true });
  const tRev = tCutEnd + 1.6;
  const tCard = tRev + 0.6;
  [0, 4, 7, 12].forEach((m, j) => events.push({ t: tCard + j * 0.075, midi: root + 12 + m, vel: 0.15, voice: 'marimba', pan: -0.2 + j * 0.15, must: true }));
  events.push({ t: tCard + 0.32, midi: root + 24, vel: 0.1, voice: 'bell', pan: 0.2, must: true }, { t: tCard, midi: root, vel: 0.1, voice: 'pad', pan: 0, must: true });
  const tEnd = tRev + 0.75 + 2.3;
  const tSettle = tCutEnd + 0.75;

  // ---------- layout of the pieces at time t ----------
  const gapU = new Float64Array(GRID + 1);
  const offU = new Float64Array(GRID + 1);
  const gapV = new Float64Array(GRID + 1);
  const offV = new Float64Array(GRID + 1);
  let Ex = L;
  let Ey = L;
  const gapSize = (t) => {
    for (let k = ROUNDS - 1; k >= 0; k--) {
      const r = rounds[k];
      if (t >= r.t0) return lerp(GAP[k] || GAP[1], GAP[k + 1], smooth((t - r.t0) / (r.t1 - r.t0)));
    }
    return GAP[1];
  };
  const layout = (t) => {
    const g = gapSize(t);
    let ou = 0;
    let ov = 0;
    for (let b = 1; b < GRID; b++) {
      const cu = cutU[b];
      const cv = cutV[b];
      gapU[b] = cu && t >= cu.tContact ? g * backOut((t - cu.tContact) / cu.open) : 0;
      gapV[b] = cv && t >= cv.tContact ? g * backOut((t - cv.tContact) / cv.open) : 0;
      ou += gapU[b]; ov += gapV[b];
      offU[b] = ou; offV[b] = ov;
    }
    offU[GRID] = ou; offV[GRID] = ov;
    Ex = L + ou; Ey = L + ov;
  };
  const xK = (b) => -Ex / 2 + b * CELL + offU[b] - gapU[b] / 2;
  const yK = (b) => Ey / 2 - b * CELL - offV[b] + gapV[b] / 2;
  const linePos = (c) => (c.dir === 'v' ? [xK(c.b), 0] : [0, yK(c.b)]);
  const lineAng = (c) => (c.dir === 'v' ? 0 : Math.PI / 2);

  // ---------- the blade ----------
  const OFF_OUT = [0.55 * L, 1.5 * L];
  const cutAt = (t) => {
    let lo = 0;
    let hi = cuts.length - 1;
    if (t < cuts[0].t0) return -1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (cuts[mid].t0 <= t) lo = mid; else hi = mid - 1; }
    return lo;
  };
  const knifePose = (t) => {
    if (t < cuts[0].t0) {
      const p = linePos(cuts[0]);
      return { x: p[0], y: p[1], ang: 0, zb: cuts[0].zh + 70 * (1 - easeIO((t - 0.15) / (cuts[0].t0 - 0.15))), a: 1, c: null };
    }
    if (t >= tCutEnd) {
      const f = easeIO((t - tCutEnd) / 0.9);
      const p = linePos(lastCut);
      return { x: lerp(p[0], OFF_OUT[0], f), y: lerp(p[1], OFF_OUT[1], f), ang: Math.PI / 2, zb: lastCut.zh + 500 * f, a: 1 - smooth((t - tCutEnd - 0.4) / 0.5), c: null };
    }
    const c = cuts[cutAt(t)];
    if (t < c.t1) {
      let p = linePos(c);
      if (c.prev && t < c.tMove) { const q = linePos(c.prev); const f = easeIO((t - c.t0) / (c.tMove - c.t0)); p = [lerp(q[0], p[0], f), lerp(q[1], p[1], f)]; }
      return { x: p[0], y: p[1], ang: lineAng(c), zb: bladeZ(c, t), a: 1, c };
    }
    const tr = turns.find((x) => t >= x.t0 && t < x.t1);
    if (tr) {
      const f = easeIO((t - tr.t0) / (tr.t1 - tr.t0));
      const p = linePos(tr.from);
      const q = linePos(tr.to);
      return { x: lerp(p[0], q[0], f), y: lerp(p[1], q[1], f), ang: lerp(lineAng(tr.from), lineAng(tr.to), f), zb: lerp(tr.from.zh, tr.to.zh, f) + 45 * Math.sin(Math.PI * f), a: 1, c: null };
    }
    const p = linePos(c);
    return { x: p[0], y: p[1], ang: lineAng(c), zb: c.zh, a: 1, c: null };
  };

  // ---------- colours of the pieces ----------
  const tmp = [0, 0, 0];
  const acc = [0, 0, 0];
  const soapRGB = (lin) => [toSRGB(lin[0]) * 0.93 + 248 * 0.07, toSRGB(lin[1]) * 0.93 + 244 * 0.07, toSRGB(lin[2]) * 0.93 + 238 * 0.07];
  const rgbS = (c, f, add = 0) => `rgb(${clamp(Math.round(c[0] * f + add), 0, 255)},${clamp(Math.round(c[1] * f + add * 0.97), 0, 255)},${clamp(Math.round(c[2] * f + add * 0.92), 0, 255)})`;
  // every colour a piece needs, packed: top, side faces, the darker colour down a crossing, the bevel bands
  const entry = (lin) => {
    const c = soapRGB(lin);
    const [r, g, b] = c;
    const fr = r * 0.8 + 6; const fg = g * 0.8 + 5.82; const fb = b * 0.8 + 5.52;
    const rr = r * 0.66 + 4; const rg = g * 0.66 + 3.88; const rb = b * 0.66 + 3.68;
    return {
      rgb: c, top: pack(r, g, b), front: pack(fr, fg, fb), right: pack(rr, rg, rb), cross: pack(rr * 0.82, rg * 0.82, rb * 0.82),
      hiA: pack(r + (255 - r) * 0.42, g + (255 - g) * 0.42, b + (255 - b) * 0.42), hiB: pack(r + (255 - r) * 0.3, g + (255 - g) * 0.3, b + (255 - b) * 0.3),
      loA: pack(r + (50 - r) * 0.16, g + (30 - g) * 0.16, b + (50 - b) * 0.16), loB: pack(r + (50 - r) * 0.12, g + (30 - g) * 0.12, b + (50 - b) * 0.12),
    };
  };
  const colourCache = new Map();
  const cached = (u0, v0, u1, v1) => {
    const key = ((u0 * 65 + u1) * 65 + v0) * 65 + v1;
    let s = colourCache.get(key);
    if (!s) { s = entry(rectAvg(pic, u0, v0, u1, v1, tmp)); colourCache.set(key, s); }
    return s;
  };
  const fadeOf = (c, t) => (c && t < c.tBottom + c.fade ? smooth((t - c.tBottom) / c.fade) : 1);

  const su = new Int32Array(GRID + 1);
  const sv = new Int32Array(GRID + 1);
  const xl = new Float64Array(GRID);
  const xr = new Float64Array(GRID);
  const yb = new Float64Array(GRID);
  const yf = new Float64Array(GRID);
  const yLo = new Float64Array(GRID);
  const yHi = new Float64Array(GRID);
  const ent = new Array(GRID * GRID);
  let nU = 1;
  let nV = 1;

  const pieces = (t) => {
    layout(t);
    nU = 0; su[nU++] = 0;
    nV = 0; sv[nV++] = 0;
    for (let b = 1; b < GRID; b++) {
      if (cutU[b] && t >= cutU[b].tContact) su[nU++] = b;
      if (cutV[b] && t >= cutV[b].tContact) sv[nV++] = b;
    }
    su[nU] = GRID; sv[nV] = GRID;
    for (let i = 0; i < nU; i++) {
      xl[i] = -Ex / 2 + su[i] * CELL + offU[su[i]];
      xr[i] = -Ex / 2 + su[i + 1] * CELL + offU[su[i + 1]] - gapU[su[i + 1]];
    }
    for (let j = 0; j < nV; j++) {
      yb[j] = Ey / 2 - sv[j] * CELL - offV[sv[j]];
      yf[j] = Ey / 2 - sv[j + 1] * CELL - offV[sv[j + 1]] + gapV[sv[j + 1]];
    }
    // a piece that was just cut fades from its parent's colour to its own
    for (let j = 0; j < nV; j++) {
      const v0 = sv[j]; const v1 = sv[j + 1];
      let wy = 0; let pv0 = v0; let pv1 = v1;
      const ft = v0 > 0 ? fadeOf(cutV[v0], t) : 1;
      const fb = v1 < GRID ? fadeOf(cutV[v1], t) : 1;
      if (ft < 1) { wy = 1 - ft; pv0 = sv[j - 1]; } else if (fb < 1) { wy = 1 - fb; pv1 = sv[j + 2]; }
      for (let i = 0; i < nU; i++) {
        const u0 = su[i]; const u1 = su[i + 1];
        let wx = 0; let pu0 = u0; let pu1 = u1;
        const fl = u0 > 0 ? fadeOf(cutU[u0], t) : 1;
        const fr = u1 < GRID ? fadeOf(cutU[u1], t) : 1;
        if (fl < 1) { wx = 1 - fl; pu0 = su[i - 1]; } else if (fr < 1) { wx = 1 - fr; pu1 = su[i + 2]; }
        if (wx === 0 && wy === 0) { ent[j * GRID + i] = cached(u0, v0, u1, v1); continue; }
        acc[0] = 0; acc[1] = 0; acc[2] = 0;
        for (const [a0, a1, wa] of [[u0, u1, 1 - wx], [pu0, pu1, wx]]) {
          if (wa === 0) continue;
          for (const [b0, b1, wb] of [[v0, v1, 1 - wy], [pv0, pv1, wy]]) {
            if (wb === 0) continue;
            rectAvg(pic, a0, b0, a1, b1, tmp);
            acc[0] += tmp[0] * wa * wb; acc[1] += tmp[1] * wa * wb; acc[2] += tmp[2] * wa * wb;
          }
        }
        ent[j * GRID + i] = entry(acc);
      }
    }
  };

  // ---------- painting the tops into a texture ----------
  const paintTex = (tx) => {
    const { mw, lines, colP, colGW, colGO, colB, rowP, rowGW, rowGO, rowB, u32 } = tx;
    const tw = Math.max(2, Math.min(mw - 2, Math.round(Ex * tx.k)));
    const th = Math.max(2, Math.min(mw - 2, Math.round(Ey * tx.k)));
    tx.tw = tw; tx.th = th;
    const cw = Math.min(xr[0] - xl[0], yb[0] - yf[0]);
    const bw = 2 * clamp(cw * 0.045, 0.5, 5);
    const big = cw > 40;
    classify(nU, xl, xr, -Ex / 2, Ex / tw, tw, false, bw, colP, colGW, colGO, colB);
    for (let q = 0; q < nV; q++) { yLo[q] = yf[nV - 1 - q]; yHi[q] = yb[nV - 1 - q]; }
    classify(nV, yLo, yHi, -Ey / 2, Ey / th, th, true, bw, rowP, rowGW, rowGO, rowB);
    const W1 = tw + 1; // one extra texel column and row, so filtering at the edge never reads stale texels
    // four lines per row of pieces: plain, back bevel band (light), front bevel band (shaded), and the gap in front
    // of the row (its front face)
    for (let j = 0; j < nV; j++) {
      const rb = j * GRID;
      const o0 = j * 4 * mw; const o1 = o0 + mw; const o2 = o1 + mw; const o3 = o2 + mw;
      for (let x = 0; x < W1; x++) {
        const xx = x < tw ? x : tw - 1;
        const e = ent[rb + colP[xx]];
        const b = colB[xx];
        const hi = big ? e.hiA : e.hiB;
        const lo = big ? e.loA : e.loB;
        let a0 = b === 0 ? e.top : b === 1 ? hi : lo;
        let a1 = b === 2 ? lo : hi;
        let a2 = lo;
        let a3 = e.front;
        const g = colGW[xx];
        if (g > 0.01) {
          const eg = ent[rb + colGO[xx]];
          if (g > 0.99) { a0 = eg.right; a1 = a0; a2 = a0; a3 = eg.cross; } else {
            a0 = mix(a0, eg.right, g); a1 = mix(a1, eg.right, g); a2 = mix(a2, eg.right, g); a3 = mix(a3, eg.cross, g);
          }
        }
        lines[o0 + x] = a0; lines[o1 + x] = a1; lines[o2 + x] = a2; lines[o3 + x] = a3;
      }
    }
    for (let y = 0; y <= th; y++) {
      const yy = y < th ? y : th - 1;
      const j = nV - 1 - rowP[yy];
      const b = rowB[yy];
      const la = (j * 4 + (b === 1 ? 1 : b === 2 ? 2 : 0)) * mw;
      const g = rowGW[yy];
      const dst = y * mw;
      if (g <= 0.01) { u32.set(lines.subarray(la, la + W1), dst); continue; }
      const lb = ((nV - 1 - rowGO[yy]) * 4 + 3) * mw;
      if (g >= 0.99) { u32.set(lines.subarray(lb, lb + W1), dst); continue; }
      for (let x = 0; x < W1; x++) u32[dst + x] = mix(lines[la + x], lines[lb + x], g);
    }
    tx.c.putImageData(tx.img, 0, 0, 0, 0, W1, th + 1);
    // outer front faces (front row) and outer right faces (right column), with the gaps darker
    const jF = (nV - 1) * GRID;
    const fu = tx.front.u;
    for (let x = 0; x < W1; x++) {
      const xx = x < tw ? x : tw - 1;
      let a = ent[jF + colP[xx]].front;
      const g = colGW[xx];
      if (g > 0.01) a = mix(a, ent[jF + colGO[xx]].cross, g);
      fu[x] = a;
    }
    tx.front.sc.putImageData(tx.front.si, 0, 0, 0, 0, W1, 1);
    const iR = nU - 1;
    const ru = tx.right.u;
    for (let y = 0; y <= th; y++) {
      const yy = y < th ? y : th - 1;
      let a = ent[(nV - 1 - rowP[yy]) * GRID + iR].right;
      const g = rowGW[yy];
      if (g > 0.01) a = mix(a, ent[(nV - 1 - rowGO[yy]) * GRID + iR].cross, g);
      ru[y] = a;
    }
    tx.right.sc.putImageData(tx.right.si, 0, 0, 0, 0, th + 1, 1);
  };

  // plane transforms (world units -> design space), composed with the current transform
  const topPlane = (c, z = T) => c.transform(EX[0], EX[1], EY[0], EY[1], OX, OY + z * EZ[1]);
  const frontPlane = (c, y) => c.transform(EX[0], EX[1], 0, -EZ[1], OX + y * EY[0], OY + y * EY[1] + T * EZ[1]);
  const rightPlane = (c, x) => c.transform(EY[0], EY[1], 0, -EZ[1], OX + x * EX[0], OY + x * EX[1] + T * EZ[1]);

  const drawShadow = (c) => {
    c.save(); topPlane(c, 0);
    for (const [sh, grow, dx, dy] of [[SP_.shSoft, 40, 26, -34], [SP_.shTight, 4, 6, -8]]) {
      const x0 = -Ex / 2 - grow + dx; const y0 = -Ey / 2 - grow + dy;
      const sx = (Ex + 2 * grow) / (sh.S - 2 * sh.m); const sy = (Ey + 2 * grow) / (sh.S - 2 * sh.m);
      c.drawImage(sh.cv, x0 - sh.m * sx, y0 - sh.m * sy, sh.S * sx, sh.S * sy);
    }
    c.restore();
  };

  const drawSoap = (c, tx) => {
    paintTex(tx);
    const { tw, th } = tx;
    c.imageSmoothingEnabled = true;
    // soap is a little translucent: lighter just under the top edge, darker at the foot
    c.save(); frontPlane(c, -Ey / 2);
    c.drawImage(tx.front.s, 0, 0, tw, 1, -Ex / 2, 0, Ex, T);
    let g = c.createLinearGradient(0, 0, 0, T);
    g.addColorStop(0, 'rgba(255,255,255,0.22)'); g.addColorStop(0.35, 'rgba(255,255,255,0.05)'); g.addColorStop(1, 'rgba(40,25,40,0.14)');
    c.fillStyle = g; c.fillRect(-Ex / 2, 0, Ex, T);
    c.restore();
    c.save(); rightPlane(c, Ex / 2);
    c.drawImage(tx.right.s, 0, 0, th, 1, -Ey / 2, 0, Ey, T);
    g = c.createLinearGradient(0, 0, 0, T);
    g.addColorStop(0, 'rgba(255,255,255,0.16)'); g.addColorStop(0.35, 'rgba(255,255,255,0.03)'); g.addColorStop(1, 'rgba(40,25,40,0.16)');
    c.fillStyle = g; c.fillRect(-Ey / 2, 0, Ey, T);
    c.restore();
    c.save(); topPlane(c);
    c.drawImage(tx.cv, 0, 0, tw, th, -Ex / 2, -Ey / 2, Ex, Ey);
    // satin gloss: a soft light from the back left, and a broad sheen band
    g = c.createRadialGradient(-Ex * 0.28, Ey * 0.3, 10, -Ex * 0.2, Ey * 0.2, Ex * 0.95);
    g.addColorStop(0, 'rgba(255,255,255,0.2)'); g.addColorStop(0.45, 'rgba(255,255,255,0.06)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g; c.fillRect(-Ex / 2, -Ey / 2, Ex, Ey);
    g = c.createLinearGradient(-Ex / 2, Ey / 2, Ex / 2, -Ey / 2);
    g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.2, 'rgba(255,255,255,0.1)'); g.addColorStop(0.32, 'rgba(255,255,255,0)');
    g.addColorStop(0.7, 'rgba(255,255,255,0)'); g.addColorStop(0.8, 'rgba(255,255,255,0.05)'); g.addColorStop(0.9, 'rgba(255,255,255,0)');
    c.fillStyle = g; c.fillRect(-Ex / 2, -Ey / 2, Ex, Ey);
    c.restore();
  };

  // the blade's shadow on the soap: light from the back left, so it falls to the front right. `sc` is device pixels
  // per design unit (canvas shadows are not scaled by the transform).
  const LDIR = [0.62, -0.78];
  const drawKnifeShadow = (c, k, sc) => {
    if (k.a <= 0) return;
    const d = [Math.sin(k.ang), Math.cos(k.ang)];
    const ext = Math.abs(d[0]) * Ex / 2 + Math.abs(d[1]) * Ey / 2 + 30;
    const h0 = Math.max(0, k.zb - T) * 0.42;
    const h1 = Math.max(0, k.zb + HB - T) * 0.42;
    const pts = [[-ext, h0], [ext, h0], [ext, h1], [-ext, h1]].map(([s, o]) => proj(k.x + s * d[0] + o * LDIR[0], k.y + s * d[1] + o * LDIR[1], T));
    c.save();
    c.beginPath();
    const q = [proj(-Ex / 2, -Ey / 2, T), proj(Ex / 2, -Ey / 2, T), proj(Ex / 2, Ey / 2, T), proj(-Ex / 2, Ey / 2, T)];
    q.forEach((p, i) => (i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]))); c.closePath(); c.clip();
    const OFF = 3000;
    c.shadowColor = `rgba(40,25,45,${(0.2 * k.a * (1 - clamp((k.zb - T) / 500, 0, 0.6))).toFixed(3)})`;
    c.shadowBlur = (10 + 0.05 * Math.max(0, k.zb - T)) * sc;
    c.shadowOffsetX = OFF * sc;
    c.fillStyle = '#000';
    c.beginPath(); pts.forEach((p, i) => (i ? c.lineTo(p[0] - OFF, p[1]) : c.moveTo(p[0] - OFF, p[1]))); c.closePath(); c.fill();
    c.restore();
  };

  // part 'far': the end of the blade beyond the bar on the far side, only while the blade is below the soap's top;
  // part 'near': everything else; the part inside the soap is left out
  const drawKnife = (c, k, part) => {
    if (k.a <= 0) return;
    const d = [Math.sin(k.ang), Math.cos(k.ang)];
    const low = k.zb < T;
    if (part === 'far' && !low) return;
    const zs = k.zb + HB;
    c.save();
    c.globalAlpha = k.a;
    c.transform(d[0] * EX[0] + d[1] * EY[0], d[0] * EX[1] + d[1] * EY[1], 0, -EZ[1], OX + k.x * EX[0] + k.y * EY[0], OY + k.x * EX[1] + k.y * EY[1] + zs * EZ[1]);
    if (low) {
      const half = k.ang < 0.01 ? Ey / 2 : Ex / 2;
      const farPlus = k.ang < 0.01;
      const yT = clamp(zs - T, 0, HB);
      c.beginPath();
      if (part === 'far') {
        if (farPlus) c.rect(half, 0, LB / 2 - half + 1, HB); else c.rect(-LB / 2 - 1, 0, LB / 2 - half + 1, HB);
      } else if (farPlus) {
        c.moveTo(-LB / 2, 0); c.lineTo(half, 0); c.lineTo(half, yT); c.lineTo(-half, yT); c.lineTo(-half, HB); c.lineTo(-LB / 2, HB); c.closePath();
      } else {
        c.moveTo(LB / 2, 0); c.lineTo(-half, 0); c.lineTo(-half, yT); c.lineTo(half, yT); c.lineTo(half, HB); c.lineTo(LB / 2, HB); c.closePath();
      }
      c.clip();
    }
    c.drawImage(SP_.blade, -LB / 2, 0, LB, HB);
    c.restore();
    if (part === 'far') return;
    if (low) { // the slit where the blade enters the soap
      c.save(); topPlane(c);
      c.fillStyle = 'rgba(40,25,40,0.35)';
      if (k.ang < 0.01) c.fillRect(k.x - 1.6, -Ey / 2, 3.2, Ey); else c.fillRect(-Ex / 2, k.y - 1.6, Ex, 3.2);
      c.restore();
    }
    // handle along the spine
    const p0 = proj(k.x - (HANDLE / 2) * d[0], k.y - (HANDLE / 2) * d[1], zs + 16);
    const p1 = proj(k.x + (HANDLE / 2) * d[0], k.y + (HANDLE / 2) * d[1], zs + 16);
    c.save();
    c.globalAlpha = k.a;
    c.lineCap = 'round';
    const stroke = (col, w, dy) => { c.strokeStyle = col; c.lineWidth = w; c.beginPath(); c.moveTo(p0[0], p0[1] + dy); c.lineTo(p1[0], p1[1] + dy); c.stroke(); };
    stroke('rgba(40,30,30,0.35)', 32, 4);
    stroke(handle[2], 28, 0);
    stroke(handle[0], 23, -1.5);
    stroke(handle[1], 9, -5);
    stroke('rgba(255,255,255,0.3)', 3, -7);
    c.restore();
  };

  // ---------- flakes ----------
  const FLAKES_LINE = [30, 22, 15, 9, 5, 3];
  const FLAKES_END = [8, 6, 4, 3, 2, 1];
  const FSIZE = [3.4, 3, 2.6, 2.2, 1.9, 1.7];
  const frng = rngFor(seed, 9);
  let flakes = [];
  const onTable = []; // flakes that landed on the table for good (design space)
  let spawned = 0;
  let simT = 0;
  let landS = 0;
  const pieceColour = (c, mat) => { // the parent piece's colour around material coordinate mat along the line
    const sAcross = c.dir === 'v' ? su : sv;
    const nAcross = c.dir === 'v' ? nU : nV;
    const sAlong = c.dir === 'v' ? sv : su;
    const nAlong = c.dir === 'v' ? nV : nU;
    let a0 = 0; let a1 = GRID;
    for (let i = 0; i <= nAcross; i++) { if (sAcross[i] < c.b) a0 = sAcross[i]; else if (sAcross[i] > c.b) { a1 = sAcross[i]; break; } }
    let b0 = 0; let b1 = GRID;
    for (let i = 0; i < nAlong; i++) if (sAlong[i] <= mat) { b0 = sAlong[i]; b1 = sAlong[i + 1]; }
    return c.dir === 'v' ? soapRGB(rectAvg(pic, a0, b0, a1, b1, tmp)) : soapRGB(rectAvg(pic, b0, a0, b1, a1, tmp));
  };
  const spawnFlakes = (c) => {
    const k = c.k - 1;
    const t0 = c.tContact;
    const dt = c.tBottom - c.tContact;
    const mk = (mat, x, y, z, vx, vy, vz) => {
      const col = pieceColour(c, mat);
      const l = 0.92 + frng() * 0.2;
      flakes.push({ x, y, z, vx, vy, vz, at: t0 + frng() * dt, col: rgbS(col, l, 14), dust: rgbS(col, 0.62, 92), r: FSIZE[k] * (0.6 + frng() * 0.8), e: 0.35 + frng() * 0.5, rot: frng() * TAU, state: 0 });
    };
    for (let n = 0; n < FLAKES_LINE[k]; n++) {
      const mat = frng() * GRID;
      const side = frng() < 0.5 ? -1 : 1;
      const sp = 40 + frng() * 170;
      if (c.dir === 'v') mk(mat, xK(c.b) + side * 2, Ey / 2 - mat * CELL - offV[Math.floor(mat)], T, side * sp, (frng() - 0.5) * 60, 80 + frng() * 260);
      else mk(mat, -Ex / 2 + mat * CELL + offU[Math.floor(mat)], yK(c.b) + side * 2, T, (frng() - 0.5) * 60, side * sp, 80 + frng() * 260);
    }
    for (let n = 0; n < 2 * FLAKES_END[k]; n++) {
      const end = n % 2 ? 1 : -1;
      const out = 90 + frng() * 300;
      const z = T * (0.25 + frng() * 0.75);
      if (c.dir === 'v') mk(end > 0 ? 0.5 : GRID - 0.5, xK(c.b), end * (Ey / 2 + 2), z, (frng() - 0.5) * 120, end * out, 60 + frng() * 220);
      else mk(end > 0 ? GRID - 0.5 : 0.5, end * (Ex / 2 + 2), yK(c.b), z, end * out, (frng() - 0.5) * 120, 60 + frng() * 220);
    }
  };
  const dustOne = (c, f) => {
    c.fillStyle = 'rgba(60,40,60,0.16)';
    c.beginPath(); c.ellipse(f.x + 1.2, f.y + 1.4, f.r * 1.1, f.r * 0.7, 0, 0, TAU); c.fill();
    c.fillStyle = f.col;
    c.beginPath(); c.ellipse(f.x, f.y, f.r, f.r * f.e, f.rot, 0, TAU); c.fill();
  };
  let dustCtx = null; // the page's dust layer, drawn into as flakes land
  const stepOnce = (t) => {
    if (spawned < cuts.length && t >= cuts[spawned].tContact) pieces(t); // spawning reads the current layout
    while (spawned < cuts.length && t >= cuts[spawned].tContact) spawnFlakes(cuts[spawned++]);
    let landed = 0;
    const keep = [];
    for (const f of flakes) {
      if (t < f.at) { keep.push(f); continue; }
      if (f.state === 1) { if (t - f.land < 0.5) keep.push(f); continue; }
      f.vz -= G * DT; f.x += f.vx * DT; f.y += f.vy * DT; f.z += f.vz * DT; f.rot += 6 * DT;
      const inside = Math.abs(f.x) < Ex / 2 && Math.abs(f.y) < Ey / 2;
      if (inside && f.z <= T && f.vz < 0) { f.z = T; f.state = 1; f.land = t; keep.push(f); continue; }
      if (!inside && f.z <= 0) { // settles on the table for good
        const p = proj(f.x, f.y, 0);
        const d = { x: p[0], y: p[1], r: f.r, e: f.e, rot: f.rot, col: f.dust };
        onTable.push(d);
        if (dustCtx) dustOne(dustCtx, d);
        landed++;
        continue;
      }
      keep.push(f);
    }
    flakes = keep;
    landS += (landed - landS) * 0.4;
  };
  const drawFlakes = (c, t, before) => {
    for (const f of flakes) {
      if (t < f.at) continue;
      const hidden = f.z < T && (f.y > Ey / 2 || f.x < -Ex / 2); // behind the bar
      if (hidden !== before) continue;
      const p = proj(f.x, f.y, f.z);
      c.globalAlpha = f.state === 1 ? clamp(1 - (t - f.land) / 0.5, 0, 1) : 1;
      c.fillStyle = f.col;
      c.beginPath(); c.ellipse(p[0], p[1], f.r, f.r * f.e, f.rot, 0, TAU); c.fill();
    }
    c.globalAlpha = 1;
  };

  // ---------- reveal ----------
  const card = makeCanvas(PIC + 40, PIC + 40);
  {
    const c = card.getContext('2d');
    c.fillStyle = '#fbf9f6';
    c.beginPath();
    if (c.roundRect) c.roundRect(0, 0, PIC + 40, PIC + 40, 34); else c.rect(0, 0, PIC + 40, PIC + 40);
    c.fill();
    c.save(); c.beginPath();
    if (c.roundRect) c.roundRect(20, 20, PIC, PIC, 18); else c.rect(20, 20, PIC, PIC);
    c.clip();
    c.drawImage(pic.cv, 20, 20, PIC, PIC);
    c.restore();
  }
  const B0 = proj(0, 0, T / 2);
  const REV_SCALE = 0.55;
  const REV_AT = [318, 880];
  const CARD_AT = [772, 860];
  const CARD_SIZE = 360;

  // ---------- the page's canvas ----------
  let V = null; // { w, h, s, ox, oy }
  let bgCv = null;
  let dust = null;
  let tex = null;
  let soapCache = null;
  let detail = 1;
  const texScale = () => clamp(V.s * 1.2 * detail, 0.45, 1.5);
  const deviceLayer = (ctx, layer) => {
    ctx.save();
    ctx.transform(1 / V.s, 0, 0, 1 / V.s, -V.ox / V.s, -V.oy / V.s);
    ctx.drawImage(layer, 0, 0);
    ctx.restore();
  };

  return {
    tEnd, tCutEnd, tSettle, tRev, totalCuts, events, clouds: CLOUDS, table: table.c,
    get landLevel() { return landS; },

    // view: { w, h } device pixels and the fit { s, ox, oy }
    setView(view) {
      V = view;
      bgCv = makeCanvas(V.w, V.h);
      paintBackdrop(bgCv.getContext('2d'), V.w, V.h, V, table.c, rngFor(seed, 7));
      dust = makeCanvas(V.w, V.h);
      dustCtx = dust.getContext('2d');
      dustCtx.setTransform(V.s, 0, 0, V.s, V.ox, V.oy);
      for (const d of onTable) dustOne(dustCtx, d);
      const k = texScale();
      if (!tex || Math.abs(tex.k - k) > 0.04) tex = makeTex(k);
      soapCache = null;
    },

    // lower the texture resolution (the page calls this when frames are slow); false when already at the lowest
    lowerDetail() {
      if (detail <= 0.55) return false;
      detail = Math.max(0.55, detail * 0.78);
      tex = makeTex(texScale());
      soapCache = null;
      return true;
    },

    // advance the flakes to time t
    step(t) {
      while (simT + DT <= t) { simT += DT; stepOnce(simT); }
    },

    // cuts made and pieces at time t
    counter(t) {
      let done = 0; let pu = 1; let pv = 1;
      for (const c of cuts) { if (c.tBottom > t) break; done++; if (c.dir === 'v') pu++; else pv++; }
      return { done, pieces: pu * pv, fin: done === totalCuts };
    },

    draw(ctx, t) {
      const S = V.s;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.drawImage(bgCv, 0, 0);
      ctx.setTransform(S, 0, 0, S, V.ox, V.oy);
      // the soap group moves aside for the reveal
      const rv = easeIO((t - tRev) / 0.75);
      let gs = 1;
      ctx.save();
      if (rv > 0) {
        gs = lerp(1, REV_SCALE, rv);
        ctx.translate(lerp(B0[0], REV_AT[0], rv), lerp(B0[1], REV_AT[1], rv));
        ctx.scale(gs, gs);
        ctx.translate(-B0[0], -B0[1]);
      }
      const k = knifePose(t);
      if (t > tSettle) { // nothing moves on the soap any more: draw it once and reuse it
        if (!soapCache) {
          // the bar and its soft shadow, with a wide margin, in its own canvas at screen resolution (lined up with
          // the device pixels), so nothing is cropped when the group shrinks for the reveal
          pieces(tCutEnd + 1);
          const x0 = (Math.floor((CX - 650) * S + V.ox) - V.ox) / S; // the shadow's blur reaches about x -120 .. 1175
          const y0 = (Math.floor((TOP_Y - 200) * S + V.oy) - V.oy) / S; // ... and y 560 .. 1650 in the video frame
          const cw = Math.ceil(1330 * S);
          const ch = Math.ceil(1250 * S);
          const cv = makeCanvas(cw, ch);
          const sc = cv.getContext('2d');
          sc.setTransform(S, 0, 0, S, -x0 * S, -y0 * S);
          drawShadow(sc);
          drawSoap(sc, tex);
          soapCache = { cv, x0, y0, w: cw / S, h: ch / S };
        }
        // while the group is scaled down the dust layer's own edge would show, so draw the flakes as shapes then
        if (rv > 0) for (const d of onTable) dustOne(ctx, d); else deviceLayer(ctx, dust);
        ctx.drawImage(soapCache.cv, soapCache.x0, soapCache.y0, soapCache.w, soapCache.h);
      } else {
        pieces(t);
        deviceLayer(ctx, dust);
        drawShadow(ctx);
        drawFlakes(ctx, t, true);
        drawKnife(ctx, k, 'far');
        drawSoap(ctx, tex);
        drawFlakes(ctx, t, false);
      }
      if (k.a > 0 && t < tCutEnd + 1) { drawKnifeShadow(ctx, k, S * gs); drawKnife(ctx, k, 'near'); }
      // a glint across the finished mosaic
      const gf = (t - tGlint) / 0.85;
      if (gf > 0 && gf < 1) {
        ctx.save(); topPlane(ctx);
        ctx.beginPath(); ctx.rect(-Ex / 2, -Ey / 2, Ex, Ey); ctx.clip();
        const gx = -Ex * 0.9 + Ex * 1.8 * easeIO(gf);
        ctx.translate(gx, 0); ctx.transform(1, 0, 0.6, 1, 0, 0);
        const gg = ctx.createLinearGradient(-70, 0, 70, 0);
        gg.addColorStop(0, 'rgba(255,255,255,0)'); gg.addColorStop(0.5, 'rgba(255,255,255,0.3)'); gg.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = gg; ctx.fillRect(-70, -Ey, 140, 2 * Ey);
        ctx.restore();
      }
      ctx.restore();

      // the original picture slides in next to the mosaic
      const cf = easeIO((t - tRev - 0.15) / 0.6);
      if (cf > 0) {
        const s = CARD_SIZE / (PIC + 40);
        const x = CARD_AT[0] + (1 - cf) * 520;
        ctx.save();
        ctx.translate(x, CARD_AT[1]); ctx.rotate(0.03 * (1 - cf) + 0.012);
        ctx.shadowColor = 'rgba(50,35,55,0.28)'; ctx.shadowBlur = 30 * S; ctx.shadowOffsetY = 12 * S;
        ctx.drawImage(card, (-(PIC + 40) / 2) * s, (-(PIC + 40) / 2) * s, (PIC + 40) * s, (PIC + 40) * s);
        ctx.restore();
        const la = smooth((t - tCard - 0.1) / 0.4);
        if (la > 0 && pic.label) {
          ctx.globalAlpha = la;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = INK;
          ctx.font = `800 ${pic.label.length > 26 ? 44 : 52}px ${FONT}`;
          ctx.fillText(pic.label, CX, 1160);
          if (pic.sub) {
            ctx.fillStyle = 'rgba(44,40,51,0.7)';
            ctx.font = `600 34px ${FONT}`;
            ctx.fillText(pic.sub, CX, 1222);
          }
          ctx.globalAlpha = 1;
        }
      }
    },

    // The finished mosaic as a square image, with a small line saying where it was made.
    exportImage(size = 1080) {
      const cv = makeCanvas(size, size);
      const c = cv.getContext('2d');
      const f = fitBox({ x: 0, y: 0, w: size, h: size }, { x: 10, y: 535, w: 1000, h: 1000 });
      paintBackdrop(c, size, size, f, table.c, rngFor(seed, 7));
      c.setTransform(f.s, 0, 0, f.s, f.ox, f.oy);
      for (const d of onTable) dustOne(c, d);
      pieces(tCutEnd + 1);
      drawShadow(c);
      drawSoap(c, makeTex(clamp(f.s * 1.3, 0.8, 1.6)));
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.fillStyle = 'rgba(44,40,51,0.5)';
      c.font = `600 ${Math.round(size * 0.02)}px ${FONT}`;
      c.textAlign = 'center';
      c.textBaseline = 'alphabetic';
      c.fillText('Cut from soap at snackbreakstudio.github.io/play', size / 2, size - Math.round(size * 0.03));
      return cv;
    },
  };
}
