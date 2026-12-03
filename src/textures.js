import * as THREE from 'three';

// Rarity ladder, lowest to rarest. How vivid and shiny a card is tracks its
// rarity, so premium cards read as premium at a glance:
//   vivid  colour saturation of the back art (1 = as designed)
//   bright brightness of the back art
//   shine  foil / iridescence / reflections (0..1)
//   front  the card you can pull at that rarity (shown on the reveal);
//          value is its estimated market value in USD (placeholder figures)
export const TIERS = [
  { id: 'chrome', label: 'Common', color: '#9aa1ab', file: 'card-chrome.png', weight: 30,
    vivid: 0.35, bright: 0.72, shine: 0.1,
    front: { file: 'fronts/mew.jpg', name: 'Mew ex', detail: '2023 Pokémon 151 · PSA 9', value: 85 } },
  { id: 'orange', label: 'Uncommon', color: '#c8743f', file: 'card-orange.png', weight: 24,
    vivid: 0.45, bright: 0.7, shine: 0.18,
    front: { file: 'fronts/poliwrath.jpg', name: 'Poliwrath Holo 1st Edition', detail: '2001 Neo Discovery · PSA 9', value: 240 } },
  { id: 'blue', label: 'Rare', color: '#1f8fff', file: 'card-blue.png', weight: 18,
    vivid: 0.95, bright: 0.95, shine: 0.45,
    front: { file: 'fronts/vaporeon.jpg', name: 'Vaporeon ex SIR', detail: '2025 Prismatic Evolutions · PSA 9', value: 620 } },
  { id: 'green', label: 'Epic', color: '#3dff2b', file: 'card-green.png', weight: 14,
    vivid: 1.25, bright: 1.08, shine: 0.75,
    front: { file: 'fronts/vaporeon.jpg', name: 'Vaporeon ex SIR', detail: '2025 Prismatic Evolutions · PSA 10', value: 1850 } },
  { id: 'purple', label: 'Legendary', color: '#a62bff', file: 'card-purple.png', weight: 9,
    vivid: 1.25, bright: 1.0, shine: 0.9,
    front: { file: 'fronts/kobe.jpg', name: 'Kobe Bryant Auto Patch /15', detail: '2003-04 UD Exquisite · PSA 8', value: 48000 } },
  { id: 'gold', label: 'Grail', color: '#ffd21a', file: 'card-gold.png', weight: 5,
    vivid: 1.15, bright: 0.95, shine: 1,
    front: { file: 'fronts/mantle.jpg', name: 'Mickey Mantle #311', detail: '1952 Topps · SGC 9', value: 2750000 } },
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

export function buildFront(tier) {
  const [c, ctx] = canvas(ART_W, ART_H);
  const W = ART_W, H = ART_H;
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#16171d');
  g.addColorStop(1, '#0a0a0e');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // Tier-coloured frame
  ctx.strokeStyle = tier.color;
  ctx.lineWidth = 18;
  roundRect(ctx, 46, 46, W - 92, H - 92, 40);
  ctx.stroke();

  // Art window
  const ag = ctx.createRadialGradient(W / 2, 560, 40, W / 2, 560, 520);
  ag.addColorStop(0, tier.color + '66');
  ag.addColorStop(1, '#0d0e13');
  ctx.fillStyle = ag;
  roundRect(ctx, 100, 170, W - 200, 820, 24);
  ctx.fill();

  // Silhouette
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.beginPath();
  ctx.arc(W / 2, 480, 150, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(W / 2, 960, 330, 300, 0, Math.PI, 0);
  ctx.fill();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#fff';
  ctx.font = '700 92px Museo, "DM Sans Variable", sans-serif';
  ctx.fillText('PLAYER NAME', W / 2, 1130);
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  ctx.font = '600 44px Museo, "DM Sans Variable", sans-serif';
  ctx.fillText('Placeholder card front', W / 2, 1200);

  // Tier pill
  ctx.font = '700 46px Museo, "DM Sans Variable", sans-serif';
  const label = tier.label.toUpperCase();
  const tw = ctx.measureText(label).width + 80;
  ctx.fillStyle = tier.color;
  roundRect(ctx, W / 2 - tw / 2, 1260, tw, 84, 42);
  ctx.fill();
  ctx.fillStyle = '#0a0a0e';
  ctx.fillText(label, W / 2, 1318);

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

export const PACK_TEX_W = 1024;
export const PACK_TEX_H = 1480;
export const PACK_CRIMP = 0.055; // fraction of height at top/bottom
export const PACK_TEAR = 0.125; // tear line, fraction from top

function buildPackTextures(maskImg) {
  const W = PACK_TEX_W, H = PACK_TEX_H;
  const [c, ctx] = canvas(W, H);
  const [m, mtx] = canvas(W, H); // R foil/bump, G rough, B metal

  // Base film: dark gunmetal
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#202127');
  g.addColorStop(1, '#121318');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  mtx.fillStyle = 'rgb(0,90,150)';
  mtx.fillRect(0, 0, W, H);

  // Card art (the mask doubles as the pack's chrome graphic)
  const aw = W * 0.8, ah = aw * (ART_H / ART_W);
  const ax = (W - aw) / 2, ay = H * 0.6 - ah / 2;
  ctx.save();
  roundRect(ctx, ax, ay, aw, ah, 50);
  ctx.clip();
  ctx.drawImage(maskImg, ax, ay, aw, ah);
  ctx.restore();
  // Foil channel from the same art
  mtx.save();
  roundRect(mtx, ax, ay, aw, ah, 50);
  mtx.clip();
  mtx.globalCompositeOperation = 'lighter';
  mtx.drawImage(maskImg, ax, ay, aw, ah);
  mtx.restore();

  // Header text
  ctx.textAlign = 'center';
  ctx.fillStyle = '#f2f3f7';
  ctx.font = '700 84px Museo, "DM Sans Variable", sans-serif';
  ctx.letterSpacing = '4px';
  ctx.fillText('LIGHTS OUT', W / 2, H * 0.215);
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.font = '300 32px Museo, "DM Sans Variable", sans-serif';
  ctx.letterSpacing = '6px';
  ctx.fillText('1 CARD  ·  SERIES 01', W / 2, H * 0.255);
  ctx.letterSpacing = '0px';

  // Crimped seals: vertical serrations
  const crimp = H * PACK_CRIMP;
  for (const y0 of [0, H - crimp]) {
    ctx.fillStyle = '#2a2b31';
    ctx.fillRect(0, y0, W, crimp);
    mtx.fillStyle = 'rgb(140,60,230)';
    mtx.fillRect(0, y0, W, crimp);
    for (let x = 0; x < W; x += 10) {
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(x, y0, 4, crimp);
      mtx.fillStyle = 'rgb(255,40,230)';
      mtx.fillRect(x + 5, y0, 3, crimp);
    }
  }

  // Dashed tear line
  const ty = H * PACK_TEAR;
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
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
  const fileSet = [...new Set(TIERS.map((t) => t.front?.file).filter(Boolean))];
  const [maskImg, frontImgs, artImgs] = await Promise.all([
    loadImage('/assets/foil-mask.png'),
    Promise.all(fileSet.map((f) => loadImage('/assets/' + f))),
    Promise.all(TIERS.map((t) => loadImage('/assets/' + t.file))),
  ]);
  const arts = artImgs.map((img, i) => buildArt(img, TIERS[i]));
  // One texture per photo, shared by tiers that use the same card
  const photoTex = new Map(fileSet.map((f, i) => [f, buildPhotoFront(frontImgs[i])]));
  return {
    arts,
    cardORM: buildCardORM(maskImg),
    fronts: TIERS.map((t) => (t.front ? photoTex.get(t.front.file) : buildFront(t))),
    pack: buildPackTextures(maskImg),
    crinkle: buildCrinkle(),
  };
}
