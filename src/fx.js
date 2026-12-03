import * as THREE from 'three';

// --- Light bank: an overhead fixture + a fake volumetric cone ----------------

const coneVert = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * normal);
    vV = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;
const coneFrag = /* glsl */ `
  uniform vec3 uColor;
  uniform float uIntensity;
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vec3 n = vN / max(length(vN), 1e-4);
    vec3 v = vV / max(length(vV), 1e-4);
    float fres = clamp(abs(dot(n, v)), 0.0, 1.0);
    float y = clamp(vUv.y, 0.0, 1.0);
    float a = fres * fres * sqrt(fres) * y * sqrt(y) * uIntensity;
    a = clamp(a, 0.0, 2.0);
    gl_FragColor = vec4(uColor * a, min(a, 1.0));
  }
`;

const fixtureGeo = new THREE.BoxGeometry(1.5, 0.05, 0.22);
const OFF = new THREE.Color(0.06, 0.06, 0.07);

export function createBank(color, height = 4.2, radius = 1.7) {
  const g = new THREE.Group();
  const c = new THREE.Color(color);

  const fixMat = new THREE.MeshBasicMaterial({ color: OFF.clone(), toneMapped: false });
  const fixture = new THREE.Mesh(fixtureGeo, fixMat);

  const coneMat = new THREE.ShaderMaterial({
    vertexShader: coneVert,
    fragmentShader: coneFrag,
    uniforms: { uColor: { value: c.clone() }, uIntensity: { value: 0 } },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  const cone = new THREE.Mesh(new THREE.ConeGeometry(radius, height, 40, 1, true), coneMat);
  cone.position.y = -height / 2;

  g.add(fixture, cone);
  g.userData = { color: c, fixMat, coneMat, level: 0 };
  return g;
}

export function setBank(bank, v, boost = 1) {
  const u = bank.userData;
  u.level = v;
  u.fixMat.color.copy(OFF).lerp(u.color.clone().multiplyScalar(5 * boost), v);
  u.coneMat.uniforms.uIntensity.value = v * 0.22 * boost;
}

export function disposeBank(bank) {
  bank.traverse((o) => {
    if (o.material) o.material.dispose();
    if (o.geometry && o.geometry !== fixtureGeo) o.geometry.dispose();
  });
}

// --- Sparks -----------------------------------------------------------------

const sparkVert = /* glsl */ `
  attribute float aLife;
  attribute float aSize;
  attribute vec3 aColor;
  uniform float uPixelRatio;
  varying float vLife;
  varying vec3 vColor;
  void main() {
    vLife = aLife;
    vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * aLife * uPixelRatio * (60.0 / -mv.z);
    gl_Position = projectionMatrix * mv;
  }
`;
const sparkFrag = /* glsl */ `
  varying float vLife;
  varying vec3 vColor;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = (1.0 - smoothstep(0.0, 0.5, d)) * vLife;
    gl_FragColor = vec4(vColor * a * 3.0, a);
  }
`;

export class Sparks {
  constructor(max = 700) {
    this.max = max;
    this.cursor = 0;
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max).fill(1);
    this.size = new Float32Array(max);
    this.col = new Float32Array(max * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('aLife', new THREE.BufferAttribute(this.life, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: sparkVert,
      fragmentShader: sparkFrag,
      uniforms: { uPixelRatio: { value: Math.min(devicePixelRatio, 2) } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }

  emit(origin, count, { speed = 2, spread = 1, up = 1, color = '#ffffff', size = 1, life = 0.9, dir = null } = {}) {
    const c = new THREE.Color(color);
    for (let n = 0; n < count; n++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.max;
      this.pos.set([origin.x, origin.y, origin.z], i * 3);
      let vx = (Math.random() - 0.5) * spread;
      let vy = Math.random() * up;
      let vz = (Math.random() - 0.5) * spread * 0.6 + 0.2;
      if (dir) { vx += dir.x; vy += dir.y; vz += dir.z; }
      const s = speed * (0.4 + Math.random() * 0.8);
      this.vel.set([vx * s, vy * s, vz * s], i * 3);
      const l = life * (0.5 + Math.random() * 0.7);
      this.life[i] = 1;
      this.maxLife[i] = l;
      this.size[i] = size * (0.5 + Math.random());
      this.col.set([c.r, c.g, c.b], i * 3);
    }
  }

  update(dt) {
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] = Math.max(0, this.life[i] - dt / this.maxLife[i]);
      this.vel[i * 3 + 1] -= 4.5 * dt;
      this.vel[i * 3] *= 0.985;
      this.vel[i * 3 + 2] *= 0.985;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
    }
    const a = this.points.geometry.attributes;
    a.position.needsUpdate = a.aLife.needsUpdate = a.aSize.needsUpdate = a.aColor.needsUpdate = true;
  }

  clear() {
    this.life.fill(0);
  }
}

// --- Film grain + vignette (runs after tone mapping) -------------------------

export const GrainShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uGrain: { value: 0.045 },
    uVignette: { value: 0.55 },
    uFlash: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime, uGrain, uVignette, uFlash;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec2 d = vUv - 0.5;
      float vig = 1.0 - dot(d, d) * uVignette * 2.2;
      c.rgb *= clamp(vig, 0.0, 1.0);
      float n = hash(vUv * 1000.0 + fract(uTime) * 100.0) - 0.5;
      c.rgb += n * uGrain;
      c.rgb = mix(c.rgb, vec3(1.0), uFlash);
      gl_FragColor = c;
    }
  `,
};

// --- Light pool: where the overhead light lands on the floor -----------------
// Not a flat disc: a hot, near-white core that cools into the card's colour,
// broken up by the grain of the floor, with the faint edge of the light's cone.
// Dithered so the long falloff doesn't band.

const poolVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const poolFrag = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec2 vUv;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 4; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; }
    return v;
  }

  void main() {
    // Stretched toward the viewer: the light comes down at a slight angle
    vec2 p = (vUv - 0.5) * 2.0;
    p.y *= 1.18;
    float r = length(p);

    // Soft falloff: a tight hot core inside a wide, faint spill
    float core = exp(-r * r * 9.0);
    float body = exp(-r * r * 3.2);
    float spill = exp(-r * r * 1.1) * 0.22;
    // The cone's edge: a faint ring where the light is cut off
    float rim = smoothstep(0.5, 0.56, r) * (1.0 - smoothstep(0.56, 0.72, r)) * 0.07;

    // Floor texture: mottled concrete plus fine brushed streaks
    float mottle = fbm(vUv * 9.0);
    float streak = noise(vec2(vUv.x * 160.0, vUv.y * 6.0));
    float floorTex = 0.5 + 0.75 * mottle + 0.18 * (streak - 0.5);

    float light = (core * 0.9 + body * 0.55 + spill + rim) * floorTex;
    // Hot centre runs white, the edges carry the card's colour
    vec3 col = mix(uColor, mix(uColor, vec3(1.0), 0.65), core) * light;
    // Dither: break up 8-bit banding in the long gradient
    col += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
    // Long, gradual envelope: no visible outer edge, even at a grazing angle
    float a = uOpacity * 1.35 * pow(1.0 - smoothstep(0.0, 1.0, r), 1.5);
    gl_FragColor = vec4(col * a, 1.0);
  }
`;

export function createLightPool(size = 6) {
  const mat = new THREE.ShaderMaterial({
    vertexShader: poolVert,
    fragmentShader: poolFrag,
    uniforms: {
      uColor: { value: new THREE.Color('#ffffff') },
      uOpacity: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat);
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}
