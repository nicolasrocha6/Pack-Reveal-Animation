// All sound is synthesised with Web Audio: no files to load or license.
//
//   music   a dark pad + a kick "heartbeat" that speeds up with the stream,
//           wind that rises with speed, and a resolve to major on the reveal
//   sfx     rip, card flicks on the deal, a tick per card through the gate,
//           the gate snapping on, the fake-stop buzz, the landing, the reveal

let ctx = null;
let master, bus, send, noiseBuf;
let muted = localStorage.getItem('lightsout-muted') === '1';

export const isMuted = () => muted;
export const audioState = () => ctx?.state ?? 'none';

/** Freeze all sound (the page is paused, e.g. scrolled out of view). */
export function setSuspended(s) {
  if (!ctx) return;
  if (s) ctx.suspend().catch(() => {});
  else if (ctx.state !== 'running') ctx.resume().catch(() => {});
}

export function setMuted(m) {
  muted = m;
  localStorage.setItem('lightsout-muted', m ? '1' : '0');
  if (master) master.gain.setTargetAtTime(m ? 0 : 0.9, ctx.currentTime, 0.05);
}

let primed = false;
let silentEl = null;
const listeners = new Set();

/** Called whenever audio becomes allowed or blocked (for the sound button). */
export function onAudioState(cb) {
  listeners.add(cb);
}
const notify = () => listeners.forEach((cb) => cb(audioState()));

// A short silent WAV, built in memory
function silentWavUrl() {
  const n = 2205; // 0.05 s at 44.1 kHz
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o, t) => [...t].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 44100, true); v.setUint32(28, 88200, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

/**
 * Must run inside a user gesture (browsers block audio until then).
 * Called on pointerdown, touchend and click: iOS only accepts some of them.
 */
export function unlock() {
  // iOS 16.4+: play like media, so the ringer's silent switch doesn't mute us
  try {
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
  } catch {}
  // Older iOS: a playing <audio> element switches the page to media playback,
  // which also lets Web Audio through when the ringer is on silent
  if (!silentEl) {
    silentEl = document.createElement('audio');
    silentEl.src = silentWavUrl();
    silentEl.loop = true;
    silentEl.setAttribute('playsinline', '');
    silentEl.setAttribute('x-webkit-airplay', 'deny');
  }
  if (silentEl.paused) silentEl.play().catch(() => {});
  if (!ctx) {
    init();
    ctx.onstatechange = notify;
  }
  // 'suspended' before the first gesture, 'interrupted' after a call or switching apps
  if (ctx.state !== 'running') ctx.resume().then(notify).catch(() => {});
  // iOS only fully wakes the output when something actually plays inside the gesture
  if (!primed) {
    const b = ctx.createBufferSource();
    b.buffer = ctx.createBuffer(1, 1, 22050);
    b.connect(ctx.destination);
    b.start(0);
    primed = true;
  }
}

function init() {
  ctx = new AudioContext();
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -16;
  comp.ratio.value = 4;
  comp.attack.value = 0.004;
  comp.release.value = 0.2;
  master = ctx.createGain();
  master.gain.value = muted ? 0 : 0.9;
  master.connect(comp).connect(ctx.destination);
  bus = ctx.createGain();
  bus.connect(master);

  noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

  // Simple reverb from a decaying noise impulse
  const verb = ctx.createConvolver();
  const len = ctx.sampleRate * 2.6;
  const ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const ch = ir.getChannelData(c);
    for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
  }
  verb.buffer = ir;
  send = ctx.createGain();
  send.gain.value = 0.5;
  send.connect(verb).connect(master);
}

const ready = () => ctx && ctx.state === 'running';

/** Route a node to the mix, with some of it sent to the reverb. */
function out(node, wet = 0) {
  node.connect(bus);
  if (wet > 0) {
    const g = ctx.createGain();
    g.gain.value = wet;
    node.connect(g).connect(send);
  }
}

function env(g, t, peak, attack, decay) {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
}

function tone(freq, { type = 'sine', t = ctx.currentTime, vol = 0.2, attack = 0.005, decay = 0.2, to = null, wet = 0, lp = null } = {}) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + attack + decay);
  const g = ctx.createGain();
  env(g, t, vol, attack, decay);
  let n = o.connect(g);
  if (lp) {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = lp;
    n = n.connect(f);
  }
  out(n, wet);
  o.start(t);
  o.stop(t + attack + decay + 0.05);
}

function noise({ t = ctx.currentTime, vol = 0.2, attack = 0.002, decay = 0.1, type = 'bandpass', freq = 2000, to = null, q = 1, wet = 0 } = {}) {
  const s = ctx.createBufferSource();
  s.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.setValueAtTime(freq, t);
  if (to) f.frequency.exponentialRampToValueAtTime(to, t + attack + decay);
  f.Q.value = q;
  const g = ctx.createGain();
  env(g, t, vol, attack, decay);
  out(s.connect(f).connect(g), wet);
  s.start(t, Math.random() * 1.5);
  s.stop(t + attack + decay + 0.05);
}

const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);

// --- Sound effects ---------------------------------------------------------

export const sfx = {
  tear(p) {
    if (!ready()) return;
    noise({ vol: 0.09, decay: 0.05, type: 'highpass', freq: 1800 + p * 3500, q: 0.7 });
  },
  rip() {
    if (!ready()) return;
    noise({ vol: 0.45, attack: 0.01, decay: 0.4, freq: 700, to: 5200, q: 0.8, wet: 0.2 });
    tone(110, { vol: 0.5, decay: 0.3, to: 38 });
  },
  flick(i = 0) {
    if (!ready()) return;
    noise({ vol: 0.1, attack: 0.008, decay: 0.07, freq: 1400 + (i % 5) * 300, to: 4200, q: 1.4 });
  },
  gateOn() {
    if (!ready()) return;
    const t = ctx.currentTime;
    noise({ t, vol: 0.35, decay: 0.03, type: 'highpass', freq: 3000 });
    tone(55, { t, type: 'sawtooth', vol: 0.3, decay: 0.7, lp: 400 });
    tone(110, { t: t + 0.02, type: 'square', vol: 0.05, decay: 0.5, lp: 900, wet: 0.3 });
  },
  /** One card through the gate. Brighter and tighter at speed, a heavy clack when slow. */
  tick(spd) {
    if (!ready()) return;
    const t = ctx.currentTime;
    noise({ t, vol: 0.22 - spd * 0.08, decay: 0.022, freq: 3200 + spd * 2600, q: 2.5 });
    tone(1600 + spd * 1100, { t, type: 'square', vol: 0.025, decay: 0.015 });
    if (spd < 0.35) {
      tone(240, { t, type: 'triangle', vol: 0.22 * (1 - spd * 2), decay: 0.08, to: 150, wet: 0.15 });
    }
  },
  /** The light stuttering during a fake stop. */
  buzz() {
    if (!ready()) return;
    tone(98, { type: 'sawtooth', vol: 0.14, decay: 0.12, lp: 1200 });
    noise({ vol: 0.06, decay: 0.08, type: 'highpass', freq: 5000 });
  },
  /** The landing: a boom, a crash and a hit that grows with rarity. */
  impact(tier) {
    if (!ready()) return;
    const t = ctx.currentTime;
    tone(150, { t, vol: 0.9, attack: 0.003, decay: 0.7, to: 36 });
    noise({ t, vol: 0.25 + tier * 0.05, attack: 0.003, decay: 1.1 + tier * 0.15, type: 'lowpass', freq: 7000, to: 600, wet: 0.5 });
    const root = 57; // A3
    const notes = [0, 7, 12, 16, 19, 24].slice(0, 2 + Math.ceil(tier * 0.8));
    notes.forEach((n, i) => {
      tone(midi(root + n), { t, type: 'sawtooth', vol: 0.06, attack: 0.01, decay: 1.4, lp: 1600 + tier * 500, wet: 0.5 });
      if (tier >= 3) tone(midi(root + n + 12), { t: t + 0.02 * i, vol: 0.04, decay: 1.6, wet: 0.6 });
    });
  },
  /** The value counter rolling: a soft mechanical click that rises as it climbs. */
  count(p) {
    if (!ready()) return;
    const t = ctx.currentTime;
    noise({ t, vol: 0.05, decay: 0.018, freq: 2600 + p * 2400, q: 3 });
    tone(900 + p * 900, { t, type: 'triangle', vol: 0.03, decay: 0.03 });
  },
  /** The value lands: a bright two-note chime, fuller for rarer cards. */
  cash(tier) {
    if (!ready()) return;
    const t = ctx.currentTime;
    tone(midi(88), { t, type: 'triangle', vol: 0.08, decay: 0.5, wet: 0.5 });
    tone(midi(95), { t: t + 0.06, type: 'triangle', vol: 0.08, decay: 0.9 + tier * 0.15, wet: 0.6 });
    if (tier >= 3) tone(midi(100), { t: t + 0.12, vol: 0.04, decay: 1.2, wet: 0.7 });
    noise({ t, vol: 0.05, decay: 0.12, type: 'highpass', freq: 6000 });
  },
  /** The flip: an arpeggio that climbs higher and longer the rarer the card. */
  reveal(tier) {
    if (!ready()) return;
    const t = ctx.currentTime;
    const scale = [0, 4, 7, 11, 12, 16, 19, 23, 24, 28];
    const count = 3 + tier;
    for (let i = 0; i < count; i++) {
      tone(midi(69 + scale[i]), { t: t + i * 0.07, type: 'triangle', vol: 0.09, attack: 0.005, decay: 0.9, wet: 0.6 });
    }
    if (tier >= 4) {
      for (let i = 0; i < 12; i++) {
        tone(midi(93 + scale[i % 6]), { t: t + 0.4 + i * 0.045, vol: 0.025, decay: 0.4, wet: 0.8 });
      }
    }
  },
};

// --- Music -----------------------------------------------------------------

const music = { on: false, nodes: [], timer: null, next: 0, beat: 0, spd: 0 };
// A minor pad: A1 sub, A2, C3, E3
const PAD = [33, 45, 48, 52];

export function startMusic() {
  if (!ctx || music.on) return;
  // The context may still be waking up from the tap: start as soon as it is
  if (ctx.state !== 'running') {
    ctx.resume().then(() => ctx.state === 'running' && startMusic()).catch(() => {});
    return;
  }
  music.on = true;
  const t = ctx.currentTime;

  const padF = ctx.createBiquadFilter();
  padF.type = 'lowpass';
  padF.frequency.value = 280;
  padF.Q.value = 2;
  const padG = ctx.createGain();
  padG.gain.setValueAtTime(0.0001, t);
  padG.gain.exponentialRampToValueAtTime(0.11, t + 1.5);
  padF.connect(padG);
  out(padG, 0.35);
  const oscs = [];
  PAD.forEach((n) => {
    [-7, 7].forEach((cents) => {
      const o = ctx.createOscillator();
      o.type = n === 33 ? 'sine' : 'sawtooth';
      o.frequency.value = midi(n);
      o.detune.value = cents;
      o.connect(padF);
      o.start(t);
      oscs.push({ o, n });
    });
  });

  // Wind: rushes with speed
  const wind = ctx.createBufferSource();
  wind.buffer = noiseBuf;
  wind.loop = true;
  const windF = ctx.createBiquadFilter();
  windF.type = 'bandpass';
  windF.frequency.value = 500;
  windF.Q.value = 0.9;
  const windG = ctx.createGain();
  windG.gain.value = 0;
  out(wind.connect(windF).connect(windG), 0.2);
  wind.start(t);

  music.nodes = { padF, padG, oscs, wind, windF, windG };
  music.next = t + 0.6;
  music.beat = 0;
  music.timer = setInterval(schedule, 25);
}

/** Kick + hats, scheduled just ahead of time; tempo follows the stream. */
function schedule() {
  if (!music.on || !ready()) return;
  while (music.next < ctx.currentTime + 0.12) {
    const t = music.next;
    const spd = music.spd;
    const bpm = 76 + spd * 84;
    const step = 60 / bpm / 2; // eighth notes
    if (music.beat % 2 === 0) {
      tone(140, { t, vol: 0.55, attack: 0.002, decay: 0.32, to: 42 });
      // Slow = heartbeat: a second, softer thump right after
      if (spd < 0.2) tone(120, { t: t + 0.17, vol: 0.32, attack: 0.002, decay: 0.25, to: 40 });
    } else if (spd > 0.2) {
      noise({ t, vol: 0.05 + spd * 0.05, decay: 0.035, type: 'highpass', freq: 7500 });
    }
    music.beat++;
    music.next += step;
  }
}

/** 0..1 speed of the stream: opens the pad, raises the wind, pushes the tempo. */
export function setIntensity(spd) {
  if (!music.on) return;
  music.spd = spd;
  const t = ctx.currentTime;
  const { padF, windF, windG } = music.nodes;
  padF.frequency.setTargetAtTime(280 + spd * 1400, t, 0.1);
  windF.frequency.setTargetAtTime(450 + spd * 3200, t, 0.08);
  windG.gain.setTargetAtTime(spd * 0.16, t, 0.08);
}

/** The landing: the beat drops out and the pad turns from minor to major. */
export function resolveMusic() {
  if (!music.on) return;
  clearInterval(music.timer);
  music.timer = null;
  const t = ctx.currentTime;
  const { padF, padG, oscs, windG } = music.nodes;
  windG.gain.setTargetAtTime(0, t, 0.1);
  oscs.forEach(({ o, n }) => {
    if (n === 48) o.frequency.setTargetAtTime(midi(49), t + 0.3, 0.15); // C → C#
  });
  padF.frequency.cancelScheduledValues(t);
  padF.frequency.setTargetAtTime(2600, t, 0.2);
  padF.frequency.setTargetAtTime(700, t + 1.5, 1.2);
  padG.gain.cancelScheduledValues(t);
  padG.gain.setTargetAtTime(0.16, t, 0.1);
  padG.gain.setTargetAtTime(0.05, t + 2, 1.5);
}

export function stopMusic(fade = 0.6) {
  if (!music.on) return;
  music.on = false;
  clearInterval(music.timer);
  music.timer = null;
  const t = ctx.currentTime;
  const { padG, oscs, wind, windG } = music.nodes;
  padG.gain.cancelScheduledValues(t);
  padG.gain.setTargetAtTime(0.0001, t, fade / 4);
  windG.gain.setTargetAtTime(0, t, fade / 4);
  oscs.forEach(({ o }) => o.stop(t + fade + 0.1));
  wind.stop(t + fade + 0.1);
  music.spd = 0;
}
