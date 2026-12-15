// Page wiring for "Ring drop": settings, start / stop / loop, the sound, and a lighter scene on slow devices.
import { makeView, fitBox, frameLoop, FrameWatch } from './view.js';
import { installAudioUnlock, audio, Sequencer } from './audio.js';
import { makeRingScene, PALETTES, hsl } from './rings-scene.js';

const LEVEL = 2.2; // overall loudness of this toy's mix (see Mixer.setLevel)
const HUD = 58; // CSS px at the top of the canvas for the countdown and progress bar
const $ = (id) => document.getElementById(id);
// on a phone held sideways the stage can start below the fold: bring all of it into view
const showStage = () => {
  const r = $('stage').getBoundingClientRect();
  if (r.top < 0 || r.bottom > window.innerHeight) $('stage').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
};
const el = {
  stage: $('stage'), canvas: $('canvas'), start: $('start'), go: $('go'), play: $('play'), sound: $('sound'), summary: $('summary'),
  rings: $('rings'), cycle: $('cycle'), bounces: $('bounces'), ringsOut: $('ringsOut'), cycleOut: $('cycleOut'), bouncesOut: $('bouncesOut'),
  swatches: $('swatches'), loop: $('loop'),
};
const fmt = (n) => n.toLocaleString('en-US');

const set = {
  nRings: +el.rings.value, cycle: +el.cycle.value, n0: +el.bounces.value, fastIn: true,
  scaleName: 'major pentatonic', sound: 'marimba', palette: 0, loop: false,
};
const seed = (Math.random() * 1e9) | 0;

installAudioUnlock();

let scene = null;
let t = 0;
let playing = false;
let seq = null;
let muted = false;
let lowered = 0;
let loop = null;
let rebuildTimer = 0;

const view = makeView(el.canvas, { maxDpr: 2, onResize: (v) => applyView(v) });

function applyView(v = view) {
  if (!scene) return;
  const pad = 10 * v.dpr;
  const top = HUD * v.dpr;
  const f = fitBox({ x: pad, y: top, w: v.w - 2 * pad, h: v.h - top - pad }, scene.box);
  scene.setView({ w: v.w, h: v.h, ...f });
  if (!playing) drawFrame();
}

function drawFrame() {
  scene.draw(view.ctx, t);
  scene.hud(view.ctx, t, view.dpr, view.cssW);
}

function summary() {
  const s = scene;
  const lo = set.n0;
  const hi = set.n0 + set.nRings - 1;
  const slow = set.fastIn ? 'outer' : 'inner';
  const fast = set.fastIn ? 'inner' : 'outer';
  el.summary.textContent = `${set.nRings} rings, ${fmt(s.balls)} balls. The ${slow} ring bounces ${lo} times in ${set.cycle} seconds, the next one ${lo + 1}, up to ${hi} for the ${fast} ring.`;
}

function build() {
  scene = makeRingScene({ ...set, seed });
  for (let i = 0; i < lowered; i++) scene.lowerDetail();
  applyView();
  summary();
}

function connectSound() {
  const m = audio();
  if (!m || !scene) { seq = null; return; }
  m.setLevel(LEVEL);
  m.prepare(scene.events);
  seq = new Sequencer(m, scene.events);
  seq.seek(t);
}

const watch = new FrameWatch(() => {
  if (scene.lowerDetail()) { lowered++; summary(); return; }
  if (view.maxDpr > 1.5) view.setMaxDpr(1.5);
  else if (view.maxDpr > 1) view.setMaxDpr(1);
});

loop = frameLoop((dt) => {
  t += dt;
  const end = scene.tl.seconds;
  if (t >= end) {
    if (set.loop) {
      t -= end;
      if (seq) seq.seek(t);
    } else {
      t = 0;
      stop();
      drawFrame();
      return;
    }
  }
  if (!seq && audio()) connectSound();
  if (seq) seq.pump(t);
  drawFrame();
  watch.frame(dt, loop.work);
});

function start() {
  t = 0;
  connectSound();
  playing = true;
  el.start.hidden = true;
  el.play.textContent = 'Stop';
  watch.reset();
  loop.start();
  showStage();
}

function stop() {
  playing = false;
  loop.stop();
  el.play.textContent = 'Play again';
}

el.go.addEventListener('click', start);
el.play.addEventListener('click', () => (playing ? (stop(), t = 0, drawFrame()) : start()));
el.stage.addEventListener('click', (e) => { if (!playing && e.target === el.canvas) start(); });

el.sound.addEventListener('click', () => {
  muted = !muted;
  el.sound.setAttribute('aria-pressed', String(!muted));
  el.sound.textContent = muted ? 'Sound: off' : 'Sound: on';
  const m = audio();
  if (m) m.setMuted(muted);
});

// settings: labels update at once; the scene is rebuilt a moment after the last change and, if it was playing,
// starts again from the drop
const labels = () => {
  el.ringsOut.textContent = String(set.nRings);
  el.cycleOut.textContent = `${set.cycle} s`;
  el.bouncesOut.textContent = `${set.n0} bounces per cycle`;
};
const changed = (now = false) => {
  labels();
  clearTimeout(rebuildTimer);
  const go = () => {
    const was = playing;
    if (was) loop.stop();
    t = 0;
    build();
    if (was) { connectSound(); loop.start(); watch.reset(); }
  };
  if (now) go(); else rebuildTimer = setTimeout(go, 220);
};
for (const [key, input] of [['nRings', el.rings], ['cycle', el.cycle], ['n0', el.bounces]]) {
  input.addEventListener('input', () => { set[key] = +input.value; changed(); });
}
for (const group of document.querySelectorAll('.seg[data-key]')) {
  const key = group.dataset.key;
  const buttons = [...group.querySelectorAll('button')];
  const mark = () => buttons.forEach((b) => b.setAttribute('aria-pressed', String(String(set[key]) === b.dataset.v)));
  buttons.forEach((b) => b.addEventListener('click', () => {
    set[key] = key === 'fastIn' ? b.dataset.v === 'true' : b.dataset.v;
    mark();
    changed(true);
  }));
  mark();
}
PALETTES.forEach(([a, b], i) => {
  const s = document.createElement('button');
  s.type = 'button';
  s.className = 'swatch';
  s.style.background = `linear-gradient(135deg, ${hsl(a, 90, 60)}, ${hsl((a + b) / 2, 90, 60)}, ${hsl(b, 90, 60)})`;
  s.setAttribute('aria-label', `Colours ${i + 1}`);
  s.setAttribute('aria-pressed', String(i === set.palette));
  s.addEventListener('click', () => {
    set.palette = i;
    el.swatches.querySelectorAll('.swatch').forEach((x, j) => x.setAttribute('aria-pressed', String(j === i)));
    changed(true);
  });
  el.swatches.appendChild(s);
});
el.loop.addEventListener('change', () => { set.loop = el.loop.checked; });

labels();
build();
