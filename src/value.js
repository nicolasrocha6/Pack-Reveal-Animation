import gsap from 'gsap';
import { sfx } from './audio.js';

// The card's value rolls up on a mechanical counter: each digit is a strip
// that scrolls, and a digit only turns over while the one to its right rolls
// past 9 → 0, like an odometer. Fast columns blur; new leading digits slide
// in as the number grows. Rarer cards count longer and land harder.
// It counts in cents: columns 0 and 1 are the cents, raised and smaller.

const ROW = 1.08; // em, height of one digit row (matches .odo .strip span)
const COUNT = [0.9, 1.1, 1.4, 1.8, 2.3, 2.9]; // seconds, by tier

const CENTS = 2; // digits after the point

let cols = []; // [{ el, strip, k }] k = power of ten, in cents
let seps = []; // [{ el, k }] comma to the right of column k

const toCents = (dollars) => Math.max(0, Math.round(dollars * 100));

export function buildCounter(root, value) {
  root.innerHTML = '';
  root.setAttribute('role', 'img');
  root.setAttribute('aria-label', '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  setGlow(root, 0);
  cols = [];
  seps = [];
  const sym = document.createElement('span');
  sym.className = 'sym';
  sym.textContent = '$';
  sym.setAttribute('aria-hidden', 'true');
  root.append(sym);
  const n = Math.max(CENTS + 1, String(toCents(value)).length);
  for (let k = n - 1; k >= 0; k--) {
    if (k === CENTS - 1) {
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.textContent = '.';
      dot.setAttribute('aria-hidden', 'true');
      root.append(dot);
    }
    const el = document.createElement('span');
    el.className = k < CENTS ? 'col cents' : 'col';
    el.setAttribute('aria-hidden', 'true');
    const strip = document.createElement('span');
    strip.className = 'strip';
    for (let d = 0; d <= 10; d++) {
      const s = document.createElement('span');
      s.textContent = d % 10;
      strip.append(s);
    }
    el.append(strip);
    root.append(el);
    cols.push({ el, strip, k });
    if (k > CENTS && (k - CENTS) % 3 === 0) {
      const sep = document.createElement('span');
      sep.className = 'sep';
      sep.textContent = ',';
      sep.setAttribute('aria-hidden', 'true');
      root.append(sep);
      seps.push({ el: sep, k });
    }
  }
  render(0, 0);
}

function render(v, rate) {
  // Positions from the ones column up: pos_k = digit + carry from below
  let below = v % 10;
  const pos = [below];
  for (let k = 1; k < cols.length; k++) {
    const p = (Math.floor(v / 10 ** k) % 10) + Math.max(0, below - 9);
    pos.push(p);
    below = p;
  }
  for (const c of cols) {
    c.strip.style.transform = `translateY(${-pos[c.k] * ROW}em)`;
    const speed = rate / 10 ** c.k; // digits per second through this column
    const blur = Math.min(1, Math.max(0, (speed - 10) / 60)) * 3;
    c.strip.style.filter = blur > 0.05 ? `blur(${blur.toFixed(2)}px)` : '';
    // Leading dollar digits slide in as they're reached; $0 always shows
    c.el.classList.toggle('off', c.k > CENTS && v < 10 ** c.k);
  }
  for (const s of seps) s.el.classList.toggle('off', v < 10 ** s.k);
}

/** The glow behind the number: 0 = resting, 1 = full flare. */
function setGlow(root, f) {
  root.style.setProperty('--flare', f.toFixed(3));
}

/** Count up to `value` dollars. Returns the timeline so the caller can place it. */
export function playCounter(root, dollars, tier) {
  const value = toCents(dollars);
  const dur = COUNT[tier] ?? 1.2;
  const st = { v: 0 };
  let lastV = 0, lastT = performance.now(), lastTick = 0, lastStep = -1;
  // Tick on the second-highest digit, so it ticks at a readable pace
  const step = 10 ** Math.max(0, String(Math.round(value)).length - 2);
  const tl = gsap.timeline();
  tl.to(st, {
    v: value,
    duration: dur,
    ease: 'expo.out',
    onUpdate() {
      const now = performance.now();
      const rate = Math.abs(st.v - lastV) / Math.max((now - lastT) / 1000, 1e-3);
      lastV = st.v;
      lastT = now;
      render(st.v, rate);
      const s = Math.floor(st.v / step);
      if (s !== lastStep && now - lastTick > 45) {
        lastStep = s;
        lastTick = now;
        sfx.count(st.v / value);
      }
    },
    onComplete() {
      render(value, 0);
      sfx.cash(tier);
    },
  });
  // Land: the glow behind the number flares and settles, bigger for rarer cards
  const g = { v: 0.35 + tier * 0.13 };
  tl.to(g, { v: 0, duration: 1.4, ease: 'power2.out', onUpdate: () => setGlow(root, g.v) }, dur);
  // Land: a punch that grows with rarity
  const punch = 1.06 + tier * 0.025;
  tl.fromTo(root, { scale: punch }, { scale: 1, duration: 0.7, ease: 'elastic.out(1, 0.45)', immediateRender: false }, dur);
  return tl;
}
