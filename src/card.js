import * as THREE from 'three';
import { ART_W, ART_H, TIERS } from './textures.js';

export const CARD_W = 2;
export const CARD_H = CARD_W * (ART_H / ART_W);
const RADIUS = (58 / ART_W) * CARD_W; // measured from the artwork
const THICK = 0.024;

function roundedShape(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

const shape = roundedShape(CARD_W, CARD_H, RADIUS);

const faceGeo = (() => {
  const g = new THREE.ShapeGeometry(shape, 10);
  const p = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    uv.setXY(i, (p.getX(i) + CARD_W / 2) / CARD_W, (p.getY(i) + CARD_H / 2) / CARD_H);
  }
  return g;
})();

// Only the rim: the extrusion's own caps would sit a hair under the art and
// z-fight with it on distant cards, flickering the edge colour through
const edgeGeo = (() => {
  const g = new THREE.ExtrudeGeometry(shape, { depth: THICK, bevelEnabled: false, curveSegments: 10 });
  g.translate(0, 0, -THICK / 2);
  const side = g.groups.find((gr) => gr.materialIndex === 1);
  g.clearGroups();
  g.addGroup(side.start, side.count, 0);
  return g;
})();

/**
 * A card is a Group with:
 *   +Z face: card back art (what you see in the lineup)
 *   -Z face: card front (revealed by the flip)
 * Materials are per card so each can be lit independently.
 */
/** `frontFile` picks the photo on the front; by default the tier's first card. */
export function createCard(tierIndex, tx, frontFile = TIERS[tierIndex].cards[0].file) {
  const frontTex = tx.fronts.get(frontFile);
  const tier = TIERS[tierIndex];
  const color = new THREE.Color(tier.color);
  const shine = tier.shine ?? 0.5; // premium cards get more foil and reflection

  const back = new THREE.MeshPhysicalMaterial({
    transparent: true, // always: switching it later would recompile the shader mid-run
    map: tx.arts[tierIndex],
    metalness: 1,
    metalnessMap: tx.cardORM,
    roughness: 1,
    roughnessMap: tx.cardORM,
    bumpMap: tx.cardORM,
    bumpScale: 0.8 + shine * 2.4,
    iridescence: 0.1 + shine * 0.75,
    iridescenceMap: tx.cardORM,
    iridescenceIOR: 1.7,
    iridescenceThicknessMinimum: 180,
    iridescenceThicknessMaximum: 520,
    clearcoat: 0.15 + shine * 0.75,
    clearcoatRoughness: 0.35 - shine * 0.27,
    emissive: 0xffffff,
    emissiveMap: tx.arts[tierIndex],
    emissiveIntensity: 0,
    envMap: tx.env,
    envMapIntensity: 0.15,
  });

  const front = new THREE.MeshPhysicalMaterial({
    transparent: true, // always: switching it later would recompile the shader mid-run
    map: frontTex,
    // Satin, like a card behind a slab: a broad sheen, no hot spot over the photo
    roughness: 0.6,
    metalness: 0,
    clearcoat: 0.35,
    clearcoatRoughness: 0.4,
    emissive: 0xffffff,
    emissiveMap: frontTex,
    emissiveIntensity: 0,
    envMap: tx.env,
    envMapIntensity: 0.15,
  });

  const edge = new THREE.MeshStandardMaterial({
    transparent: true, // always: switching it later would recompile the shader mid-run
    color,
    metalness: 0.9,
    roughness: 0.3,
    emissive: color,
    emissiveIntensity: 0,
    envMap: tx.env,
    envMapIntensity: 0.15,
  });

  const g = new THREE.Group();
  const backMesh = new THREE.Mesh(faceGeo, back);
  backMesh.position.z = THICK / 2 + 0.0008;
  const frontMesh = new THREE.Mesh(faceGeo, front);
  frontMesh.rotation.y = Math.PI;
  frontMesh.position.z = -THICK / 2 - 0.0008;
  const edgeMesh = new THREE.Mesh(edgeGeo, edge);
  g.add(backMesh, frontMesh, edgeMesh);

  g.userData = {
    tierIndex,
    color,
    mats: [back, front, edge],
    shine,
    // Full-strength foil, faded out on cards far from the camera (see setCardDetail)
    foil: { bump: back.bumpScale, irid: back.iridescence, coat: back.clearcoat },
    detail: 1,
    // 0 = in the dark, 1 = fully lit by its light bank
    lit: 0,
  };
  return g;
}

/** Drive how "lit" a card looks (emissive fill + env reflections). */
export function setCardLit(card, v, envBoost = 1) {
  const [back, front, edge] = card.userData.mats;
  card.userData.lit = v;
  back.emissiveIntensity = 0.42 * v;
  front.emissiveIntensity = 0.55 * v;
  const k = 0.35 + card.userData.shine * 0.9;
  edge.emissiveIntensity = (0.15 + 0.35 * card.userData.shine) * v;
  const env = 0.05 + 0.9 * v * envBoost * k;
  back.envMapIntensity = env;
  front.envMapIntensity = env;
  edge.envMapIntensity = env;
}

/**
 * How much fine surface detail a card shows, 0..1. Foil bumps, iridescence and
 * clear coat are lovely up close, but on a card that's small on screen they
 * break up into sparkling noise, so distant cards are drawn as smooth print.
 */
export function setCardDetail(card, d) {
  const ud = card.userData;
  if (Math.abs(d - ud.detail) < 0.01) return;
  ud.detail = d;
  const back = ud.mats[0];
  back.bumpScale = ud.foil.bump * d * d;
  back.iridescence = ud.foil.irid * (0.02 + 0.98 * d); // never 0: that would recompile the shader
  back.clearcoat = ud.foil.coat * (0.3 + 0.7 * d);
}

/** Fade a card out (1 = solid). */
export function setCardOpacity(card, a) {
  const ud = card.userData;
  if (ud.opacity === a) return;
  ud.opacity = a;
  ud.mats.forEach((m) => {
    m.opacity = a;
    m.depthWrite = a > 0.98; // a fading card shouldn't hide what's behind it
  });
}

export function disposeCard(card) {
  card.userData.mats.forEach((m) => m.dispose());
}
