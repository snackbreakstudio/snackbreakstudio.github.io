// Page wiring for "Cut your own photo": picking a photo (it is only drawn into a canvas in this page, never sent
// anywhere), playing the scene with its sound, replay and saving the finished mosaic.
import { makeView, fitBox, frameLoop, FrameWatch, saveCanvas } from './view.js';
import { installAudioUnlock, audio, whenAudio, Sequencer } from './audio.js';
import { makeSoapScene, makePicture, SAMPLES, BOX, CLOUDS, fmt } from './soap-scene.js';

const LEVEL = 3; // overall loudness of this toy's mix (see Mixer.setLevel)
const $ = (id) => document.getElementById(id);
// on a phone held sideways the stage can start below the fold: bring all of it into view
const showStage = () => {
  const r = $('stage').getBoundingClientRect();
  if (r.top < 0 || r.bottom > window.innerHeight) $('stage').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
};
const el = {
  stage: $('stage'), canvas: $('canvas'), start: $('start'), file: $('file'), file2: $('file2'), sample: $('sample'),
  replay: $('replay'), another: $('another'), save: $('save'), sound: $('sound'), counter: $('counter'), status: $('status'),
};
const newSeed = () => (Math.random() * 1e9) | 0;

installAudioUnlock();
// render the hiss clouds while the person is still choosing a photo, one per task so the page stays responsive
whenAudio((m) => {
  const names = Object.keys(CLOUDS);
  const next = () => { const n = names.shift(); if (!n) return; m.cloud(n, CLOUDS[n]); setTimeout(next, 0); };
  setTimeout(next, 0);
});

let pic = makePicture(null, 0, 0, { fill: '#efe7dc' }); // a plain bar until a photo is chosen
let scene = makeSoapScene(pic, newSeed());
let t = 0;
let started = false;
let seq = null;
let land = null;
let muted = false;
let lowered = 0; // detail steps taken on this device
let sampleAt = Math.floor(Math.random() * SAMPLES.length);
let counterText = '';
let loop = null;

const view = makeView(el.canvas, { maxDpr: 2, onResize: (v) => applyView(v) });
function applyView(v = view) {
  const f = fitBox({ x: 0, y: 0, w: v.w, h: v.h }, BOX);
  scene.setView({ w: v.w, h: v.h, ...f });
  if (!loop || !loop.running) scene.draw(v.ctx, t);
}

const setCounter = () => {
  const c = scene.counter(t);
  const s = `${c.done} ${c.done === 1 ? 'cut' : 'cuts'}, ${fmt(c.pieces)} ${c.pieces === 1 ? 'piece' : 'pieces'}`;
  if (s !== counterText) {
    counterText = s;
    el.counter.textContent = s;
    el.counter.classList.toggle('fin', c.fin);
  }
};

const watch = new FrameWatch(() => {
  if (scene.lowerDetail()) { lowered++; return; }
  if (view.maxDpr > 1.5) view.setMaxDpr(1.5);
  else if (view.maxDpr > 1) view.setMaxDpr(1);
});

loop = frameLoop((dt) => {
  t += dt;
  scene.step(t);
  const m = audio();
  if (m && !seq) { // sound became available after the start (first tap): join in at the current time
    m.setLevel(LEVEL);
    seq = new Sequencer(m, scene.events, CLOUDS);
    seq.seek(t);
  }
  if (seq) seq.pump(t);
  if (m && land === null && m.ctx.state === 'running') land = m.loop('land', CLOUDS.land);
  // flakes landing on the table hiss a little, as in the video (rate 30 grains/s per flake, cloud made at 90/s)
  if (land) land.set(muted || t > scene.tSettle ? 0 : 0.018 * 0.5 * Math.sqrt(Math.max(0, scene.landLevel) / 3));
  scene.draw(view.ctx, t);
  setCounter();
  watch.frame(dt, loop.work);
  if (t >= scene.tSettle) el.save.disabled = false;
  if (t >= scene.tEnd) {
    loop.stop();
    if (land) land.set(0);
  }
});

function begin() {
  scene = makeSoapScene(pic, newSeed());
  for (let i = 0; i < lowered; i++) scene.lowerDetail();
  t = 0;
  applyView();
  const m = audio();
  seq = null;
  if (m) {
    m.setLevel(LEVEL);
    for (const n of Object.keys(CLOUDS)) m.cloud(n, CLOUDS[n]); // any not rendered yet: now, not mid-animation
    m.prepare(scene.events);
    seq = new Sequencer(m, scene.events, CLOUDS);
  }
  started = true;
  el.start.hidden = true;
  el.replay.disabled = false;
  el.save.disabled = true;
  el.another.hidden = false;
  el.status.textContent = '';
  watch.reset();
  loop.start();
  showStage();
}

async function loadImage(src) {
  const img = new Image();
  img.decoding = 'async';
  img.src = src;
  if (img.decode) await img.decode(); else await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
  return img;
}

async function onFile(input) {
  const file = input.files && input.files[0];
  input.value = ''; // so the same photo can be picked again
  if (!file) return;
  el.status.textContent = 'Opening the photo…';
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    pic = makePicture(img, img.naturalWidth, img.naturalHeight, { label: 'Your photo' });
    begin();
  } catch {
    el.status.textContent = 'This file could not be opened as a picture in this browser. JPEG and PNG photos work everywhere.';
  } finally {
    URL.revokeObjectURL(url);
  }
}

el.file.addEventListener('change', () => onFile(el.file));
el.file2.addEventListener('change', () => onFile(el.file2));

el.sample.addEventListener('click', async () => {
  const s = SAMPLES[sampleAt++ % SAMPLES.length];
  try {
    const img = await loadImage(s.file);
    pic = makePicture(img, img.naturalWidth || 512, img.naturalHeight || 512, s);
    begin();
  } catch {
    el.status.textContent = 'The sample picture did not load. Try a photo instead.';
  }
});

el.replay.addEventListener('click', () => { if (started) begin(); });

el.save.addEventListener('click', async () => {
  el.save.disabled = true;
  try { await saveCanvas(scene.exportImage(1080), 'soap-mosaic.png'); } finally { el.save.disabled = false; }
});

el.sound.addEventListener('click', () => {
  muted = !muted;
  el.sound.setAttribute('aria-pressed', String(!muted));
  el.sound.textContent = muted ? 'Sound: off' : 'Sound: on';
  const m = audio();
  if (m) m.setMuted(muted);
  whenAudio((mm) => mm.setMuted(muted));
});

setCounter();
