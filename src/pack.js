import * as THREE from 'three';
import { PACK_CRIMP, PACK_TEAR, PACK_TEX_W, PACK_TEX_H } from './textures.js';

export const PACK_W = 2.4;
export const PACK_H = PACK_W * (PACK_TEX_H / PACK_TEX_W);
const BULGE = 0.16;
export const TEAR_Y = PACK_H / 2 - PACK_TEAR * PACK_H;

// Pillow shape: flat at the crimped seals and side edges, puffed in the middle.
function pillowZ(x, y) {
  const ex = 1 - Math.pow(Math.abs((2 * x) / PACK_W), 4);
  const crimpY = PACK_H / 2 - PACK_CRIMP * PACK_H;
  const ay = Math.abs(y);
  const t = THREE.MathUtils.clamp((PACK_H / 2 - ay) / (PACK_H / 2 - crimpY), 0, 1);
  const ey = ay > crimpY ? 0 : THREE.MathUtils.smoothstep(crimpY - ay, 0, PACK_H * 0.12);
  return BULGE * Math.max(0, ex) * ey * (t > 0 ? 1 : 0);
}

/** A strip of the pack surface between y0 and y1 (world units, centred pack). */
function pillowStrip(y0, y1, segX = 48, segY = 40, zOffset = 0) {
  const g = new THREE.PlaneGeometry(PACK_W, y1 - y0, segX, segY);
  g.translate(0, (y0 + y1) / 2, 0);
  const p = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i);
    p.setZ(i, pillowZ(x, y) + zOffset);
    uv.setXY(i, (x + PACK_W / 2) / PACK_W, (y + PACK_H / 2) / PACK_H);
  }
  g.computeVertexNormals();
  return g;
}

const tearVert = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const tearFrag = /* glsl */ `
  uniform float uProgress;
  uniform float uDir;
  uniform float uTearV;
  uniform float uTime;
  uniform vec3 uColor;
  varying vec2 vUv;
  void main() {
    float x = uDir > 0.0 ? vUv.x : 1.0 - vUv.x;
    float dy = abs(vUv.y - uTearV) * 160.0;
    float line = exp(-dy * dy);
    float torn = step(x, uProgress);
    // Hot spot riding the tear head
    float hx = (x - uProgress) * 22.0;
    float head = exp(-hx * hx) * exp(-dy * 0.6) * step(0.001, uProgress);
    // Idle shimmer travelling along the perforation
    float sx = (x - fract(uTime * 0.35)) * 10.0;
    float shimmer = exp(-sx * sx) * line * 0.6 * (1.0 - step(0.001, uProgress));
    float a = line * torn * 1.4 + head * 2.5 + shimmer;
    gl_FragColor = vec4(uColor * a, a);
  }
`;

export function createPack(tx) {
  const mat = new THREE.MeshPhysicalMaterial({
    map: tx.pack.map,
    metalness: 1,
    metalnessMap: tx.pack.orm,
    roughness: 1,
    roughnessMap: tx.pack.orm,
    bumpMap: tx.crinkle,
    bumpScale: 1.2,
    clearcoat: 1,
    clearcoatRoughness: 0.25,
    side: THREE.DoubleSide,
    envMap: tx.env,
    envMapIntensity: 1,
  });

  const root = new THREE.Group();

  const body = new THREE.Mesh(pillowStrip(-PACK_H / 2, TEAR_Y, 48, 60), mat);

  // Top strip pivots on the tear line so it can peel up.
  const top = new THREE.Group();
  top.position.y = TEAR_Y;
  const topGeo = pillowStrip(TEAR_Y, PACK_H / 2, 48, 8).translate(0, -TEAR_Y, 0);
  const topMesh = new THREE.Mesh(topGeo, mat);
  top.add(topMesh);

  const tearMat = new THREE.ShaderMaterial({
    vertexShader: tearVert,
    fragmentShader: tearFrag,
    uniforms: {
      uProgress: { value: 0 },
      uDir: { value: 1 },
      uTearV: { value: (TEAR_Y + PACK_H / 2) / PACK_H },
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(1.6, 1.6, 1.8) },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const tear = new THREE.Mesh(pillowStrip(TEAR_Y - 0.06, TEAR_Y + 0.06, 64, 2, 0.004), tearMat);
  tear.renderOrder = 2;

  // Light spilling from the opening once torn
  const slitMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(3, 3, 3.4),
    transparent: true,
    opacity: 0,
    toneMapped: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const slit = new THREE.Mesh(new THREE.PlaneGeometry(PACK_W * 0.92, 0.07), slitMat);
  slit.position.set(0, TEAR_Y, 0.05);

  root.add(body, top, tear, slit);
  root.userData = { mat, body, top, tear, tearMat, slit, slitMat };
  return root;
}

export function resetPack(pack) {
  const u = pack.userData;
  pack.position.set(0, 0, 0);
  pack.rotation.set(0, 0, 0);
  pack.visible = true;
  u.top.visible = true;
  u.top.position.set(0, TEAR_Y, 0);
  u.top.rotation.set(0, 0, 0);
  u.tearMat.uniforms.uProgress.value = 0;
  u.tear.visible = true;
  u.slitMat.opacity = 0;
  u.mat.opacity = 1;
  u.mat.transparent = false;
}

/** Visual state while the user drags along the tear line. */
export function setTear(pack, progress, dir) {
  const u = pack.userData;
  u.tearMat.uniforms.uProgress.value = progress;
  u.tearMat.uniforms.uDir.value = dir;
  // Strip starts to lift from the torn side
  u.top.rotation.x = -progress * 0.35;
  u.top.rotation.z = dir * progress * 0.08;
  u.top.position.z = progress * 0.06;
  u.slitMat.opacity = progress * 0.5;
}

/** World-space point where the tear head currently is. */
export function tearHead(pack, progress, dir, target = new THREE.Vector3()) {
  const x = (dir > 0 ? -1 : 1) * PACK_W / 2 + dir * progress * PACK_W;
  target.set(x, TEAR_Y, pillowZ(x, TEAR_Y) + 0.02);
  return pack.localToWorld(target);
}
