import * as THREE from 'three';
import gsap from 'gsap';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

import { TIERS, loadAll } from './textures.js';
import { createCard, setCardLit, disposeCard, CARD_H } from './card.js';
import { createPack, resetPack, setTear, tearHead, PACK_W, TEAR_Y } from './pack.js';
import { createBank, setBank, disposeBank, Sparks, GrainShader } from './fx.js';

const $ = (id) => document.getElementById(id);
const BG = new THREE.Color('#07070b');
const FLOOR_Y = -CARD_H / 2 - 0.35;
const haptic = (p) => navigator.vibrate?.(p);

// --- Renderer / scene ------------------------------------------------------

const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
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

const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.1, 100);

// Camera rig: tween `view`, the loop applies it (with aspect fit + shake)
const VIEWS = {
  idle: { pos: [0, 0.15, 8.2], target: [0, 0, 0] },
  hero: { pos: [0, -0.25, 7.0], target: [0, -0.6, 0] },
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
  pools: 1,
  fov: 35,
  follow: 0, // 0 = camera on its tweened path, 1 = camera chasing the light
  orbit: 0,
  runway: 0,
};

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
const glowTex = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
})();
const floorGlow = new THREE.Mesh(
  new THREE.PlaneGeometry(5, 5),
  new THREE.MeshBasicMaterial({
    map: glowTex,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  })
);
floorGlow.rotation.x = -Math.PI / 2;
floorGlow.position.y = FLOOR_Y + 0.01;

scene.add(mirror, floorTint, floorGlow);

const sparks = new Sparks();
scene.add(sparks.points);

// --- Post ------------------------------------------------------------------

const composer = new EffectComposer(renderer);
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
let banks = [];
let hero = null;
let master = null;
const pointer = new THREE.Vector2(); // -1..1, smoothed in the loop
const pointerRaw = new THREE.Vector2();
const rip = { active: false, dir: 0, progress: 0, x0: 0, t0: 0, lastEmit: 0 };

// The line is a long curve bending away into the dark. A low, wide-angle
// camera near the front gives strong perspective: near cards loom, far ones
// shrink into the fog.
const LINE_R = 6; // curve radius
const LINE_STEP = 1.9; // spacing along the curve
const CAM_BASE = new THREE.Vector3(-6.5, 2.4, 3.0); // where the camera lives during the chase
const DIM = 0.12; // how lit an idle card in the line is
const LINE_N = 7;

function lineupPos(i) {
  const th = (i * LINE_STEP) / LINE_R;
  return new THREE.Vector3(LINE_R * (1 - Math.cos(th)), 0, -LINE_R * Math.sin(th));
}
// Each card turns to face the camera, so the curve fans them out
function lineupRot(i) {
  const p = lineupPos(i);
  return Math.atan2(CAM_BASE.x - p.x, CAM_BASE.z - p.z) - 0.12;
}
// Unit vector from a card toward the camera (flat)
function toCamera(p) {
  return CAM_BASE.clone().sub(p).setY(0).normalize();
}

/**
 * Chase camera: stays near the front of the line but whip-pans after the
 * light with a little lag, leans toward it, and drifts in a slow arc.
 */
const LINE_MID = lineupPos(2.2);
const chaseCam = {
  aimAt: new THREE.Vector3(),
  look: new THREE.Vector3(),
  pos: new THREE.Vector3(),
  target: new THREE.Vector3(),
  color: new THREE.Color('#ffffff'),
  snap(p) {
    this.aimAt.copy(p);
    this.look.copy(p);
  },
  aim(p, color) {
    this.aimAt.copy(p);
    this.color.set(color);
  },
  update(dt, t) {
    this.look.lerp(this.aimAt, 1 - Math.exp(-dt * 3.2));
    this.target.copy(this.look).lerp(LINE_MID, 0.3);
    this.target.y += 0.35;
    // Orbit the base position around the line's middle
    const off = CAM_BASE.clone().sub(LINE_MID).applyAxisAngle(THREE.Object3D.DEFAULT_UP, world.orbit);
    this.pos.copy(LINE_MID).add(off);
    // Lean toward the light, plus a little handheld sway
    this.pos.lerp(this.look, 0.07);
    this.pos.x += Math.sin(t * 0.7) * 0.12;
    this.pos.y += Math.sin(t * 0.9 + 1.3) * 0.08;
  },
};

// Runway lights: two rows of floor dots tracing the curve, glowing where the light is
const runway = (() => {
  const dots = [];
  for (let sArc = -1.6; sArc <= (LINE_N - 1) * LINE_STEP + 2.5; sArc += 0.55) {
    const th = sArc / LINE_R;
    const c = new THREE.Vector3(LINE_R * (1 - Math.cos(th)), FLOOR_Y + 0.015, -LINE_R * Math.sin(th));
    const nrm = new THREE.Vector3(Math.cos(th), 0, Math.sin(th));
    dots.push(c.clone().addScaledVector(nrm, 1.45), c.clone().addScaledVector(nrm, -1.45));
  }
  const mesh = new THREE.InstancedMesh(
    new THREE.CircleGeometry(0.075, 12).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ toneMapped: false, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
    dots.length
  );
  const m = new THREE.Matrix4();
  dots.forEach((d, i) => {
    mesh.setMatrixAt(i, m.makeTranslation(d.x, d.y, d.z));
    mesh.setColorAt(i, new THREE.Color(0, 0, 0));
  });
  mesh.frustumCulled = false;
  scene.add(mesh);
  const base = new THREE.Color(0.3, 0.28, 0.5);
  const c = new THREE.Color();
  return {
    update() {
      for (let i = 0; i < dots.length; i++) {
        const d2 = dots[i].distanceToSquared(chaseCam.look);
        const hot = Math.exp(-d2 / 1.6) * world.follow;
        c.copy(base).lerp(chaseCam.color, hot).multiplyScalar((1 + hot * 4) * world.runway);
        mesh.setColorAt(i, c);
      }
      mesh.instanceColor.needsUpdate = true;
    },
  };
})();

function pickTier() {
  const forced = $('force-tier').value;
  if (forced !== 'random') return +forced;
  const total = TIERS.reduce((s, t) => s + t.weight, 0);
  let r = Math.random() * total;
  for (let i = 0; i < TIERS.length; i++) {
    r -= TIERS[i].weight;
    if (r <= 0) return i;
  }
  return 0;
}

let plan = null; // { heroIndex, path: [{ i, t, dwell }], end }

const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

/** Weighted pick among the lower tiers (Chrome → Orange) for filler cards. */
function fillerTier() {
  const pool = TIERS.slice(0, 4);
  const total = pool.reduce((s, t) => s + t.weight, 0);
  let r = Math.random() * total;
  for (let i = 0; i < pool.length; i++) {
    r -= pool[i].weight;
    if (r <= 0) return i;
  }
  return 0;
}

/**
 * The chase light bounces back and forth along the line (ping-pong),
 * speeding up, cruising, then decelerating to land on the hero.
 * Rarer pulls get a longer chase.
 */
function buildChase(heroIndex, heroTier) {
  const n = LINE_N;
  const period = 2 * (n - 1);
  const v0 = Math.floor(Math.random() * period);
  const at = (k) => {
    const x = (v0 + k) % period;
    return x <= n - 1 ? x : period - x;
  };
  const minHops = 18 + heroTier * 2 + Math.floor(Math.random() * 4);
  let K = minHops;
  while (at(K) !== heroIndex) K++;

  const path = [];
  let t = 0;
  for (let k = 0; k <= K; k++) {
    const u = k / K;
    let dwell;
    if (u < 0.2) dwell = THREE.MathUtils.lerp(0.2, 0.07, u / 0.2);
    else if (u < 0.5) dwell = 0.07;
    else dwell = 0.07 + 0.55 * Math.pow((u - 0.5) / 0.5, 2.4);
    // Near miss: the light lingers on the card before the hero, as if it might stop
    if (k === K - 1) dwell += 0.5 + heroTier * 0.05;
    path.push({ i: at(k), t, dwell });
    t += dwell;
  }
  return { path, end: path[K].t, nearMiss: path[K - 1].i };
}

/**
 * A line of mixed rarities. Gold and Purple are always present so the light
 * passing over them makes you hold your breath, whatever you actually pulled.
 */
function buildLine(heroTier) {
  const heroIndex = Math.floor(Math.random() * LINE_N);
  const others = [5, 4];
  while (others.length < LINE_N - 1) others.push(fillerTier());
  shuffle(others);
  const tiers = [...others];
  tiers.splice(heroIndex, 0, heroTier);

  const chase = buildChase(heroIndex, heroTier);

  // Stage the near miss: for a modest pull, the light lingers on a rare card
  // and ticks past it; for a rare pull, it lingers on a common one first.
  const nm = chase.nearMiss;
  const want = heroTier <= 3 ? (Math.random() < 0.65 ? 5 : 4) : 0;
  const swapWith = tiers.findIndex((t, i) => t === want && i !== heroIndex && i !== nm);
  if (swapWith >= 0) [tiers[nm], tiers[swapWith]] = [tiers[swapWith], tiers[nm]];
  else if (heroTier > 3) tiers[nm] = 0;

  return { tiers, heroIndex, ...chase };
}

function setupRun() {
  const heroTier = pickTier();
  plan = buildLine(heroTier);
  cards = plan.tiers.map((t, i) => {
    const c = createCard(t, tx);
    c.position.set(0, -0.25, -0.03 - i * 0.004);
    c.visible = false; // hidden inside the pack until it's ripped
    scene.add(c);
    return c;
  });
  hero = cards[plan.heroIndex];
  // A pool of light on the floor under each card, driven by how lit it is
  cards.forEach((c, i) => {
    const p = lineupPos(i);
    const pool = new THREE.Mesh(
      new THREE.PlaneGeometry(3.2, 3.2),
      new THREE.MeshBasicMaterial({ map: glowTex, color: c.userData.color, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending })
    );
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(p.x, FLOOR_Y + 0.012, p.z);
    scene.add(pool);
    c.userData.pool = pool;
  });
  banks = cards.map((c, i) => {
    const p = lineupPos(i);
    const top = CARD_H / 2 + 1.35;
    const b = createBank(TIERS[c.userData.tierIndex].color, top - FLOOR_Y + 0.6, 1.75);
    b.position.set(p.x, top, p.z);
    b.rotation.y = lineupRot(i);
    b.visible = false;
    scene.add(b);
    return b;
  });
}

function teardownRun() {
  master?.kill();
  gsap.globalTimeline.getChildren().forEach((t) => t.kill());
  cards.forEach((c) => {
    scene.remove(c, c.userData.pool);
    c.userData.pool.geometry.dispose();
    c.userData.pool.material.dispose();
    disposeCard(c);
  });
  banks.forEach((b) => { scene.remove(b); disposeBank(b); });
  cards = [];
  banks = [];
  hero = null;
  sparks.clear();
}

function toIdle() {
  teardownRun();
  resetPack(pack);
  setupRun();
  Object.assign(world, { hemi: 0.35, flash: 1, bankSpot: 0, bloom: 0.22, whiteout: 0, shake: 0, glow: 0, pools: 1, fov: 35, follow: 0, orbit: 0, runway: 0 });
  view.pos.set(...VIEWS.idle.pos);
  view.target.set(...VIEWS.idle.target);
  burst.intensity = 0;
  $('result').classList.add('hidden');
  $('hint').classList.remove('hidden');
  state = 'idle';
}

// --- Rip interaction -------------------------------------------------------

function packScreenWidth() {
  const a = new THREE.Vector3(-PACK_W / 2, TEAR_Y, 0).project(camera);
  const b = new THREE.Vector3(PACK_W / 2, TEAR_Y, 0).project(camera);
  return Math.abs(b.x - a.x) * 0.5 * innerWidth;
}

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
  haptic([12, 30, 20]);
  const u = pack.userData;
  const d = rip.dir || 1;
  setTear(pack, 1, d);
  u.tear.visible = false;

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
  const n = cards.length;
  const heroTier = hero.userData.tierIndex;
  const heroColor = TIERS[heroTier].color;
  const u = pack.userData;

  // 1. Cards rise out of the pack; pack drops away
  tl.addLabel('rise');
  tl.add(() => cards.forEach((c) => (c.visible = true)), 'rise');
  cards.forEach((c, i) => {
    tl.to(c.position, { y: 3.4 + i * 0.02, duration: 0.9, ease: 'power3.inOut' }, 'rise');
  });
  tl.add(() => { u.mat.transparent = true; }, 'rise+=0.3');
  tl.to(pack.position, { y: -5, duration: 0.9, ease: 'power3.in' }, 'rise+=0.3');
  tl.to(u.mat, { opacity: 0, duration: 0.5 }, 'rise+=0.6');
  tl.set(pack, { visible: false });

  // 2. Lights out
  tl.addLabel('dark', 'rise+=0.75');
  tl.to(world, { hemi: 0.1, flash: 0, duration: 0.25, ease: 'power1.in' }, 'dark');

  // 3. Cards file into a single line, in the dark
  tl.addLabel('line', 'dark+=0.2');
  cards.forEach((c, i) => {
    const p = lineupPos(i);
    tl.to(c.position, { x: p.x, y: p.y, z: p.z, duration: 1.1, ease: 'power3.inOut' }, `line+=${(n - 1 - i) * 0.05}`);
    tl.to(c.rotation, { y: lineupRot(i), duration: 1.1, ease: 'power3.inOut' }, `line+=${(n - 1 - i) * 0.05}`);
  });
  // Swing down to a low wide-angle shot from the front of the line
  const mid = lineupPos(2.2).add(new THREE.Vector3(0, 0.2, 0));
  tl.to(view.pos, { x: CAM_BASE.x, y: CAM_BASE.y, z: CAM_BASE.z, duration: 1.5, ease: 'power2.inOut' }, 'line');
  tl.to(view.target, { x: mid.x, y: mid.y, z: mid.z, duration: 1.5, ease: 'power2.inOut' }, 'line');
  tl.to(world, { fov: 54, runway: 1, duration: 1.5, ease: 'power2.inOut' }, 'line');
  // Once in place, cards start floating and reacting to the light
  tl.add(() => cards.forEach((c, i) => {
    c.userData.react = true;
    c.userData.base = lineupPos(i);
    c.userData.baseRot = lineupRot(i);
    c.userData.phase = i * 0.9;
    c.userData.toCam = toCamera(lineupPos(i));
    c.userData.e = 0;
  }), 'line+=1.3');

  // 4. The chase: one light hunts along the line, fast then slowing.
  //    Any card could be the one until it stops.
  const C0 = 1.6; // seconds after 'line'
  const path = plan.path;
  const K = path.length - 1;
  const h = plan.heroIndex;
  tl.set(world, { bankSpot: 1 }, `line+=${C0}`);
  // House lights at 10%: you can just make out every card's colour
  cards.forEach((c) => tl.to(c.userData, { lit: DIM, duration: 0.6 }, 'line+=0.9'));

  // Camera hands over to the light-follow rig, drifting in an arc the whole time
  tl.add(() => chaseCam.snap(lineupPos(path[0].i)), `line+=${C0 - 0.4}`);
  tl.to(world, { follow: 1, duration: 0.6, ease: 'power2.inOut' }, `line+=${C0 - 0.4}`);
  tl.fromTo(world, { orbit: -0.22 }, { orbit: 0.28, duration: plan.end + 0.6, ease: 'sine.inOut' }, `line+=${C0 - 0.4}`);

  path.forEach((s, k) => {
    const c = cards[s.i];
    const b = banks[s.i];
    const p = lineupPos(s.i);
    const T = C0 + s.t;
    const tier = c.userData.tierIndex;

    tl.set(b.userData, { level: 1 }, `line+=${T}`);
    tl.set(c.userData, { lit: 1 }, `line+=${T}`);
    tl.add(() => {
      bankSpot.color.set(TIERS[tier].color);
      bankSpot.position.set(p.x, CARD_H / 2 + 1.3, p.z + 0.6);
      bankTarget.position.copy(p);
      chaseCam.aim(p, TIERS[tier].color);
      haptic(s.dwell > 0.25 ? 10 : 3);
    }, `line+=${T}`);

    if (k === K) return; // the one it lands on stays lit

    // Fade before this bank is visited again, so tweens never fight
    const next = path.slice(k + 1).find((q) => q.i === s.i);
    const room = next ? (next.t - s.t) * 0.9 : 1;

    if (k === K - 1) {
      // Near miss: the light lingers and flickers as if deciding…
      tl.to(b.userData, { level: 0.35, duration: 0.05 }, `line+=${T + s.dwell * 0.45}`);
      tl.to(b.userData, { level: 1, duration: 0.05 }, `line+=${T + s.dwell * 0.52}`);
      tl.to(b.userData, { level: 0.5, duration: 0.04 }, `line+=${T + s.dwell * 0.7}`);
      tl.to(b.userData, { level: 1, duration: 0.04 }, `line+=${T + s.dwell * 0.75}`);
      // …then ticks past
      tl.to(b.userData, { level: 0, duration: 0.25, ease: 'power2.in' }, `line+=${T + s.dwell * 0.92}`);
      tl.to(c.userData, { lit: DIM, duration: 0.25, ease: 'power2.in' }, `line+=${T + s.dwell * 0.92}`);
      return;
    }

    const total = Math.min(Math.max(0.14, s.dwell * 1.6), room);
    tl.to(b.userData, { level: 0, duration: total * 0.65, ease: 'power2.in' }, `line+=${T + total * 0.35}`);
    tl.to(c.userData, { lit: DIM, duration: total * 0.65, ease: 'power2.in' }, `line+=${T + total * 0.35}`);
  });

  // 5. Stop: lock in, then clear the stage
  const big = heroTier >= 3;
  tl.addLabel('stop', `line+=${C0 + plan.end}`);
  tl.add(() => {
    const o = lineupPos(h).add(new THREE.Vector3(0, 0, 0.3));
    haptic(heroTier >= 4 ? [30, 40, 60] : 25);
    sparks.emit(o, 30 + heroTier * 45, { speed: 2.4 + heroTier * 0.5, spread: 2.2, up: 2, color: heroColor, size: 1.2, life: 1.3 });
    if (heroTier >= 2) sparks.emit(o, 40, { speed: 2.4, spread: 2, up: 2, color: '#ffffff', size: 0.9, life: 1 });
  }, 'stop');
  tl.set(banks[h].userData, { boost: 1.5 }, 'stop');
  tl.to(world, { bloom: big ? 1.1 : 0.7, whiteout: big ? 0.22 : 0.08, shake: heroTier >= 4 ? 0.1 : 0.02, duration: 0.06 }, 'stop');
  tl.to(world, { bloom: 0.32, whiteout: 0, shake: 0, duration: 0.8, ease: 'power2.out' }, 'stop+=0.08');

  // Chosen card jumps out of the line toward you; camera locks onto it
  const hp = lineupPos(h);
  const out = hp.clone().add(toCamera(hp).multiplyScalar(1.4)).add(new THREE.Vector3(0, 0.9, 0));
  const focusT = out.clone().add(new THREE.Vector3(0, -0.2, 0));
  const focusP = out.clone().add(toCamera(hp).multiplyScalar(5.2)).add(new THREE.Vector3(0, 0.7, 0));
  tl.add(() => {
    hero.userData.react = false;
    view.pos.copy(chaseCam.pos);
    view.target.copy(chaseCam.target);
    world.follow = 0;
  }, 'stop');
  tl.to(hero.position, { x: out.x, y: out.y, z: out.z, duration: 0.5, ease: 'back.out(1.6)' }, 'stop+=0.05');
  tl.to(hero.rotation, { x: 0, z: 0, y: lineupRot(h) + 0.1, duration: 0.45, ease: 'power2.out' }, 'stop+=0.05');
  tl.to(view.pos, { x: focusP.x, y: focusP.y, z: focusP.z, duration: 0.9, ease: 'power3.out' }, 'stop');
  tl.to(view.target, { x: focusT.x, y: focusT.y, z: focusT.z, duration: 0.9, ease: 'power3.out' }, 'stop');
  tl.to(world, { runway: 0, duration: 0.8 }, 'stop+=0.5');

  // Everyone else sinks into the dark
  cards.forEach((c, i) => {
    if (i === h) return;
    const d = Math.abs(i - h) * 0.05;
    tl.add(() => (c.userData.react = false), `stop+=${0.9 + d}`);
    tl.to(c.position, { y: -5, duration: 0.7, ease: 'power2.in' }, `stop+=${0.9 + d}`);
    tl.to(c.userData, { lit: 0, duration: 0.3 }, `stop+=${0.6 + d}`);
    tl.set(c, { visible: false }, `stop+=${1.65 + d}`);
  });

  // 6. Hero takes centre stage and spins
  tl.addLabel('center', 'stop+=1.3');
  const top = CARD_H / 2 + 1.35;
  tl.set(banks[h], { visible: true }, 'center');
  tl.to(world, { fov: 35, duration: 1.5, ease: 'power3.inOut' }, 'center');
  tl.set(banks[h].position, { x: 0, z: 0.2 }, 'center');
  tl.to(world, { pools: 0, duration: 0.5 }, 'center');
  tl.to(banks[h].rotation, { y: 0, duration: 1.2, ease: 'power3.inOut' }, 'center');
  tl.to(bankSpot.position, { x: 0, y: top - 0.05, z: 1.2, duration: 1.2, ease: 'power3.inOut' }, 'center');
  tl.to(bankTarget.position, { x: 0, y: 0, z: 0, duration: 1.2, ease: 'power3.inOut' }, 'center');
  tl.add(() => {
    floorGlow.material.color.set(heroColor);
    floorGlow.position.set(0, FLOOR_Y + 0.01, 0);
  }, 'center');
  tl.to(world, { glow: 0.4, flash: 0.55, hemi: 0.12, bankSpot: 0.55, duration: 1 }, 'center+=0.3');
  tl.to(hero.userData, { lit: 0.6, duration: 1.2 }, 'center+=0.3');
  tl.to(view.pos, { x: VIEWS.hero.pos[0], y: VIEWS.hero.pos[1], z: VIEWS.hero.pos[2], duration: 1.5, ease: 'power3.inOut' }, 'center');
  tl.to(view.target, { x: VIEWS.hero.target[0], y: VIEWS.hero.target[1], z: VIEWS.hero.target[2], duration: 1.5, ease: 'power3.inOut' }, 'center');
  tl.to(hero.position, { x: 0, y: 0.15, z: 0.2, duration: 1.2, ease: 'power3.inOut' }, 'center');
  tl.to(hero.rotation, { y: Math.PI * 4, duration: 2.1, ease: 'power3.inOut' }, 'center');

  // 7. Flip to the front
  tl.addLabel('flip', 'center+=2.2');
  tl.to(hero.position, { z: 0.8, duration: 0.35, ease: 'power2.out' }, 'flip');
  tl.to(hero.position, { z: 0.2, duration: 0.45, ease: 'power2.in' }, 'flip+=0.35');
  tl.to(hero.rotation, { y: Math.PI * 5, duration: 0.8, ease: 'power3.inOut' }, 'flip');
  tl.to(world, { whiteout: 0.12, duration: 0.05 }, 'flip+=0.4');
  tl.to(world, { whiteout: 0, duration: 0.4 }, 'flip+=0.45');
  tl.add(() => {
    haptic(15);
    const t = TIERS[heroTier];
    const el = $('result-tier');
    el.textContent = `${t.label} · ${t.id}`;
    el.style.color = t.color;
    $('result').classList.remove('hidden');
    state = 'done';
  }, 'flip+=0.6');
}

$('again').addEventListener('click', () => toIdle());

// --- Loop ------------------------------------------------------------------

const clock = new THREE.Clock();
const tmp = new THREE.Vector3();
const shakeOff = new THREE.Vector3();
const camPos = new THREE.Vector3();
const camTarget = new THREE.Vector3();

function fitScale() {
  return Math.max(1, 0.68 / camera.aspect);
}

function frame() {
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;
  pointer.lerp(pointerRaw, 1 - Math.pow(0.001, dt));

  // Pack: idle float + parallax, and the tear while dragging
  if (pack && (state === 'idle' || state === 'ripping')) {
    pack.position.y = Math.sin(t * 1.3) * 0.05;
    pack.rotation.y = pointer.x * 0.22;
    pack.rotation.x = -pointer.y * 0.12;
    setTear(pack, rip.progress, rip.dir || 1);
    if (state === 'ripping' && rip.progress > rip.lastEmit + 0.02) {
      const head = tearHead(pack, rip.progress, rip.dir, tmp);
      sparks.emit(head, 6, { speed: 1.6, spread: 1, up: 1.2, size: 0.8, life: 0.6, dir: new THREE.Vector3(rip.dir * 0.6, 0.3, 0.3) });
      if (Math.floor(rip.progress * 10) > Math.floor(rip.lastEmit * 10)) haptic(4);
      rip.lastEmit = rip.progress;
    }
  }
  if (pack) pack.userData.tearMat.uniforms.uTime.value = t;

  // Hero follows the pointer once revealed
  if (state === 'done' && hero) {
    hero.rotation.y = THREE.MathUtils.lerp(hero.rotation.y, Math.PI * 5 + pointer.x * 0.4, 0.1);
    hero.rotation.x = THREE.MathUtils.lerp(hero.rotation.x, -pointer.y * 0.28, 0.1);
  }

  // Flashlight follows the finger
  flash.position.set(pointer.x * 3.5, 1.2 + pointer.y * 2.5, 6.5);
  flashTarget.position.set(pointer.x * 0.4, pointer.y * 0.3, 0);
  flash.intensity = world.flash * 6;
  hemi.intensity = world.hemi;
  rim.intensity = 0.4 + world.hemi * 1.5;
  key.intensity = world.flash * 1.4;
  bankSpot.intensity = world.bankSpot * 55;
  bloom.strength = world.bloom;
  floorGlow.material.opacity = world.glow;

  cards.forEach((c) => {
    const ud = c.userData;
    if (ud.react) {
      // Float in place; hop up and lean toward you when the light hits
      const e = THREE.MathUtils.clamp((ud.lit - DIM) / (1 - DIM), 0, 1);
      ud.e += (e - ud.e) * (1 - Math.exp(-dt * 14));
      c.position.copy(ud.base).addScaledVector(ud.toCam, ud.e * 0.4);
      c.position.y += Math.sin(t * 1.5 + ud.phase) * 0.07 + ud.e * 0.55;
      c.rotation.set(-ud.e * 0.16, ud.baseRot + Math.sin(t * 0.8 + ud.phase) * 0.05, Math.sin(t * 1.1 + ud.phase) * 0.03);
    }
    setCardLit(c, c.userData.lit, 1);
    c.userData.pool.material.opacity = Math.max(0, c.userData.lit - DIM) * 0.6 * world.pools;
  });
  banks.forEach((b) => setBank(b, b.userData.level, b.userData.boost ?? 1));

  sparks.update(dt);
  runway.update();

  // Camera: tweened path, blended with the light-follow rig during the chase
  if (Math.abs(camera.fov - world.fov) > 1e-3) {
    camera.fov = world.fov;
    camera.updateProjectionMatrix();
  }
  camPos.copy(view.pos);
  camTarget.copy(view.target);
  if (world.follow > 0) {
    chaseCam.update(dt, t);
    camPos.lerp(chaseCam.pos, world.follow);
    camTarget.lerp(chaseCam.target, world.follow);
  }
  // Portrait screens pull back to fit; less so during the chase to keep perspective
  const s = THREE.MathUtils.lerp(fitScale(), Math.sqrt(fitScale()), world.follow);
  camera.position.copy(camPos).sub(camTarget).multiplyScalar(s).add(camTarget);
  if (world.shake > 0) {
    shakeOff.set(Math.random() - 0.5, Math.random() - 0.5, 0).multiplyScalar(world.shake);
    camera.position.add(shakeOff);
  }
  camera.lookAt(camTarget);

  grain.uniforms.uTime.value = t;
  grain.uniforms.uFlash.value = world.whiteout;
  composer.render();
}

function onResize() {
  const w = innerWidth, h = innerHeight;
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
  $('loading').classList.add('hidden');
  renderer.setAnimationLoop(frame);
})();

// Handy for recording: ?tier=gold
const qp = new URLSearchParams(location.search).get('tier');
if (qp) {
  const i = TIERS.findIndex((t) => t.id === qp);
  if (i >= 0) $('force-tier').value = String(i);
}
window.__dbg = { get master() { return master; }, open: () => { rip.dir = 1; state = "ripping"; completeRip(); }, get state() { return state; }, world, scene, get pack() { return pack; }, get cards() { return cards; }, renderer, bloom, view };
