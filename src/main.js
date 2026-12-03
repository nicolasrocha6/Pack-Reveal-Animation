import * as THREE from 'three';
import gsap from 'gsap';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

import { TIERS, loadAll } from './textures.js';
import { createCard, setCardLit, setCardDetail, setCardOpacity, disposeCard, CARD_W, CARD_H } from './card.js';
import { createPack, resetPack, setTear, tearHead, PACK_W, TEAR_Y } from './pack.js';
import { createBank, setBank, disposeBank, Sparks, GrainShader, createLightPool } from './fx.js';
import { buildCounter, playCounter } from './value.js';
import { unlock, sfx, startMusic, setIntensity, resolveMusic, stopMusic, isMuted, setMuted, audioState, onAudioState, setSuspended } from './audio.js';

const $ = (id) => document.getElementById(id);
const BG = new THREE.Color('#07070b');
const FLOOR_Y = -CARD_H / 2 - 0.35;
const TOP = CARD_H / 2 + 1.35; // height of the overhead light fixture
const haptic = (p) => navigator.vibrate?.(p);
// Smooth pseudo-noise in -1..1: camera sway and shake without per-frame jitter
const wobble = (t, seed) =>
  Math.sin(t * 1.7 + seed) * 0.5 + Math.sin(t * 2.9 + seed * 1.3) * 0.3 + Math.sin(t * 5.3 + seed * 2.1) * 0.2;
// Frame-rate independent easing toward a target
const damp = (a, b, rate, dt) => THREE.MathUtils.lerp(a, b, 1 - Math.exp(-rate * dt));

// --- Renderer / scene ------------------------------------------------------

const canvas = $('scene');
// No antialiasing on the canvas itself: everything is drawn offscreen by the
// composer (which has its own MSAA), so canvas MSAA would be paid for and unused
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });

// Render resolution. Pixels are most of the cost here (bloom, MSAA, and the
// foil shading all scale with them), and on a retina screen 1.5x with MSAA
// looks as clean as 2x for about half the GPU time. If frames still run
// slow, quality steps down further (see adaptQuality in the loop).
// ?record: rendering a video frame by frame (tools/record.mjs). Full
// resolution and MSAA, no adaptive step-down: speed doesn't matter there.
const RECORD = new URLSearchParams(location.search).has('record');
// When recording, time is whatever the recorder says it is: every step is
// exactly one video frame, however long the frame takes to draw and capture
const virtual = { ms: 0 };
if (RECORD) {
  performance.now = () => virtual.ms;
  gsap.ticker.remove(gsap.updateRoot);
}
const QUALITY = RECORD
  ? [{ pr: devicePixelRatio, samples: 4 }]
  : devicePixelRatio > 1.25
  ? [{ pr: 1.5, samples: 2 }, { pr: 1.25, samples: 2 }, { pr: 1, samples: 4 }, { pr: 0.85, samples: 2 }]
  : [{ pr: 1, samples: 4 }, { pr: 1, samples: 2 }, { pr: 0.85, samples: 2 }];
let quality = 0;
renderer.setPixelRatio(Math.min(devicePixelRatio, QUALITY[0].pr));
document.body.classList.toggle('record', RECORD);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
scene.background = BG;
scene.fog = new THREE.FogExp2(BG, 0.032);

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(buildEnvScene(), 0.02).texture;

// A dark "studio" made of a few strip lights: gives foil crisp streak highlights
function buildEnvScene() {
  const env = new THREE.Scene();
  env.background = new THREE.Color(0x050507);
  const strip = (w, h, color, k, pos, rot) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k), side: THREE.DoubleSide })
    );
    m.position.set(...pos);
    m.rotation.set(...rot);
    env.add(m);
  };
  strip(1.2, 9, 0xffffff, 4, [-6, 1, 2], [0, Math.PI / 2.6, 0]); // tall left softbox
  strip(0.6, 9, 0xdfe6ff, 3, [6, 1, 1], [0, -Math.PI / 2.4, 0]); // thin right strip
  strip(10, 0.8, 0xffffff, 2.2, [0, 6, 0], [Math.PI / 2, 0, 0]); // overhead bar
  strip(8, 3, 0x5a2bff, 0.6, [0, -1, -7], [0, 0, 0]); // violet back wash
  strip(4, 2, 0xffffff, 0.8, [0, 2, 8], [0, Math.PI, 0]); // soft front fill
  return env;
}

// Near plane not too close: depth precision on the distant cards depends on it
const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.3, 100);

// Camera rig: tween `view`, the loop applies it (with aspect fit + shake)
const VIEWS = {
  idle: { pos: [0, 0.15, 8.2], target: [0, 0, 0] },
};
const view = {
  pos: new THREE.Vector3(...VIEWS.idle.pos),
  target: new THREE.Vector3(...VIEWS.idle.target),
};

// Animated scalar state, applied every frame
const world = {
  hemi: 0.55,
  flash: 1, // pointer-driven "flashlight"
  bankSpot: 0,
  bloom: 0.55,
  whiteout: 0,
  shake: 0,
  glow: 0,
  fov: 35,
  follow: 0, // 0 = camera on its tweened path, 1 = stream camera
  runway: 0,
  gate: 0, // the gate light
  gateFlick: 1,
  gateBoost: 1,
  push: 0, // stream camera creeping in
  fog: 0.032,
  tilt: 0, // how much the revealed card follows the pointer
  layout: 0, // 0 = camera centred, 1 = framed beside / above the result panel
};
const packIntro = { y: 0 }; // offset for the pack sliding in
// Where the revealed card sits on screen, as a projection offset in pixels
// (blended in by world.layout), so it can share the screen with the result panel
const stage = { offX: 0, offY: 0 };

// --- Lights ----------------------------------------------------------------

const hemi = new THREE.HemisphereLight(0x8a8cff, 0x12081c, 1);
const rim = new THREE.DirectionalLight(0x6d5cff, 1.2);
rim.position.set(3, 4, -6);
const key = new THREE.DirectionalLight(0xdfe4ff, 1);
key.position.set(-4, 5, 5);

const flash = new THREE.SpotLight(0xffffff, 0, 25, 0.6, 1, 1.3);
flash.position.set(0, 1, 6);
const flashTarget = new THREE.Object3D();
flash.target = flashTarget;

const bankSpot = new THREE.SpotLight(0xffffff, 0, 14, 0.5, 0.55, 1.2);
const bankTarget = new THREE.Object3D();
bankSpot.target = bankTarget;
bankSpot.position.set(0, TOP - 0.05, 1.2);

const burst = new THREE.PointLight(0xffffff, 0, 8, 1.6);
burst.position.set(0, TEAR_Y + 0.3, 0.6);

scene.add(hemi, rim, key, flash, flashTarget, bankSpot, bankTarget, burst);

// --- Floor -----------------------------------------------------------------

const mirror = new Reflector(new THREE.PlaneGeometry(80, 80), {
  textureWidth: Math.floor(innerWidth * 0.5),
  textureHeight: Math.floor(innerHeight * 0.5),
  color: 0x8a8a96,
});
mirror.rotation.x = -Math.PI / 2;
mirror.position.y = FLOOR_Y;

const floorTint = new THREE.Mesh(
  new THREE.PlaneGeometry(80, 80),
  new THREE.MeshBasicMaterial({ color: BG, transparent: true, opacity: 0.88 })
);
floorTint.rotation.x = -Math.PI / 2;
floorTint.position.y = FLOOR_Y + 0.002;

// Coloured pool of light under the hero (heartbeat tease)
const floorGlow = createLightPool(5.4);
floorGlow.position.y = FLOOR_Y + 0.01;

scene.add(mirror, floorTint, floorGlow);

const sparks = new Sparks();
scene.add(sparks.points);

// --- Post ------------------------------------------------------------------

// Post-processing renders offscreen, where the canvas's own antialiasing doesn't
// apply: give the buffer its own MSAA so card edges stay clean, not stair-stepped
const msaa = new THREE.WebGLRenderTarget(innerWidth, innerHeight, {
  type: THREE.HalfFloatType,
  samples: QUALITY[0].samples,
});
const composer = new EffectComposer(renderer, msaa);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.22, 0.35, 1.0);
composer.addPass(bloom);
composer.addPass(new OutputPass());
const grain = new ShaderPass(GrainShader);
composer.addPass(grain);

// --- State -----------------------------------------------------------------

let tx, pack;
let state = 'loading';
let cards = [];
let hero = null;
let master = null;
let plan = null;
const pointer = new THREE.Vector2(); // -1..1, smoothed in the loop
const pointerRaw = new THREE.Vector2();
const rip = { active: false, dir: 0, progress: 0, x0: 0, t0: 0, lastEmit: 0 };

// --- The stream ------------------------------------------------------------
// Cards pour out of the dark along a long curving track, through one fixed
// light (the gate) and off past the camera. The stream slows down, and
// whichever card stops in the light is yours.

const SP = 2.4; // spacing between cards along the track
const DIM = 0.1; // how lit a card out of the light is
// Cards further up the line sink into the dark, so only the next few read
const depthFade = (s) => Math.exp(-Math.max(0, s - SP) / 10);
const WINDOW = 44; // how far up the track cards are drawn

// Downstream (whips off past the camera) → gate at the origin → upstream,
// snaking up the screen into the dark so a long line fits a portrait phone
const trackCurve = new THREE.CatmullRomCurve3(
  [
    [6.8, 0.6, 10.5], [4.6, 0.1, 6.4], [2.1, 0, 2.8], [0, 0, 0],
    [2.37, 1.06, -4.68], [4.37, 2.75, -9.21], [5.04, 5.14, -15.11], [4.62, 8.07, -21.02],
    [5.78, 11.95, -27.16], [10.26, 15.91, -32.23], [15.5, 19.93, -36.71], [19.33, 23.89, -41.57],
  ].map((a) => new THREE.Vector3(...a)),
  false,
  'centripetal'
);

// Arc-length table; s = 0 at the gate, s > 0 upstream
const TRACK = (() => {
  const N = 1600;
  const pts = trackCurve.getSpacedPoints(N);
  let gi = 0, best = Infinity;
  pts.forEach((p, i) => {
    const d = p.lengthSq();
    if (d < best) { best = d; gi = i; }
  });
  const ds = trackCurve.getLength() / N;
  return { pts, ds, gi, min: -gi * ds, max: (N - gi) * ds };
})();

function trackAt(s, out = new THREE.Vector3()) {
  const n = TRACK.pts.length - 1;
  const f = THREE.MathUtils.clamp(TRACK.gi + s / TRACK.ds, 0, n);
  const i = Math.min(Math.floor(f), n - 1);
  return out.copy(TRACK.pts[i]).lerp(TRACK.pts[i + 1], f - i);
}

// Camera beside the gate, looking up the track into the dark
const SCAM_POS = new THREE.Vector3(-2.2, 1.4, 6.6);
const SCAM_TGT = new THREE.Vector3(2.0, 1.9, -6);

function fitScale() {
  return Math.max(1, 0.68 / camera.aspect);
}
// Where the stream camera sits once fitted to the screen (cards turn to face it)
function streamCamRef(out = new THREE.Vector3()) {
  return out.copy(SCAM_POS).sub(SCAM_TGT).multiplyScalar(Math.sqrt(fitScale())).add(SCAM_TGT);
}

const stream = {
  on: false,
  S: 0, // how far the stream has travelled; card j sits at s = j*SP - S
  prevS: 0,
  v: 0,
  spd: 0, // 0..1
  idx: 0,
  near: 0, // how centred the nearest card is in the gate
  lock: false,
  gateColor: new THREE.Color('#ffffff'),
};

const streamCam = {
  pos: new THREE.Vector3(),
  target: new THREE.Vector3(),
  update(dt, t) {
    const spd = stream.spd;
    this.target.copy(SCAM_TGT);
    this.target.y += Math.sin(t * 0.6) * 0.08;
    // Creep in as the stream slows; handheld sway; buffeting at speed
    this.pos.copy(SCAM_POS).lerp(SCAM_TGT, world.push * 0.18);
    this.pos.x += Math.sin(t * 0.7) * 0.12 + wobble(t * 7, 3) * 0.035 * spd;
    this.pos.y += Math.sin(t * 0.9 + 1.3) * 0.08 + wobble(t * 7, 7) * 0.035 * spd;
  },
};

// The gate: one overhead fixture + cone, tinted by whatever card is in it
const gate = createBank('#ffffff', TOP - FLOOR_Y + 0.6, 1.75);
gate.position.set(0, TOP, 0);
gate.visible = false;
scene.add(gate);

// Runway lights: two rows along the track. Each card heats the lights under
// it in its own colour, and the heat fades slowly, so fast cards leave trails.
const runway = (() => {
  const STEP = 0.45;
  const HALF = 1.45;
  const s0 = TRACK.min + 0.3;
  const s1 = Math.min(TRACK.max - 0.3, WINDOW + 6);
  const n = Math.floor((s1 - s0) / STEP) + 1;
  const sOf = new Float32Array(n);
  const heat = new Float32Array(n * 3);
  const mesh = new THREE.InstancedMesh(
    new THREE.CircleGeometry(0.075, 12).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ toneMapped: false, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
    n * 2
  );
  const m = new THREE.Matrix4();
  const p = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), nrm = new THREE.Vector3();
  const black = new THREE.Color(0, 0, 0);
  for (let k = 0; k < n; k++) {
    const s = s0 + k * STEP;
    sOf[k] = s;
    trackAt(s, p);
    trackAt(s + 0.1, a).sub(trackAt(s - 0.1, b));
    nrm.set(a.z, 0, -a.x).normalize();
    [1, -1].forEach((side, q) => {
      mesh.setMatrixAt(k * 2 + q, m.makeTranslation(p.x + nrm.x * HALF * side, FLOOR_Y + p.y + 0.015, p.z + nrm.z * HALF * side));
      mesh.setColorAt(k * 2 + q, black);
    });
  }
  mesh.frustumCulled = false;
  scene.add(mesh);

  const base = new THREE.Color(0.22, 0.2, 0.42);
  const c = new THREE.Color();
  return {
    reset() {
      heat.fill(0);
    },
    update(dt) {
      const decay = Math.exp(-dt * 3.2);
      for (let i = 0; i < heat.length; i++) heat[i] *= decay;
      if (stream.on) {
        cards.forEach((card, j) => {
          const ud = card.userData;
          if (ud.free || ud.gone || !card.visible) return;
          const k = Math.round((j * SP - stream.S - s0) / STEP);
          for (let q = k - 1; q <= k + 1; q++) {
            if (q < 0 || q >= n) continue;
            heat[q * 3] = Math.max(heat[q * 3], ud.color.r * ud.fade);
            heat[q * 3 + 1] = Math.max(heat[q * 3 + 1], ud.color.g * ud.fade);
            heat[q * 3 + 2] = Math.max(heat[q * 3 + 2], ud.color.b * ud.fade);
          }
        });
      }
      for (let k = 0; k < n; k++) {
        const g = Math.exp(-(sOf[k] * sOf[k]) / 3) * world.gate;
        c.copy(base);
        c.r += heat[k * 3] * 2.2 + stream.gateColor.r * g * 2;
        c.g += heat[k * 3 + 1] * 2.2 + stream.gateColor.g * g * 2;
        c.b += heat[k * 3 + 2] * 2.2 + stream.gateColor.b * g * 2;
        c.multiplyScalar(world.runway);
        mesh.setColorAt(k * 2, c);
        mesh.setColorAt(k * 2 + 1, c);
      }
      mesh.instanceColor.needsUpdate = true;
    },
  };
})();

const camRef = new THREE.Vector3();

/** Place every card on the track and light it by how close it is to the gate. */
function updateStream(dt, t) {
  const S = stream.S;
  const vRaw = (S - stream.prevS) / Math.max(dt, 1e-3);
  stream.prevS = S;
  stream.v += (vRaw - stream.v) * (1 - Math.exp(-dt * 10));
  const spd = THREE.MathUtils.clamp(Math.abs(stream.v) / 30, 0, 1);
  stream.spd = spd;

  // A tick each time a card crosses the gate
  const idx = Math.round(S / SP);
  if (idx !== stream.idx) {
    stream.idx = idx;
    haptic(spd > 0.4 ? 2 : 7);
    sfx.tick(spd);
  }

  streamCamRef(camRef);
  let near = 0;
  let nearColor = null;
  cards.forEach((c, j) => {
    const ud = c.userData;
    if (ud.free) return;
    const s = j * SP - S - ud.ds; // ds: this card's own drift along the line (the exit)
    c.visible = !ud.gone && ud.fade > 0.01 && s > TRACK.min + 0.5 && s < WINDOW;
    if (!c.visible) return;
    trackAt(s, c.position);
    const g = Math.exp(-(s * s) / 1.3); // in the light
    const spill = Math.exp(-(s * s) / 12) * 0.15; // neighbours catch a little
    if (g > near) { near = g; nearColor = ud.color; }
    // Lift into the light; bob when slow; lean back and flutter at speed
    c.position.y += g * 0.12 + Math.sin(t * 1.4 + j) * 0.04 * (1 - spd);
    const yaw = Math.atan2(camRef.x - c.position.x, camRef.z - c.position.z);
    c.rotation.set(
      -spd * 0.22 - g * 0.06,
      yaw + Math.sin(t * 7 + j * 1.7) * 0.06 * spd,
      Math.sin(t * 9 + j) * 0.05 * spd
    );
    ud.lit = Math.min(0.85, DIM * depthFade(s) + (0.8 - DIM) * g + spill) * ud.fade;
  });
  stream.near = near;
  if (nearColor && !stream.lock) stream.gateColor.lerp(nearColor, 1 - Math.exp(-dt * (6 + spd * 20)));
}

// --- Picking what's in the stream -------------------------------------------

function rollTier() {
  const total = TIERS.reduce((s, t) => s + t.weight, 0);
  let r = Math.random() * total;
  for (let i = 0; i < TIERS.length; i++) {
    r -= TIERS[i].weight;
    if (r <= 0) return i;
  }
  return 0;
}

// Rarity follows the odds exactly (re-rolling repeats would skew them away
// from commons); pickCard below is what avoids showing the same card twice
function pickTier() {
  const forced = $('force-tier').value;
  if (forced !== 'random') return +forced;
  return rollTier();
}

// Which card of that rarity you get; avoids repeating the last one when it can
let lastCard = null;
function pickCard(tier) {
  const pool = TIERS[tier].cards;
  const fresh = pool.filter((c) => c !== lastCard);
  const card = (fresh.length ? fresh : pool)[Math.floor(Math.random() * (fresh.length || pool.length))];
  lastCard = card;
  return card;
}

/**
 * How the reveal plays by rarity. Commons just turn over; the better the
 * card, the more it spins, the higher it rises and the bigger the flash.
 *   turns   full spins before the flip
 *   rise    how high it floats while spinning
 *   flash   whiteout on the flip
 */
const REVEAL = [
  { turns: 0, rise: 0, flash: 0 }, // Common
  { turns: 0, rise: 0, flash: 0.04 }, // Uncommon
  { turns: 1, rise: 0.1, flash: 0.1 }, // Rare
  { turns: 2, rise: 0.2, flash: 0.14 }, // Epic
  { turns: 2, rise: 0.3, flash: 0.2 }, // Legendary
  { turns: 3, rise: 0.45, flash: 0.28 }, // Grail
];

// The stream is richer than the real odds, so it always looks exciting
const STREAM_W = [30, 26, 20, 13, 7, 4];
function streamFiller() {
  const total = STREAM_W.reduce((a, b) => a + b, 0);
  let r = Math.random() * total;
  for (let i = 0; i < STREAM_W.length; i++) {
    r -= STREAM_W[i];
    if (r <= 0) return i;
  }
  return 0;
}
const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

/**
 * Speed profile: accelerate (power2.in), then a long slowdown (power3/4.out)
 * with matched velocity at the join. Two endings:
 *   fake  – it seems to stop on the card before yours, stutters, slips on
 *   crawl – the last card creeps into the light
 */
function buildStream(heroTier) {
  const fake = Math.random() < (heroTier >= 4 ? 0.7 : 0.55);
  const k = fake ? 3 : 4; // slowdown ease power + 1
  const T0 = 0.7;
  // RUN scales both how fast and how long it runs: 1.35 × 1.35 ≈ 1.7× the cards
  const RUN = 1.35;
  const T1 = (3.4 + heroTier * 0.15 + Math.random() * 0.5 + (fake ? 0 : 1.0)) * RUN;
  const S0 = -1.5 * SP;
  const PEAK = 26 * RUN; // units per second at full speed
  const ratio = 1 + (k / 2) * (T0 / T1);
  const guess = ((PEAK * T1) / k) * ratio;
  const H = Math.max(10, Math.round((S0 + guess) / SP) + (fake ? 1 : 0));
  const Sa = (fake ? H - 1 : H) * SP;
  const d1 = (Sa - S0) / ratio;
  const d0 = Sa - S0 - d1;
  const N = H + Math.ceil(WINDOW / SP) + 2;

  const seq = Array.from({ length: N }, () => streamFiller());
  // Big cards fly through while it's slowing: "was that it?"
  seq[H - randInt(3, 6)] = 5;
  seq[H - randInt(7, 10)] = 4;
  seq[H] = heroTier;
  if (fake) seq[H - 1] = heroTier <= 3 ? (Math.random() < 0.65 ? 5 : 4) : randInt(0, 1);
  else if (heroTier <= 3 && Math.random() < 0.7) seq[H + 1] = Math.random() < 0.6 ? 5 : 4; // the next one was huge
  return { seq, H, fake, k, T0, T1, S0, d0, Sa };
}

function setupRun() {
  const heroTier = pickTier();
  plan = buildStream(heroTier);
  plan.card = pickCard(heroTier);
  cards = plan.seq.map((t, j) => {
    const c = createCard(t, tx, j === plan.H ? plan.card.file : undefined);
    c.position.set(0, -0.25, -0.03 - Math.min(j, 16) * 0.004);
    c.visible = false; // hidden inside the pack until it's ripped
    Object.assign(c.userData, { ds: 0, fade: 1, free: false, gone: false });
    scene.add(c);
    return c;
  });
  hero = cards[plan.H];
}

function teardownRun() {
  master?.kill();
  gsap.globalTimeline.getChildren().forEach((t) => t.kill());
  cards.forEach((c) => {
    scene.remove(c);
    disposeCard(c);
  });
  cards = [];
  hero = null;
  sparks.clear();
  runway.reset();
  Object.assign(stream, { on: false, S: 0, prevS: 0, v: 0, spd: 0, idx: 0, near: 0, lock: false });
  stream.gateColor.set('#ffffff');
}

function toIdle() {
  teardownRun();
  stopMusic();
  resetPack(pack);
  setupRun();
  Object.assign(world, { hemi: 0.35, flash: 1, bankSpot: 0, bloom: 0.22, whiteout: 0, shake: 0, glow: 0, fov: 35, follow: 0, runway: 0, gate: 0, gateFlick: 1, gateBoost: 1, push: 0, fog: 0.032, tilt: 0, layout: 0 });
  view.pos.set(...VIEWS.idle.pos);
  view.target.set(...VIEWS.idle.target);
  gate.visible = false;
  gate.rotation.y = 0;
  burst.intensity = 0;
  $('result').classList.add('hidden');
  $('skip').classList.add('hidden');
  if (tx && renderer.info.programs?.length) prepareRun(); // first boot: warmUp does it
  state = 'idle';
  // The pack rises in from below, then the hint appears
  packIntro.y = -2.4;
  gsap.to(packIntro, { y: 0, duration: 1.1, ease: 'expo.out' });
  gsap.delayedCall(0.6, () => state === 'idle' && $('hint').classList.remove('hidden'));
}

/** "Open another": dip to black, reset, and bring the next pack in. */
let switching = false;
function openAnother() {
  if (switching || state !== 'done') return;
  switching = true;
  gsap.to('#result > *', { opacity: 0, y: -8, duration: 0.25, stagger: 0.03, ease: 'power2.in' });
  gsap.to(world, { tilt: 0, duration: 0.3 });
  gsap.to('#fade', {
    opacity: 1,
    duration: 0.4,
    delay: 0.1,
    ease: 'power2.in',
    onComplete() {
      toIdle();
      gsap.to('#fade', { opacity: 0, duration: 0.7, ease: 'power2.out', onComplete: () => (switching = false) });
    },
  });
}

/** Put the pulled card's details in the (still hidden) result panel. */
function fillResult(tierIndex, card) {
  const t = TIERS[tierIndex];
  document.documentElement.style.setProperty('--tier', t.color);
  const tag = $('result-tier');
  tag.className = 't-' + t.id; // each rarity has its own lettering (style.css)
  tag.innerHTML = '';
  const word = document.createElement('span');
  word.className = 'tag';
  word.textContent = t.label;
  tag.append(word);
  $('result-name').textContent = card.name;
  $('result-detail').textContent = card.detail ?? '';
  const value = card.value ?? 0;
  $('result-value').style.display = value ? '' : 'none';
  if (value) buildCounter($('odo'), value);
}

/**
 * Frame the revealed card so it's as big as the screen allows without touching
 * the result panel. Tall screens: the card fills the space above the panel.
 * Wide screens: the panel moves beside the card and the card uses the height.
 * Returns the camera for that framing plus the projection offset to apply.
 */
const HERO_AT = new THREE.Vector3(0, 0.15, 0.2); // where the card settles
const HERO_DIR = new THREE.Vector3(0, 0.05, 1).normalize(); // camera looks from here
function heroFraming() {
  const W = innerWidth, H = innerHeight;
  const wide = W / H > 1.2 && W >= 640; // 640: an inline embed (portfolio) is landscape but not huge
  document.body.classList.toggle('wide', wide);
  const r = $('result');
  const PAD = 1.08; // breathing room for the tilt, float and glow
  let hpx, cx, cy;
  if (wide) {
    const maxH = H - 2 * 64;
    hpx = Math.min(maxH, (W * 0.38 * CARD_H) / CARD_W) / PAD;
    const wpx = (hpx * CARD_W) / CARD_H;
    cx = Math.max(W * 0.3, wpx / 2 + 56);
    cy = H / 2;
    r.style.setProperty('--panel-left', `${Math.round(cx + (wpx * PAD) / 2 + 56)}px`);
  } else {
    r.style.removeProperty('--panel-left');
    const top = 64; // clear of the sound button
    const bottom = r.getBoundingClientRect().top - 20;
    hpx = Math.min(bottom - top, (W * 0.84 * CARD_H) / CARD_W, H * 0.62) / PAD;
    cx = W / 2;
    cy = (top + bottom) / 2;
  }
  // Distance that makes the card hpx tall at the hero FOV (35°)
  const dist = (CARD_H * H) / (2 * Math.tan(THREE.MathUtils.degToRad(35) / 2) * hpx);
  // The loop scales the camera's offset by fitScale(); undo that here
  const pos = HERO_AT.clone().addScaledVector(HERO_DIR, dist / fitScale());
  return { pos, target: HERO_AT.clone(), offX: W / 2 - cx, offY: H / 2 - cy };
}

/** The result panel: pieces rise in one after another, then the value counts up. */
function showResult(tierIndex, card) {
  fillResult(tierIndex, card);
  const value = card.value ?? 0;
  const odo = $('odo');
  const r = $('result');
  r.classList.remove('hidden');
  const parts = [...r.children].filter((el) => el.style.display !== 'none');
  const tl = gsap.timeline();
  tl.fromTo(parts, { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.7, stagger: 0.08, ease: 'expo.out' });
  // The tag lands like it was stamped / sprayed on: harder for rarer cards
  tl.fromTo(
    '#result-tier .tag',
    { scale: 1.5 + tierIndex * 0.12, opacity: 0 },
    { scale: 1, opacity: 1, duration: 0.55, ease: 'back.out(2.2)' },
    0.02,
  );
  if (value) tl.add(playCounter(odo, value, tierIndex), 0.25);
  return tl;
}

// --- Rip interaction -------------------------------------------------------

function packScreenWidth() {
  const a = new THREE.Vector3(-PACK_W / 2, TEAR_Y, 0).project(camera);
  const b = new THREE.Vector3(PACK_W / 2, TEAR_Y, 0).project(camera);
  return Math.abs(b.x - a.x) * 0.5 * innerWidth;
}

// Audio can only start inside a user gesture
['pointerdown', 'touchend', 'click', 'keydown'].forEach((e) => addEventListener(e, unlock, { passive: true }));

canvas.addEventListener('pointerdown', (e) => {
  if (state !== 'idle') return;
  Object.assign(rip, { active: true, dir: 0, progress: 0, x0: e.clientX, t0: performance.now(), lastEmit: 0 });
  canvas.setPointerCapture(e.pointerId);
});

addEventListener('pointermove', (e) => {
  pointerRaw.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  if (!rip.active) return;
  const dx = e.clientX - rip.x0;
  if (!rip.dir && Math.abs(dx) > 8) {
    rip.dir = Math.sign(dx);
    state = 'ripping';
    $('hint').classList.add('hidden');
  }
  if (!rip.dir) return;
  rip.progress = THREE.MathUtils.clamp((rip.dir * dx) / (packScreenWidth() * 0.9), 0, 1);
  if (rip.progress >= 1) {
    rip.active = false;
    completeRip();
  }
});

addEventListener('pointerup', () => {
  if (!rip.active) return;
  rip.active = false;
  const quickTap = !rip.dir && performance.now() - rip.t0 < 400;
  if (quickTap) {
    rip.dir = 1;
    state = 'ripping';
    $('hint').classList.add('hidden');
    gsap.to(rip, { progress: 1, duration: 0.5, ease: 'power2.in', onComplete: completeRip });
  } else if (rip.progress > 0.6) {
    gsap.to(rip, { progress: 1, duration: 0.15, onComplete: completeRip });
  } else if (rip.dir) {
    gsap.to(rip, {
      progress: 0,
      duration: 0.35,
      ease: 'power2.out',
      onComplete: () => {
        state = 'idle';
        $('hint').classList.remove('hidden');
      },
    });
  }
});

function completeRip() {
  if (state === 'opening') return;
  state = "opening";
  $("hint").classList.add("hidden");
  gsap.delayedCall(0.6, () => state === 'opening' && $('skip').classList.remove('hidden'));
  haptic([12, 30, 20]);
  sfx.rip();
  const u = pack.userData;
  const d = rip.dir || 1;
  setTear(pack, 1, d);
  u.tear.visible = false;
  // The pack has been tilting with the pointer. Level it out before the cards
  // rise (they appear after 0.35s), or they would cut through its sides.
  gsap.to(pack.rotation, { x: 0, y: 0, z: 0, duration: 0.32, ease: 'power2.out' });
  gsap.to(pack.position, { y: 0, duration: 0.32, ease: 'power2.out' });

  // Burst from the opening
  for (let i = 0; i < 9; i++) {
    const p = new THREE.Vector3(-PACK_W / 2 + (i / 8) * PACK_W, TEAR_Y, 0.15);
    sparks.emit(p, 14, { speed: 2.4, spread: 1.2, up: 1.6, size: 1.1, life: 0.9 });
  }
  gsap.timeline()
    .to(u.slitMat, { opacity: 1, duration: 0.08 })
    .to(burst, { intensity: 40, duration: 0.08 }, 0)
    .to(world, { bloom: 0.9, whiteout: 0.18, duration: 0.08 }, 0)
    .to(world, { bloom: 0.22, whiteout: 0, duration: 0.6 }, 0.1)
    .to(burst, { intensity: 0, duration: 0.8 }, 0.1)
    .to(u.slitMat, { opacity: 0.0, duration: 0.6 }, 0.5);

  // Strip flies away
  gsap.timeline()
    .to(u.top.position, { x: d * 1.6, y: TEAR_Y + 2.6, z: 1.4, duration: 0.8, ease: 'power2.out' }, 0)
    .to(u.top.rotation, { x: -2.2, z: d * 1.4, y: d * 0.6, duration: 0.8, ease: 'power2.out' }, 0)
    .set(u.top, { visible: false });

  playReveal();
}

// --- The reveal ------------------------------------------------------------

function playReveal() {
  const tl = gsap.timeline({ delay: 0.35 });
  master = tl;
  const heroTier = hero.userData.tierIndex;
  const heroColor = TIERS[heroTier].color;
  const u = pack.userData;
  const { H, S0 } = plan;
  const sAt = (j) => j * SP - S0;
  const dealt = cards.filter((c, j) => sAt(j) < WINDOW);
  const ref = streamCamRef();

  // 1. Cards rise out of the pack; pack drops away
  tl.addLabel('rise');
  tl.add(() => dealt.forEach((c) => (c.visible = true)), 'rise');
  dealt.forEach((c, j) => {
    tl.to(c.position, { y: 3.4 + Math.min(j, 16) * 0.02, duration: 0.9, ease: 'power3.inOut' }, 'rise');
  });
  tl.add(() => { u.mat.transparent = true; }, 'rise+=0.3');
  tl.to(pack.position, { y: -5, duration: 0.9, ease: 'power3.in' }, 'rise+=0.3');
  tl.to(u.mat, { opacity: 0, duration: 0.5 }, 'rise+=0.6');
  tl.set(pack, { visible: false });

  // 2. Lights out
  tl.addLabel('dark', 'rise+=0.75');
  tl.to(world, { hemi: 0.1, flash: 0, duration: 0.25, ease: 'power1.in' }, 'dark');
  tl.add(() => startMusic(), 'dark');

  // 3. The deal: the stack shoots out, card after card, into a line that
  //    curves away into the dark. The camera drops down beside the gate.
  tl.addLabel('line', 'dark+=0.2');
  const STAG = 0.035;
  dealt.forEach((c, j) => {
    const p = trackAt(sAt(j));
    const yaw = Math.atan2(ref.x - p.x, ref.z - p.z);
    tl.to(c.position, { x: p.x, y: p.y, z: p.z, duration: 0.9, ease: 'power3.inOut' }, `line+=${j * STAG}`);
    tl.to(c.rotation, { y: yaw, duration: 0.9, ease: 'power3.inOut' }, `line+=${j * STAG}`);
    tl.to(c.userData, { lit: DIM * depthFade(sAt(j)), duration: 0.5 }, `line+=${j * STAG + 0.4}`);
    tl.add(() => sfx.flick(j), `line+=${j * STAG + 0.05}`);
  });
  tl.to(world, { follow: 1, fov: 48, runway: 1, fog: 0.022, duration: 1.6, ease: 'power2.inOut' }, 'line');
  // The gate snaps on
  tl.add(() => {
    gate.visible = true;
    gate.rotation.y = Math.atan2(ref.x, ref.z);
    haptic(12);
    sfx.gateOn();
  }, 'line+=0.9');
  tl.to(world, { gate: 1, bankSpot: 1, glow: 0.35, duration: 0.15 }, 'line+=0.9');

  // 4. The stream: fast, then slowing until one card stops in the light
  const go = (dealt.length - 1) * STAG + 0.95;
  tl.addLabel('go', `line+=${go}`);
  tl.add(() => Object.assign(stream, { on: true, S: S0, prevS: S0, v: 0, idx: Math.round(S0 / SP) }), 'go');
  tl.to(stream, { S: S0 + plan.d0, duration: plan.T0, ease: 'power2.in' }, 'go');
  tl.to(stream, { S: plan.Sa, duration: plan.T1, ease: plan.fake ? 'power3.out' : 'power4.out' }, `go+=${plan.T0}`);
  let end;
  if (plan.fake) {
    // Looks like it stopped on this one… the light stutters… it slips to the next
    end = plan.T0 + plan.T1 * 0.9;
    const hold = 0.55 + heroTier * 0.06;
    tl.to(world, { gateFlick: 0.35, duration: 0.05 }, `go+=${end + hold * 0.35}`);
    tl.add(() => sfx.buzz(), `go+=${end + hold * 0.35}`);
    tl.add(() => sfx.buzz(), `go+=${end + hold * 0.7}`);
    tl.to(world, { gateFlick: 1, duration: 0.05 }, `go+=${end + hold * 0.45}`);
    tl.to(world, { gateFlick: 0.5, duration: 0.04 }, `go+=${end + hold * 0.7}`);
    tl.to(world, { gateFlick: 1, duration: 0.04 }, `go+=${end + hold * 0.78}`);
    end += hold;
    tl.to(stream, { S: (H + 0.12) * SP, duration: 0.75, ease: 'power2.inOut', overwrite: 'auto' }, `go+=${end}`);
    tl.to(stream, { S: H * SP, duration: 0.3, ease: 'power2.out' }, `go+=${end + 0.75}`);
    end += 1.05;
  } else {
    // power4.out leaves a long crawl; call it once it has visibly settled
    end = plan.T0 + plan.T1 * 0.86;
  }
  tl.to(world, { push: 1, duration: end, ease: 'power2.in' }, 'go');

  // 5. Stop: lock in, then clear the stage
  const big = heroTier >= 3;
  const toCam = ref.clone().setY(0).normalize();
  tl.addLabel('stop', `go+=${end}`);
  tl.add(() => {
    stream.lock = true;
    stream.gateColor.set(heroColor);
    hero.userData.free = true;
    haptic(heroTier >= 4 ? [30, 40, 60] : 25);
    sfx.impact(heroTier);
    resolveMusic();
    // Hand the camera back to the tweened path without a jump
    const k = Math.sqrt(fitScale()) / fitScale();
    view.target.copy(streamCam.target);
    view.pos.copy(streamCam.pos).sub(streamCam.target).multiplyScalar(k).add(streamCam.target);
    world.follow = 0;
  }, 'stop');
  tl.to(world, { gateBoost: 1.5, bloom: big ? 1.1 : 0.7, whiteout: big ? 0.22 : 0.08, shake: heroTier >= 4 ? 0.1 : 0.02, duration: 0.06 }, 'stop');
  tl.to(world, { bloom: 0.32, whiteout: 0, shake: 0, duration: 0.8, ease: 'power2.out' }, 'stop+=0.08');

  // Chosen card jumps out toward you; camera locks onto it
  const out = toCam.clone().multiplyScalar(1.4).add(new THREE.Vector3(0, 0.9, 0));
  const focusT = out.clone().add(new THREE.Vector3(0, -0.2, 0));
  const focusP = out.clone().addScaledVector(toCam, 5.2).add(new THREE.Vector3(0, 0.7, 0));
  tl.to(hero.position, { x: out.x, y: out.y, z: out.z, duration: 0.5, ease: 'back.out(1.6)' }, 'stop+=0.05');
  tl.to(hero.rotation, { x: 0, z: 0, y: Math.atan2(ref.x, ref.z) + 0.1, duration: 0.45, ease: 'power2.out' }, 'stop+=0.05');
  tl.to(hero.userData, { lit: 1, duration: 0.1 }, 'stop');
  tl.to(view.pos, { x: focusP.x, y: focusP.y, z: focusP.z, duration: 0.9, ease: 'power3.out' }, 'stop');
  tl.to(view.target, { x: focusT.x, y: focusT.y, z: focusT.z, duration: 0.9, ease: 'power3.out' }, 'stop');
  tl.to(world, { runway: 0, duration: 0.8 }, 'stop+=0.6');

  // Everyone else: the line moves on without your card. It starts rolling
  // again (nearest cards first) and fades out as it goes.
  cards.forEach((c, j) => {
    if (j === H) return;
    const d = Math.min(Math.abs(j - H), 8) * 0.03;
    tl.to(c.userData, { ds: 9, duration: 1.3, ease: 'power2.in' }, `stop+=${0.45 + d}`);
    tl.to(c.userData, { fade: 0, duration: 0.7, ease: 'power1.in' }, `stop+=${0.6 + d}`);
    tl.set(c.userData, { gone: true }, `stop+=${1.8 + d}`);
  });

  // 6. Hero takes centre stage (the gate) and spins
  tl.addLabel('center', 'stop+=1.3');
  tl.to(world, { fov: 35, fog: 0.032, duration: 1.5, ease: 'power3.inOut' }, 'center');
  tl.to(gate.rotation, { y: 0, duration: 1.2, ease: 'power3.inOut' }, 'center');
  tl.to(world, { glow: 0.4, flash: 0.55, hemi: 0.12, bankSpot: 0.55, gateBoost: 1, duration: 1 }, 'center+=0.3');
  tl.to(hero.userData, { lit: 0.6, duration: 1.2 }, 'center+=0.3');
  // Fill the panel now (still hidden) so the framing can measure it
  fillResult(heroTier, plan.card);
  const frame = heroFraming();
  Object.assign(stage, { offX: frame.offX, offY: frame.offY });
  tl.to(view.pos, { x: frame.pos.x, y: frame.pos.y, z: frame.pos.z, duration: 1.5, ease: 'power3.inOut' }, 'center');
  tl.to(view.target, { x: frame.target.x, y: frame.target.y, z: frame.target.z, duration: 1.5, ease: 'power3.inOut' }, 'center');
  tl.to(world, { layout: 1, duration: 1.5, ease: 'power3.inOut' }, 'center');
  const rv = REVEAL[heroTier];
  const spinDur = 1.1 + rv.turns * 0.55;
  const finalY = Math.PI * (2 * rv.turns + 1);
  hero.userData.finalY = finalY;
  tl.to(hero.position, { x: 0, y: 0.15 + rv.rise, z: 0.2, duration: 1.2, ease: 'power3.inOut' }, 'center');
  tl.to(hero.rotation, { y: Math.PI * 2 * rv.turns, duration: spinDur, ease: rv.turns ? 'power3.inOut' : 'power2.inOut' }, 'center');

  // 7. Flip to the front
  tl.addLabel('flip', `center+=${spinDur + 0.1}`);
  tl.add(() => $('skip').classList.add('hidden'), 'flip');
  if (rv.turns) {
    // Premium: pops toward you as it turns over, then settles
    tl.to(hero.position, { z: 0.8, duration: 0.35, ease: 'power2.out' }, 'flip');
    tl.to(hero.position, { y: 0.15, z: 0.2, duration: 0.45, ease: 'power2.in' }, 'flip+=0.35');
    tl.to(hero.rotation, { y: finalY, duration: 0.8, ease: 'power3.inOut' }, 'flip');
  } else {
    // Common: just turns over, no fuss
    tl.to(hero.rotation, { y: finalY, duration: 0.6, ease: 'power2.inOut' }, 'flip');
  }
  if (rv.flash) {
    tl.to(world, { whiteout: rv.flash, duration: 0.05 }, 'flip+=0.4');
    tl.to(world, { whiteout: 0, duration: 0.4 + rv.flash * 2 }, 'flip+=0.45');
  }
  tl.add(() => {
    sfx.reveal(heroTier);
    if (heroTier >= 4) world.bloom = 0.9;
  }, 'flip+=0.4');
  if (heroTier >= 4) tl.to(world, { bloom: 0.32, duration: 1.2 }, 'flip+=0.5');
  tl.add(() => {
    haptic(15);
    showResult(heroTier, plan.card);
    state = 'done';
  }, 'flip+=0.6');
  // Ease the card into following the pointer, rather than snapping to it
  tl.to(world, { tilt: 1, duration: 1.2, ease: 'power2.inOut' }, 'flip+=0.7');
}

/**
 * Skip: dip to black and jump the reveal ahead. Before the stop it lands you
 * on the stop (you still see your card lock in the light); after that, it
 * jumps to the flip. The jump skips the callbacks in between, so the state
 * they would have set is put in place here.
 */
let skipping = false;
function skip() {
  if (skipping || state !== 'opening' || !master) return;
  const t = master.time();
  const stopAt = master.labels.stop;
  const flipAt = master.labels.flip;
  if (t >= flipAt) return;
  skipping = true;
  $('skip').classList.add('hidden');
  gsap.to('#fade', {
    opacity: 1,
    duration: 0.18,
    ease: 'power1.in',
    onComplete() {
      if (t < stopAt - 0.1) {
        // Everything the run's callbacks set up: cards out, gate on, stream running
        pack.visible = false;
        const ref = streamCamRef();
        gate.visible = true;
        gate.rotation.y = Math.atan2(ref.x, ref.z);
        startMusic();
        if (!stream.on) Object.assign(stream, { on: true, v: 0 });
        master.seek(stopAt - 0.06, true);
        // No catch-up burst of ticks for the cards we flew past
        Object.assign(stream, { prevS: stream.S, v: 0, idx: Math.round(stream.S / SP) });
        $('skip').classList.remove('hidden'); // a second press skips the spin
      } else {
        master.seek(flipAt, true);
      }
      gsap.to('#fade', { opacity: 0, duration: 0.35, ease: 'power2.out', onComplete: () => (skipping = false) });
    },
  });
}
$('skip').addEventListener('click', (e) => {
  e.stopPropagation();
  skip();
});

$('again').addEventListener('click', openAnother);

// Sound toggle
const muteBtn = $('mute');
// Three states: off (muted by you), blocked (the phone hasn't let audio start:
// one tap here fixes it), on
const paintMute = () => {
  const blocked = !isMuted() && audioState() !== 'running';
  muteBtn.textContent = isMuted() ? 'Sound off' : blocked ? 'Tap for sound' : 'Sound on';
  muteBtn.classList.toggle('off', isMuted());
  muteBtn.classList.toggle('blocked', blocked);
};
// Note whether sound was blocked when the press began: the press itself may
// unlock audio before the click lands, and that tap shouldn't then mute it
let wasBlocked = false;
muteBtn.addEventListener('pointerdown', () => {
  wasBlocked = !isMuted() && audioState() !== 'running';
});
muteBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  unlock();
  if (!wasBlocked) setMuted(!isMuted());
  wasBlocked = false;
  paintMute();
});
onAudioState(paintMute);
paintMute();

// Sound is on by default, but browsers only allow it after a gesture: the first
// touch, click or key anywhere on the page (usually the swipe) switches it on
const firstGesture = (e) => {
  if (e.target === muteBtn) return; // the button handles its own press
  if (!isMuted()) unlock();
  if (audioState() === 'running') {
    for (const t of ['pointerdown', 'touchend', 'click', 'keydown']) window.removeEventListener(t, firstGesture, true);
  }
};
for (const t of ['pointerdown', 'touchend', 'click', 'keydown']) window.addEventListener(t, firstGesture, true);

// --- Loop ------------------------------------------------------------------

/** Drop render resolution a step at a time if the device can't keep up. */
const perf = { slow: 0, window: 0, cooldown: 2 };
function setQuality(i) {
  quality = i;
  const q = QUALITY[i];
  const pr = Math.min(devicePixelRatio, q.pr);
  renderer.setPixelRatio(pr);
  composer.setPixelRatio(pr);
  for (const rt of [composer.renderTarget1, composer.renderTarget2]) {
    rt.samples = q.samples;
    rt.dispose(); // re-created with the new sample count on next use
  }
  onResize();
}
function adaptQuality(rawDt) {
  // Ignore hitches from tab switches and the like; only sustained slowness counts
  if (rawDt > 0.25 || quality >= QUALITY.length - 1) return;
  if (perf.cooldown > 0) {
    perf.cooldown -= rawDt;
    return;
  }
  perf.window += rawDt;
  if (rawDt > 1 / 48) perf.slow += rawDt;
  if (perf.window >= 1.5) {
    // Over a third of the last 1.5 s spent in slow frames: step down
    if (perf.slow > 0.5) {
      setQuality(quality + 1);
      perf.cooldown = 2;
    }
    perf.window = perf.slow = 0;
  }
}

const clock = new THREE.Clock();
const tmp = new THREE.Vector3();
const shakeOff = new THREE.Vector3();
const camPos = new THREE.Vector3();
const camTarget = new THREE.Vector3();

function frame() {
  const rawDt = clock.getDelta();
  const dt = Math.min(rawDt, 0.05);
  if (state !== 'loading') adaptQuality(rawDt);
  const t = clock.elapsedTime;
  pointer.lerp(pointerRaw, 1 - Math.exp(-dt * 5));

  // Pack: idle float + parallax, and the tear while dragging
  if (pack && (state === 'idle' || state === 'ripping')) {
    pack.position.y = Math.sin(t * 1.3) * 0.05 + packIntro.y;
    pack.rotation.y = pointer.x * 0.22 + packIntro.y * 0.12;
    pack.rotation.x = -pointer.y * 0.12 + packIntro.y * 0.1;
    setTear(pack, rip.progress, rip.dir || 1);
    if (state === 'ripping' && rip.progress > rip.lastEmit + 0.02) {
      const head = tearHead(pack, rip.progress, rip.dir, tmp);
      sparks.emit(head, 6, { speed: 1.6, spread: 1, up: 1.2, size: 0.8, life: 0.6, dir: new THREE.Vector3(rip.dir * 0.6, 0.3, 0.3) });
      if (Math.floor(rip.progress * 10) > Math.floor(rip.lastEmit * 10)) haptic(4);
      sfx.tear(rip.progress);
      rip.lastEmit = rip.progress;
    }
  }
  if (pack) pack.userData.tearMat.uniforms.uTime.value = t;

  // Hero follows the pointer once revealed
  if (state === 'done' && hero) {
    const k = world.tilt;
    hero.rotation.y = damp(hero.rotation.y, hero.userData.finalY + pointer.x * 0.4 * k + Math.sin(t * 0.8) * 0.04 * k, 6, dt);
    hero.rotation.x = damp(hero.rotation.x, -pointer.y * 0.28 * k, 6, dt);
    // Gentle float, added on top so it never fights the landing tween
    const f = Math.sin(t * 1.1) * 0.035 * k;
    hero.position.y += f - (hero.userData.floatY ?? 0);
    hero.userData.floatY = f;
  }

  if (stream.on) updateStream(dt, t);
  setIntensity(stream.on && !stream.lock ? stream.spd : 0);
  cards.forEach((c) => {
    setCardLit(c, c.userData.lit, 1);
    setCardOpacity(c, c.userData.fade ?? 1);
    // Smooth print far away, full foil within ~10 units of the camera
    if (c.visible) setCardDetail(c, THREE.MathUtils.clamp((22 - c.position.distanceTo(camera.position)) / 12, 0, 1));
  });

  // The gate: brightens as each card centres in it, tinted to match
  const near = stream.on && !stream.lock ? stream.near : 1;
  gate.userData.color.copy(stream.gateColor);
  gate.userData.coneMat.uniforms.uColor.value.copy(stream.gateColor);
  setBank(gate, world.gate * (0.5 + 0.5 * near) * world.gateFlick, world.gateBoost);
  bankSpot.color.copy(stream.gateColor);
  bankSpot.intensity = world.bankSpot * 55 * (0.4 + 0.6 * near) * world.gateFlick;
  floorGlow.material.uniforms.uColor.value.copy(stream.gateColor);
  floorGlow.material.uniforms.uOpacity.value = world.glow * (0.5 + 0.5 * near);

  // Flashlight follows the finger
  flash.position.set(pointer.x * 3.5, 1.2 + pointer.y * 2.5, 6.5);
  flashTarget.position.set(pointer.x * 0.4, pointer.y * 0.3, 0);
  flash.intensity = world.flash * 6;
  hemi.intensity = world.hemi;
  rim.intensity = 0.4 + world.hemi * 1.5;
  key.intensity = world.flash * 1.4;
  bloom.strength = world.bloom;
  scene.fog.density = world.fog;

  sparks.update(dt);
  runway.update(dt);

  // Camera: tweened path, blended with the stream camera; FOV kicks wider with speed
  const fov = world.fov + stream.spd * 12 * world.follow;
  if (Math.abs(camera.fov - fov) > 1e-3) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
  camPos.copy(view.pos);
  camTarget.copy(view.target);
  if (world.follow > 0) {
    streamCam.update(dt, t);
    camPos.lerp(streamCam.pos, world.follow);
    camTarget.lerp(streamCam.target, world.follow);
  }
  // Portrait screens pull back to fit; less so in the stream to keep perspective
  const s = THREE.MathUtils.lerp(fitScale(), Math.sqrt(fitScale()), world.follow);
  camera.position.copy(camPos).sub(camTarget).multiplyScalar(s).add(camTarget);
  if (world.shake > 0) {
    shakeOff.set(wobble(t * 38, 1), wobble(t * 38, 5), 0).multiplyScalar(world.shake * 0.6);
    camera.position.add(shakeOff);
  }
  camera.lookAt(camTarget);
  if (world.layout > 0.001) {
    camera.setViewOffset(innerWidth, innerHeight, stage.offX * world.layout, stage.offY * world.layout, innerWidth, innerHeight);
  } else if (camera.view?.enabled) {
    camera.clearViewOffset();
  }

  grain.uniforms.uTime.value = t;
  grain.uniforms.uFlash.value = world.whiteout;
  composer.render();
}

function onResize() {
  const w = innerWidth, h = innerHeight;
  // Re-frame a card that's already on show
  if (state === 'done') {
    const f = heroFraming();
    view.pos.copy(f.pos);
    view.target.copy(f.target);
    Object.assign(stage, { offX: f.offX, offY: f.offY });
  }
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  composer.setSize(w, h);
  bloom.setSize(w, h);
  mirror.getRenderTarget().setSize(Math.floor(w * 0.5), Math.floor(h * 0.5));
}
addEventListener('resize', onResize);
onResize();

// --- Boot ------------------------------------------------------------------

(async () => {
  tx = await loadAll();
  tx.env = scene.environment;
  pack = createPack(tx);
  scene.add(pack);
  toIdle();
  await warmUp();
  $('loading').classList.add('hidden');
  if (!RECORD) renderer.setAnimationLoop(frame); // recording: the recorder steps it
})();

/**
 * Upload every texture and compile every shader before the first frame, so
 * nothing stalls the first time a card is dealt or flipped. Hidden cards are
 * shown just for the compile (three only compiles what's visible).
 */
async function warmUp() {
  const textures = [...tx.arts, tx.cardORM, ...tx.fronts.values(), ...Object.values(tx.pack), tx.crinkle];
  textures.forEach((t) => t?.isTexture && renderer.initTexture(t));
  prepareRun();
  composer.render(); // and the post passes' own shaders and targets
}

/**
 * Set up the run's (still hidden) materials with the renderer now, so the
 * first frame they're seen in doesn't do it for ~90 materials at once. Called
 * from toIdle, which runs under the black fade between packs.
 */
function prepareRun() {
  const hidden = [];
  scene.traverse((o) => {
    if (!o.visible) {
      hidden.push(o);
      o.visible = true;
    }
  });
  renderer.compile(scene, camera);
  // Compiling builds the shaders, but each material's uniforms are only wired
  // up on its first real draw: do that draw now, into a tiny offscreen target
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(warmTarget);
  renderer.render(scene, camera);
  renderer.setRenderTarget(prev);
  hidden.forEach((o) => (o.visible = false));
}
const warmTarget = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType });

// --- Embedded (in the portfolio) --------------------------------------------
// ?embed hides the debug picker. The host page pauses us when we're scrolled
// out of view, so a hidden WebGL scene never competes with its scrolling:
//   iframe.contentWindow.postMessage({ packReveal: 'pause' | 'resume' }, '*')
const EMBED = new URLSearchParams(location.search).has('embed');
document.body.classList.toggle('embed', EMBED);

// A back button, when the linking page asks for one with ?back=<url>.
// Only same-site addresses, so the link can't be pointed somewhere else.
{
  const back = new URLSearchParams(location.search).get('back');
  if (back && !EMBED) {
    try {
      const url = new URL(back, location.href);
      if (url.origin === location.origin) {
        const el = $('back');
        el.href = url.href;
        el.classList.remove('hidden');
      }
    } catch { /* not a URL: no button */ }
  }
}
let paused = false;
function setPaused(p) {
  if (p === paused || state === 'loading') return;
  paused = p;
  renderer.setAnimationLoop(p ? null : frame);
  if (p) gsap.globalTimeline.pause();
  else gsap.globalTimeline.resume();
  setSuspended(p);
  clock.getDelta(); // don't count the pause as one long frame
}
addEventListener('message', (e) => {
  if (e.source !== parent) return;
  const a = e.data?.packReveal;
  if (a === 'pause') setPaused(true);
  else if (a === 'resume') setPaused(false);
});

// Handy for recording: ?tier=gold
const qp = new URLSearchParams(location.search).get('tier');
if (qp) {
  const i = TIERS.findIndex((t) => t.id === qp);
  if (i >= 0) $('force-tier').value = String(i);
}
window.__dbg = {
  get master() { return master; },
  open: () => { rip.dir = 1; state = 'ripping'; completeRip(); },
  /** Recording: advance time by exactly `ms` and draw one frame. */
  step(ms, px = 0, py = 0) {
    virtual.ms += ms;
    pointerRaw.set(px, py);
    gsap.updateRoot(virtual.ms / 1000);
    frame();
  },
  // A scripted swipe across the top, as if by finger (used for recordings)
  swipe(duration = 0.75) {
    if (state !== 'idle') return;
    Object.assign(rip, { active: false, dir: 1, progress: 0, lastEmit: 0 });
    state = 'ripping';
    $('hint').classList.add('hidden');
    gsap.to(rip, { progress: 1, duration, ease: 'power1.inOut', onComplete: completeRip });
  },
  get state() { return state; },
  get plan() { return plan; },
  get cards() { return cards; },
  get pack() { return pack; },
  get quality() { return QUALITY[quality]; },
  setQuality,
  stream, world, scene, renderer, bloom, view, audioState, composer, mirror,
};
