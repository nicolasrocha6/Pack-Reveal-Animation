import * as THREE from 'three';

// Rarity ladder, lowest to rarest. How vivid and shiny a card is tracks its
// rarity, so premium cards read as premium at a glance:
//   vivid  colour saturation of the back art (1 = as designed)
//   bright brightness of the back art
//   shine  foil / iridescence / reflections (0..1)
//   weight pull odds, in percent (they add up to 100)
//   cards  the cards you can pull at that rarity (one is picked at random);
//          value is its estimated market value in USD (placeholder figures)
export const TIERS = [
  { id: 'chrome', label: 'Common', color: '#9aa1ab', file: 'card-chrome.webp', weight: 60,
    vivid: 0.35, bright: 0.72, shine: 0.1,
    cards: [
      { file: 'fronts/pikachu.jpg', name: 'Pikachu', detail: '023/128', value: 6.49 },
      { file: 'fronts/celebi.jpg', name: 'Celebi Amazing Rare', detail: 'Vivid Voltage · 009/185', value: 14.25 },
      { file: 'fronts/mew.jpg', name: 'Mew ex', detail: '2023 Pokémon 151 · 151/165', value: 22.8 },
    ] },
  { id: 'orange', label: 'Uncommon', color: '#c8743f', file: 'card-orange.webp', weight: 20,
    vivid: 0.45, bright: 0.7, shine: 0.18,
    cards: [
      { file: 'fronts/mewtwo.jpg', name: 'Mewtwo', detail: 'Legendary Collection · 29/110 · PSA 9', value: 94.99 },
      { file: 'fronts/poliwrath.jpg', name: 'Poliwrath Holo 1st Edition', detail: '2001 Neo Discovery · PSA 9', value: 239.5 },
    ] },
  { id: 'blue', label: 'Rare', color: '#1f8fff', file: 'card-blue.webp', weight: 10,
    vivid: 0.95, bright: 0.95, shine: 0.45,
    cards: [
      { file: 'fronts/groudon.jpg', name: 'Groudon Illustration Rare', detail: 'Delta Reign · 111/105', value: 179.95 },
      { file: 'fronts/mew-gold.jpg', name: 'Mew ex Gold', detail: '2023 Pokémon 151 · 205/165', value: 318.4 },
      { file: 'fronts/vaporeon.jpg', name: 'Vaporeon ex SIR', detail: '2025 Prismatic Evolutions · PSA 9', value: 618.75 },
    ] },
  { id: 'green', label: 'Epic', color: '#3dff2b', file: 'card-green.webp', weight: 6,
    vivid: 1.25, bright: 1.08, shine: 0.75,
    cards: [
      { file: 'fronts/zoroark.jpg', name: 'Zoroark SIR', detail: 'White Flare · 143/086 · PSA 10', value: 849.99 },
      { file: 'fronts/vaporeon.jpg', name: 'Vaporeon ex SIR', detail: '2025 Prismatic Evolutions · PSA 10', value: 1849.5 },
    ] },
  { id: 'purple', label: 'Legendary', color: '#a62bff', file: 'card-purple.webp', weight: 3,
    vivid: 1.25, bright: 1.0, shine: 0.9,
    cards: [
      { file: 'fronts/rayquaza.jpg', name: 'Rayquaza Secret Rare', detail: 'Dragons Exalted · 128/124 · PSA 10', value: 2412.35 },
      { file: 'fronts/raichu.jpg', name: "Lt. Surge's Raichu 1st Edition", detail: 'Gym Heroes · 28/132 · PSA 10', value: 3587.6 },
    ] },
  { id: 'gold', label: 'Grail', color: '#ffd21a', file: 'card-gold.webp', weight: 1,
    vivid: 1.15, bright: 0.95, shine: 1,
    cards: [
      { file: 'fronts/charizard.jpg', name: 'Charizard 1st Edition Holo', detail: '1999 Base Set · 4/102 · PSA 10', value: 418750 },
    ] },
];

/** Back art graded by rarity: commons washed out and dim, premiums punchy. */
function buildArt(img, { vivid, bright }) {
  const [c, ctx] = canvas(ART_W, ART_H);
  ctx.drawImage(img, 0, 0, ART_W, ART_H);
  const d = ctx.getImageData(0, 0, ART_W, ART_H);
  const p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    const l = p[i] * 0.299 + p[i + 1] * 0.587 + p[i + 2] * 0.114;
    for (let k = 0; k < 3; k++) {
      p[i + k] = Math.max(0, Math.min(255, (l + (p[i + k] - l) * vivid) * bright));
    }
  }
  ctx.putImageData(d, 0, 0);
  return tex(c, true);
}

// Relative in the build, so the page works from any folder (e.g. inside the portfolio)
const ASSETS = import.meta.env.BASE_URL + 'assets/';

export const ART_W = 1065;
export const ART_H = 1477;

const loadImage = (src) =>
  new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = src;
  });

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d', { willReadFrequently: true })];
}

function tex(c, srgb) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  return t;
}

/**
 * Packs the foil mask into one data texture used by several material slots:
 *   R = foil amount  (iridescenceMap, bumpMap)
 *   G = roughness    (roughnessMap) — foil is glossy, print is satin
 *   B = metalness    (metalnessMap)
 */
function buildCardORM(maskImg) {
  const [c, ctx] = canvas(ART_W, ART_H);
  ctx.drawImage(maskImg, 0, 0, ART_W, ART_H);
  const d = ctx.getImageData(0, 0, ART_W, ART_H);
  const p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    const m = (p[i] * 0.299 + p[i + 1] * 0.587 + p[i + 2] * 0.114) / 255;
    const foil = Math.min(1, Math.max(0, (m - 0.08) / 0.6));
    p[i] = foil * 255;
    p[i + 1] = (0.62 - 0.5 * foil) * 255;
    p[i + 2] = foil * 255;
    p[i + 3] = 255;
  }
  ctx.putImageData(d, 0, 0);
  return tex(c, false);
}

/** A photo of the real card, cover-fitted to the card's proportions. */
function buildPhotoFront(img) {
  const [c, ctx] = canvas(ART_W, ART_H);
  const k = Math.max(ART_W / img.width, ART_H / img.height);
  const w = img.width * k, h = img.height * k;
  ctx.drawImage(img, (ART_W - w) / 2, (ART_H - h) / 2, w, h);
  return tex(c, true);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// --- Pack -----------------------------------------------------------------

// Pack wrapper art: 995 × 1580, so the texture keeps that shape
export const PACK_TEX_W = 1024;
export const PACK_TEX_H = Math.round(1024 * (1580 / 995));
export const PACK_CRIMP = 0.045; // fraction of height at top/bottom
export const PACK_TEAR = 0.11; // tear line, fraction from top (above the logo)

function buildPackTextures(artImg) {
  const W = PACK_TEX_W, H = PACK_TEX_H;
  const [c, ctx] = canvas(W, H);
  const [m, mtx] = canvas(W, H); // R foil/bump, G rough, B metal

  // The printed wrapper
  ctx.drawImage(artImg, 0, 0, W, H);

  // Foil from the art: bright areas are polished metal film, dark ink is satin
  const src = ctx.getImageData(0, 0, W, H).data;
  const orm = mtx.createImageData(W, H);
  const o = orm.data;
  for (let i = 0; i < src.length; i += 4) {
    const l = (src[i] * 0.299 + src[i + 1] * 0.587 + src[i + 2] * 0.114) / 255;
    const foil = Math.min(1, Math.max(0, (l - 0.35) / 0.5));
    o[i] = foil * 255;
    o[i + 1] = (0.55 - 0.35 * foil) * 255; // roughness
    o[i + 2] = (0.15 + 0.45 * foil) * 255; // metalness
    o[i + 3] = 255;
  }
  mtx.putImageData(orm, 0, 0);

  // Crimped seals: the art shows through, pressed into vertical ridges
  const crimp = H * PACK_CRIMP;
  for (const y0 of [0, H - crimp]) {
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(0, y0, W, crimp);
    mtx.fillStyle = 'rgb(140,60,230)';
    mtx.fillRect(0, y0, W, crimp);
    for (let x = 0; x < W; x += 10) {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillRect(x, y0, 4, crimp);
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(x + 5, y0, 2, crimp);
      mtx.fillStyle = 'rgb(255,40,230)';
      mtx.fillRect(x + 5, y0, 3, crimp);
    }
    // Seam where the seal meets the pillow
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(0, y0 ? y0 : crimp - 3, W, 3);
  }

  // Dashed tear line
  const ty = H * PACK_TEAR;
  ctx.strokeStyle = 'rgba(255,255,255,0.7)';
  ctx.setLineDash([18, 12]);
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(20, ty);
  ctx.lineTo(W - 20, ty);
  ctx.stroke();
  ctx.setLineDash([]);
  // Notches
  ctx.fillStyle = '#07070b';
  for (const x of [0, W]) {
    ctx.beginPath();
    ctx.moveTo(x, ty - 14);
    ctx.lineTo(x + (x ? -22 : 22), ty);
    ctx.lineTo(x, ty + 14);
    ctx.fill();
  }

  return { map: tex(c, true), orm: tex(m, false) };
}

// Smooth value noise for the crinkled film (no canvas filters: Safari-safe)
function buildCrinkle() {
  const S = 512;
  const [c, ctx] = canvas(S, S);
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, S, S);
  ctx.imageSmoothingEnabled = true;
  for (const [res, alpha] of [[8, 0.6], [24, 0.35], [64, 0.2]]) {
    const [n, ntx] = canvas(res, res);
    const d = ntx.createImageData(res, res);
    for (let i = 0; i < d.data.length; i += 4) {
      const v = Math.random() * 255;
      d.data[i] = d.data[i + 1] = d.data[i + 2] = v;
      d.data[i + 3] = 255;
    }
    ntx.putImageData(d, 0, 0);
    ctx.globalAlpha = alpha;
    ctx.drawImage(n, 0, 0, S, S);
  }
  // A few long creases
  ctx.globalAlpha = 0.25;
  for (let i = 0; i < 18; i++) {
    ctx.strokeStyle = Math.random() > 0.5 ? '#fff' : '#000';
    ctx.lineWidth = 1 + Math.random() * 3;
    ctx.beginPath();
    const y = Math.random() * S;
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(S * 0.3, y + rnd(40), S * 0.6, y + rnd(40), S, y + rnd(60));
    ctx.stroke();
  }
  const t = tex(c, false);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
const rnd = (a) => (Math.random() - 0.5) * a;

export async function loadAll() {
  // Canvas text only uses a web font once it has loaded
  await Promise.all(['700 80px Museo', '300 32px Museo'].map((f) => document.fonts.load(f).catch(() => {})));
  // Each rarity's tag has its own face (style.css); fetch them now, not on the reveal
  [
    ['40px Bungee', 'UNCOMMON'],
    ['40px "Bungee Inline"', 'RARE'],
    ['40px "Sedgwick Ave Display"', 'Legendary'],
  ].forEach(([f, txt]) => document.fonts.load(f, txt).catch(() => {}));
  const fileSet = [...new Set(TIERS.flatMap((t) => t.cards.map((c) => c.file)))];
  const [maskImg, packImg, frontImgs, artImgs] = await Promise.all([
    loadImage(ASSETS + 'foil-mask.webp'),
    loadImage(ASSETS + 'pack-pokemon.jpg'),
    Promise.all(fileSet.map((f) => loadImage(ASSETS + f))),
    Promise.all(TIERS.map((t) => loadImage(ASSETS + t.file))),
  ]);
  const arts = artImgs.map((img, i) => buildArt(img, TIERS[i]));
  return {
    arts,
    cardORM: buildCardORM(maskImg),
    // One texture per photo, keyed by file (tiers can share a card)
    fronts: new Map(fileSet.map((f, i) => [f, buildPhotoFront(frontImgs[i])])),
    pack: buildPackTextures(packImg),
    crinkle: buildCrinkle(),
  };
}
