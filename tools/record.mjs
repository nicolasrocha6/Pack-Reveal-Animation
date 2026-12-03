// Renders the reveal to a video, frame by frame, so it never drops a frame
// and comes out sharper than a screen recording.
//
//   npm run dev                         (in another terminal: the page to record)
//   node tools/record.mjs --tier gold   (writes renders/pack-reveal-gold.mp4)
//
// Options (all optional):
//   --tier chrome|orange|blue|green|purple|gold   which rarity to pull (default gold)
//   --width 1200 --height 800    page size in CSS pixels (default 1200 x 800, 3:2)
//   --scale 2                    render at this many pixels per CSS pixel (default 2)
//   --out-width 1600             final video width; height follows (default 1600)
//   --fps 60                     frame rate (default 60)
//   --hold 3.5                   seconds to linger on the result (default 3.5)
//   --url http://localhost:5173/ the dev server
//   --av1                        also write an AV1 copy (smaller, for <source>)
//
// How it works: the page is opened with ?record, which hands its clock to us.
// Each step advances time by exactly 1/fps and draws one frame, then we take a
// screenshot (so the HTML result panel is in it too) and pipe it to ffmpeg.
// The render is supersampled (--scale) and scaled down for clean edges.
// Uses your installed Google Chrome; needs ffmpeg (brew install ffmpeg).

import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
    return acc;
  }, [])
);
const tier = args.tier ?? 'gold';
const width = +(args.width ?? 1200);
const height = +(args.height ?? 800);
const scale = +(args.scale ?? 2);
const outWidth = +(args['out-width'] ?? 1600);
const fps = +(args.fps ?? 60);
const hold = +(args.hold ?? 3.5);
const base = args.url ?? 'http://localhost:5173/';
const out = args.out ?? `renders/pack-reveal-${tier}.mp4`;
const dt = 1000 / fps;

mkdirSync(dirname(out), { recursive: true });

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
page.on('pageerror', (e) => console.error('page error:', e.message));

const url = new URL(base);
url.searchParams.set('record', '');
url.searchParams.set('tier', tier);
await page.goto(url.href);
await page.waitForFunction(() => window.__dbg?.state === 'idle', null, { timeout: 60000 });
await page.evaluate(() => document.fonts.ready);

const ffmpeg = spawn(
  'ffmpeg',
  [
    '-y', '-loglevel', 'error',
    '-f', 'image2pipe', '-framerate', String(fps), '-i', '-',
    '-vf', `scale=${outWidth}:-2:flags=lanczos`,
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    out,
  ],
  { stdio: ['pipe', 'inherit', 'inherit'] }
);
const done = new Promise((res, rej) => ffmpeg.on('close', (c) => (c === 0 ? res() : rej(new Error('ffmpeg exited ' + c)))));

// A slow, small drift of the "pointer", so the pack and the revealed card
// sway the way they do under a real cursor
const sway = (t) => [Math.sin(t * 0.7) * 0.35, Math.sin(t * 0.53 + 1) * 0.22];

let frames = 0;
async function shoot() {
  const t = frames / fps;
  const [px, py] = sway(t);
  await page.evaluate(([ms, x, y]) => window.__dbg.step(ms, x, y), [dt, px, py]);
  ffmpeg.stdin.write(await page.screenshot({ type: 'png' }));
  frames++;
  if (frames % fps === 0) process.stdout.write(`\r${(frames / fps).toFixed(0)}s rendered`);
}

// 1. The pack rises in and floats a moment
for (let i = 0; i < fps * 1.6; i++) await shoot();
// 2. Swipe it open, then run until the card is revealed
await page.evaluate(() => window.__dbg.swipe(0.75));
let guard = fps * 40;
while ((await page.evaluate(() => window.__dbg.state)) !== 'done' && guard--) await shoot();
// 3. Linger on the result while the value counts up and lands
for (let i = 0; i < fps * hold; i++) await shoot();

ffmpeg.stdin.end();
await done;
await browser.close();
console.log(`\n${frames} frames (${(frames / fps).toFixed(1)}s) → ${out}`);

if (args.av1) {
  const av1 = out.replace(/\.mp4$/, '.av1.mp4');
  await new Promise((res, rej) =>
    spawn('ffmpeg', ['-y', '-loglevel', 'error', '-i', out, '-c:v', 'libsvtav1', '-crf', '34', '-preset', '6', '-pix_fmt', 'yuv420p10le', '-movflags', '+faststart', av1], { stdio: 'inherit' })
      .on('close', (c) => (c === 0 ? res() : rej(new Error('av1 encode failed'))))
  );
  console.log(`→ ${av1}`);
}
