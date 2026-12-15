// Sound for the toys: a Web Audio version of the synth the videos use (visuals/lib/synth.mjs). The same additive
// voices (sine partials with exponential decays) are rendered once per pitch into small buffers and then played on
// time. The hiss of the soap cuts is a cloud of hundreds of tiny 'tick' grains a second, as in visuals/lib/grain.mjs;
// here each cloud is rendered once into a looping buffer and slices of it are played. Everything is mixed with the
// same short echo as the videos and a tanh soft clip. Nothing is loaded from the network.

const VOICES = {
  // len (s), decay (1/s), partials [ratio, gain, extra decay]
  pluck: { len: 1.6, decay: 3.2, partials: [[1, 1, 0], [2, 0.45, 4], [3, 0.22, 7], [4, 0.1, 10]] },
  bell: { len: 2.5, decay: 1.8, partials: [[1, 1, 0], [2.76, 0.35, 2], [5.4, 0.18, 5], [8.93, 0.08, 9]] },
  marimba: { len: 1.2, decay: 5, partials: [[1, 1, 0], [3.93, 0.3, 14], [9.2, 0.08, 30]] },
  tick: { len: 0.12, decay: 40, partials: [[1, 1, 0], [2.5, 0.4, 20]] },
  boom: { len: 1.2, decay: 4, partials: [[1, 1, 0], [1.5, 0.3, 6]], sweep: -0.5 },
  pad: { len: 4, decay: 0.6, partials: [[1, 1, 0], [2, 0.3, 0.5], [3, 0.12, 1]], attack: 0.4 },
};
const SYNTH_GAIN = 0.5; // the synth's default gain in the videos
const mtof = (m) => 440 * 2 ** ((m - 69) / 12);
const ftom = (f) => 69 + 12 * Math.log2(f / 440);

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

// one decaying sine partial added into d[from ..], wrapping around n (for seamless loops) when wrap is set
function addPartial(d, n, from, len, f, sr, decay, gain, atk, sweep, wrap) {
  const w = (2 * Math.PI * f) / sr;
  const r = Math.exp(-decay / sr);
  let env = gain;
  if (sweep) {
    for (let k = 0; k < len; k++) {
      const e = k < atk ? (env * k) / atk : env;
      if (env < 1e-4 * gain && k > atk) break;
      let o = from + k;
      if (o >= n) { if (!wrap) break; o -= n; }
      d[o] += Math.sin(w * k * (1 + (sweep * k) / sr)) * e;
      env *= r;
    }
    return;
  }
  // sine by recurrence: y[k+1] = 2 cos(w) y[k] - y[k-1]
  const c2 = 2 * Math.cos(w);
  let y0 = 0;
  let ym1 = -Math.sin(w);
  for (let k = 0; k < len; k++) {
    const e = k < atk ? (env * k) / atk : env;
    if (env < 1e-4 * gain && k > atk) break;
    let o = from + k;
    if (o >= n) { if (!wrap) break; o -= n; }
    d[o] += y0 * e;
    const y1 = c2 * y0 - ym1;
    ym1 = y0;
    y0 = y1;
    env *= r;
  }
}

export class Mixer {
  constructor(ctx) {
    this.ctx = ctx;
    this.notes = new Map();
    this.clouds = new Map();
    this.live = 0; // sources currently playing
    this.maxLive = 72;
    // voices -> input -> (dry + two echoes, as the videos' aecho 70|140 ms 0.22|0.12) -> pre -> tanh -> out
    this.input = ctx.createGain();
    this.pre = ctx.createGain();
    for (const [dt, g] of [[0.07, 0.22], [0.14, 0.12]]) {
      const d = ctx.createDelay(0.5);
      d.delayTime.value = dt;
      const dg = ctx.createGain();
      dg.gain.value = g;
      this.input.connect(d); d.connect(dg); dg.connect(this.pre);
    }
    this.input.connect(this.pre);
    this.shaper = ctx.createWaveShaper();
    const N = 2049;
    const curve = new Float32Array(N);
    for (let i = 0; i < N; i++) curve[i] = Math.tanh(3 * ((2 * i) / (N - 1) - 1)); // input x in -1..1 -> tanh(3x)
    this.shaper.curve = curve;
    this.out = ctx.createGain();
    this.pre.connect(this.shaper); this.shaper.connect(this.out); this.out.connect(ctx.destination);
    this.setLevel(1);
    this.muted = false;
  }

  // overall loudness: small signals come out about `x` times louder, big ones are soft-clipped
  setLevel(x) { this.pre.gain.value = x / 3; }

  setMuted(m) {
    this.muted = m;
    this.out.gain.setTargetAtTime(m ? 0 : 1, this.ctx.currentTime, 0.03);
  }

  // a mono buffer of one note of a voice; pitches are rounded to an eighth of a semitone for the cache
  note(voice, freq) {
    const m = Math.round(ftom(freq) * 8) / 8;
    const key = voice + m;
    let b = this.notes.get(key);
    if (b) return b;
    const v = VOICES[voice] || VOICES.pluck;
    const sr = this.ctx.sampleRate;
    const n = Math.max(1, Math.floor(v.len * sr));
    b = this.ctx.createBuffer(1, n, sr);
    const d = b.getChannelData(0);
    const f0 = mtof(m);
    const atk = Math.max(1, (v.attack ?? 0.004) * sr);
    for (const [ratio, pg, extra] of v.partials) {
      const f = f0 * ratio;
      if (f > sr / 2.2) continue;
      addPartial(d, n, 0, n, f, sr, v.decay + extra, pg, atk, v.sweep || 0, false);
    }
    this.notes.set(key, b);
    return b;
  }

  // warm the note cache for a list of events (so nothing is rendered in the middle of an animation)
  prepare(events) {
    for (const e of events) if (e.voice) this.note(e.voice, e.freq || mtof(e.midi ?? 60));
  }

  // A stereo loop of 'tick' grains: `rate` grains a second at random pitches between lo and hi (log-uniform), each
  // with a random loudness (0.45..1) and a random place in the stereo field (+-spread). Grains near the end wrap
  // around to the start, so the buffer loops without a seam.
  cloud(name, { rate, lo, hi, spread = 0.4, seconds = 1.2, seed = 7 }) {
    let b = this.clouds.get(name);
    if (b) return b;
    const sr = this.ctx.sampleRate;
    const n = Math.floor(seconds * sr);
    b = this.ctx.createBuffer(2, n, sr);
    const L = b.getChannelData(0);
    const R = b.getChannelData(1);
    const v = VOICES.tick;
    const len = Math.floor(v.len * sr);
    const atk = Math.max(1, 0.004 * sr);
    const rng = mulberry32(seed);
    let t = -Math.log(1 - rng()) / rate;
    const tmp = new Float32Array(len);
    while (t < seconds) {
      const f0 = lo * (hi / lo) ** rng();
      const vel = 0.45 + 0.55 * rng();
      const pan = (rng() * 2 - 1) * spread;
      const gl = Math.cos(((pan + 1) * Math.PI) / 4);
      const gr = Math.sin(((pan + 1) * Math.PI) / 4);
      tmp.fill(0);
      for (const [ratio, pg, extra] of v.partials) {
        const f = f0 * ratio;
        if (f > sr / 2.2) continue;
        addPartial(tmp, len, 0, len, f, sr, v.decay + extra, pg * vel, atk, 0, false);
      }
      let o = Math.floor(t * sr);
      for (let k = 0; k < len; k++, o++) {
        if (o >= n) o -= n;
        L[o] += tmp[k] * gl;
        R[o] += tmp[k] * gr;
      }
      t -= Math.log(1 - rng()) / rate;
    }
    this.clouds.set(name, b);
    return b;
  }

  _panner(pan) {
    if (!this.ctx.createStereoPanner) return null;
    const p = this.ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan || 0));
    return p;
  }

  _track(src) {
    this.live++;
    src.onended = () => { this.live--; };
  }

  // ev: { voice, midi | freq, vel, pan, len? } played at audio time `when`
  play(ev, when) {
    if (this.live >= this.maxLive && !ev.must) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.note(ev.voice, ev.freq || mtof(ev.midi ?? 60));
    const g = this.ctx.createGain();
    const vel = (ev.vel ?? 0.8) * SYNTH_GAIN;
    g.gain.value = vel;
    src.connect(g);
    const p = this._panner(ev.pan);
    if (p) { g.connect(p); p.connect(this.input); } else g.connect(this.input);
    src.start(when);
    if (ev.len && ev.len < src.buffer.duration) {
      // cut long notes short when many are sounding at once
      g.gain.setValueAtTime(vel, when + ev.len * 0.6);
      g.gain.linearRampToValueAtTime(0, when + ev.len);
      src.stop(when + ev.len + 0.01);
    }
    this._track(src);
  }

  // ev: { cloud, dur, vel, pan }: a slice of a grain cloud with short fades, like a burst of hiss() grains
  playCloud(ev, when, spec) {
    const buf = this.cloud(ev.cloud, spec);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const g = this.ctx.createGain();
    const v = ev.vel * SYNTH_GAIN;
    const dur = Math.max(0.012, ev.dur);
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(v, when + 0.004);
    g.gain.setValueAtTime(v, when + dur);
    g.gain.setTargetAtTime(0, when + dur, 0.03); // the last grains ring out
    src.connect(g);
    const p = this._panner(ev.pan);
    if (p) { g.connect(p); p.connect(this.input); } else g.connect(this.input);
    src.start(when, Math.random() * buf.duration);
    src.stop(when + dur + 0.2);
    this._track(src);
  }

  // a cloud that loops for as long as the page wants it, with its loudness set from outside (see set())
  loop(name, spec) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.cloud(name, spec);
    src.loop = true;
    const g = this.ctx.createGain();
    g.gain.value = 0;
    src.connect(g); g.connect(this.input);
    src.start();
    return {
      set: (level) => g.gain.setTargetAtTime(level, this.ctx.currentTime, 0.04),
      stop: () => { try { src.stop(); } catch { /* already stopped */ } },
    };
  }
}

// Plays a list of timed events against an animation clock. Each frame the page calls pump(t) with the animation
// time; events due in the next `ahead` seconds are scheduled on the audio clock.
export class Sequencer {
  constructor(mixer, events, clouds = {}) {
    this.mixer = mixer;
    this.ev = events.slice().sort((a, b) => a.t - b.t);
    this.clouds = clouds;
    this.i = 0;
    this.base = null;
  }

  seek(t) {
    let lo = 0;
    let hi = this.ev.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.ev[m].t < t) lo = m + 1; else hi = m; }
    this.i = lo;
    this.base = null;
  }

  pump(t, ahead = 0.12) {
    const m = this.mixer;
    const ctx = m && m.ctx;
    if (!ctx || ctx.state !== 'running' || m.muted) {
      while (this.i < this.ev.length && this.ev[this.i].t < t) this.i++;
      this.base = null;
      return;
    }
    const want = ctx.currentTime + 0.05 - t;
    if (this.base === null || Math.abs(want - this.base) > 0.05) this.base = want;
    while (this.i < this.ev.length && this.ev[this.i].t <= t + ahead) {
      const e = this.ev[this.i++];
      const when = this.base + e.t;
      if (when < ctx.currentTime - 0.04) continue; // too late, skip it
      const at = Math.max(when, ctx.currentTime);
      if (e.cloud) m.playCloud(e, at, this.clouds[e.cloud]);
      else m.play(e, at);
    }
  }
}

// ---------- one shared AudioContext, started on the first tap or key press ----------
let shared = null;
const waiting = [];

export function audio() { return shared; }

// Call from inside a user gesture (tap, click, key). Creates or resumes the context; on iOS this has to happen in
// the gesture itself, and a silent one-sample buffer is played to fully unlock it.
export function unlockAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!shared) {
    let ctx;
    try { ctx = new AC({ latencyHint: 'interactive' }); } catch { ctx = new AC(); }
    shared = new Mixer(ctx);
  }
  const ctx = shared.ctx;
  if (ctx.state !== 'running') {
    const p = ctx.resume();
    if (p && p.then) p.then(() => flush(), () => {});
  }
  try {
    const b = ctx.createBuffer(1, 1, ctx.sampleRate);
    const s = ctx.createBufferSource();
    s.buffer = b; s.connect(ctx.destination); s.start(0);
  } catch { /* ignore */ }
  flush();
  return shared;
}

function flush() {
  if (!shared || shared.ctx.state !== 'running') return;
  while (waiting.length) waiting.shift()(shared);
}

// run fn(mixer) once the audio is running
export function whenAudio(fn) {
  if (shared && shared.ctx.state === 'running') fn(shared); else waiting.push(fn);
}

// unlock on any tap, click or key press, for as long as the context is not running
export function installAudioUnlock() {
  const h = () => unlockAudio();
  for (const ev of ['touchend', 'pointerup', 'click', 'keydown']) window.addEventListener(ev, h, { capture: true, passive: true });
  // a phone call or another app can suspend it; the next tap resumes it
  document.addEventListener('visibilitychange', () => {
    if (!shared) return;
    if (document.hidden) shared.ctx.suspend?.();
    else if (shared.ctx.state !== 'running') shared.ctx.resume?.().then(flush, () => {});
  });
}
