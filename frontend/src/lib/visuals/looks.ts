/**
 * Full-stage looks for Ultron's HUD: Iris, Waveform, Constellation and Halo.
 *
 * Each look draws with Canvas 2D on a transparent canvas behind the HUD panels. The focal point
 * is the centre column (between the transcript panel on the left and the system panels on the
 * right); everything that reaches under the panels is dimmed.
 *
 * Rules every look follows:
 * - colours come only from frame.accent / deep / hot, plus white and black;
 * - every phase change is eased by a two-stage exponential filter (about 450 ms to settle, no
 *   velocity jump at the start), the voice level by an envelope follower (60 ms attack,
 *   250 ms release), and everything is integrated with dt, so the frame rate does not matter;
 * - reduced motion moves about a third as much and drops level-driven brightness;
 * - nothing is allocated per frame: geometry lives in typed arrays made at resize, colour
 *   strings, gradients and glow sprites are rebuilt only when the palette or size changes, and
 *   per-element alpha goes through globalAlpha. Glow is additive ('lighter'), never shadowBlur.
 */

import type { RGB, Visual, VisualFrame, VisualPhase, VisualSpec } from './types';

const TAU = Math.PI * 2;

/** fraction of the way to the target covered this frame, for a rate k (1/s) */
const ease = (k: number, dt: number) => 1 - Math.exp(-k * dt);
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smoothstep = (e0: number, e1: number, x: number) => {
  const u = clamp01((x - e0) / (e1 - e0));
  return u * u * (3 - 2 * u);
};
/** wrap an angle to -PI..PI */
const wrapPi = (a: number) => {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
};
const finite = (x: number, fallback: number) => (Number.isFinite(x) ? x : fallback);

/** small deterministic PRNG so every look is the same on every load */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** roughly normal, mean 0, sd 1 */
const gauss = (r: () => number) => (r() + r() + r() + r() - 2) * 1.7320508;

const PHASES: readonly VisualPhase[] = ['idle', 'listening', 'thinking', 'speaking'];
const IDLE = 0;
const LISTEN = 1;
const THINK = 2;
const SPEAK = 3;

/** Shared, frame-rate independent motion state: eased phase weights, voice envelope, reduced. */
class Motion {
  /** eased weight of each phase, sums to 1 */
  readonly w = new Float64Array(4);
  private readonly w1 = new Float64Array(4);
  /** voice envelope, 60 ms attack and 250 ms release */
  level = 0;
  /** 1 normally, eases to 0.35 with reduced motion: multiplies every movement */
  amt = 1;
  /** 1 normally, eases to 0 with reduced motion: multiplies level-driven brightness */
  pulse = 1;
  private started = false;

  update(f: VisualFrame) {
    const dt = clamp01(finite(f.dt, 0) * 10) / 10;
    let idx = PHASES.indexOf(f.phase);
    if (idx < 0) idx = IDLE;
    const lv = clamp01(finite(f.level, 0));
    if (!this.started) {
      this.started = true;
      for (let i = 0; i < 4; i++) this.w[i] = this.w1[i] = i === idx ? 1 : 0;
      this.level = lv;
      this.amt = f.reduced ? 0.35 : 1;
      this.pulse = f.reduced ? 0 : 1;
      return;
    }
    const e = ease(11, dt);
    for (let i = 0; i < 4; i++) {
      this.w1[i] += ((i === idx ? 1 : 0) - this.w1[i]) * e;
      this.w[i] += (this.w1[i] - this.w[i]) * e;
    }
    this.level += (lv - this.level) * ease(lv > this.level ? 1 / 0.06 : 1 / 0.25, dt);
    this.amt += ((f.reduced ? 0.35 : 1) - this.amt) * ease(4, dt);
    this.pulse += ((f.reduced ? 0 : 1) - this.pulse) * ease(4, dt);
  }
}

type Sprite = HTMLCanvasElement | OffscreenCanvas;

function makeCanvas(size: number): Sprite | null {
  try {
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      const c = document.createElement('canvas');
      c.width = c.height = size;
      return c;
    }
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(size, size);
  } catch {
    /* no canvas available (tests, workers without OffscreenCanvas) */
  }
  return null;
}

const rgbStr = (c: RGB) => `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])})`;
const rgbaStr = (c: RGB, a: number) =>
  `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${Math.round(a * 1000) / 1000})`;

/** Colour strings and tone gain, rebuilt only when the frame's palette changes. */
class Palette {
  private readonly key = new Float64Array(10).fill(-1);
  accent = 'rgb(0,0,0)';
  deep = 'rgb(0,0,0)';
  hot = 'rgb(0,0,0)';
  a: RGB = [0, 0, 0];
  d: RGB = [0, 0, 0];
  h: RGB = [0, 0, 0];
  bright = false;
  /** overall light multiplier: deep tone is restrained, bright tone is lighter and hotter */
  gain = 1;

  /** returns true when the colours changed */
  sync(f: VisualFrame): boolean {
    const k = this.key;
    const tone = f.tone === 'bright' ? 1 : 0;
    if (
      k[0] === f.accent[0] && k[1] === f.accent[1] && k[2] === f.accent[2] &&
      k[3] === f.deep[0] && k[4] === f.deep[1] && k[5] === f.deep[2] &&
      k[6] === f.hot[0] && k[7] === f.hot[1] && k[8] === f.hot[2] && k[9] === tone
    ) return false;
    k[0] = f.accent[0]; k[1] = f.accent[1]; k[2] = f.accent[2];
    k[3] = f.deep[0]; k[4] = f.deep[1]; k[5] = f.deep[2];
    k[6] = f.hot[0]; k[7] = f.hot[1]; k[8] = f.hot[2]; k[9] = tone;
    this.a = [f.accent[0], f.accent[1], f.accent[2]];
    this.d = [f.deep[0], f.deep[1], f.deep[2]];
    this.h = [f.hot[0], f.hot[1], f.hot[2]];
    this.accent = rgbStr(this.a);
    this.deep = rgbStr(this.d);
    this.hot = rgbStr(this.h);
    this.bright = tone === 1;
    this.gain = this.bright ? 1.45 : 1;
    return true;
  }
}

/** a soft round glow: hot centre, accent body, deep fringe */
function glowSprite(p: Palette, size = 128): Sprite | null {
  const c = makeCanvas(size);
  const g = c?.getContext('2d') as CanvasRenderingContext2D | null | undefined;
  if (!c || !g) return null;
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, rgbaStr(p.h, 1));
  grad.addColorStop(0.1, rgbaStr(p.h, 0.7));
  grad.addColorStop(0.28, rgbaStr(p.a, 0.28));
  grad.addColorStop(0.6, rgbaStr(p.d, 0.07));
  grad.addColorStop(1, rgbaStr(p.d, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

/** a soft annulus; its brightest radius is RING_PEAK of the sprite's half size */
const RING_PEAK = 0.7;
function ringSprite(p: Palette, size = 256): Sprite | null {
  const c = makeCanvas(size);
  const g = c?.getContext('2d') as CanvasRenderingContext2D | null | undefined;
  if (!c || !g) return null;
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, rgbaStr(p.d, 0));
  grad.addColorStop(0.38, rgbaStr(p.d, 0));
  grad.addColorStop(0.6, rgbaStr(p.d, 0.28));
  grad.addColorStop(RING_PEAK, rgbaStr(p.a, 0.42));
  grad.addColorStop(0.8, rgbaStr(p.d, 0.2));
  grad.addColorStop(1, rgbaStr(p.d, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

/** Common plumbing: size, layout of the centre column, palette, sprites, the frame loop. */
abstract class Look implements Visual {
  protected W = 1;
  protected H = 1;
  protected dpr = 1;
  /** focal centre */
  protected cx = 0.5;
  protected cy = 0.4;
  /** half width of the clear centre column between the side panels */
  protected hw = 0.5;
  protected readonly m = new Motion();
  protected readonly pal = new Palette();
  protected glow: Sprite | null = null;
  protected ring: Sprite | null = null;
  protected disposed = false;
  private sized = false;
  private coloured = false;

  constructor(protected ctx: CanvasRenderingContext2D) {}

  resize(width: number, height: number, dpr: number) {
    this.W = Math.max(1, finite(width, 1));
    this.H = Math.max(1, finite(height, 1));
    this.dpr = Math.max(0.5, finite(dpr, 1));
    this.cx = this.W / 2;
    this.cy = this.H * 0.4;
    // desktop: panels are 340 px wide with 24 px margins and a 16 px gap, so the column is
    // W - 2 * 380; phone: the panels stack, so the whole width is the column
    this.hw = this.W >= 900 ? Math.max(220, (this.W - 760) / 2) : this.W / 2;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.sized = true;
    this.layout();
    if (this.coloured) this.colours();
  }

  draw(f: VisualFrame) {
    if (this.disposed) return;
    if (!this.sized) {
      const c = this.ctx.canvas as HTMLCanvasElement | undefined;
      const d = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1;
      this.resize(c && c.width ? c.width / d : 1440, c && c.height ? c.height / d : 900, d);
    }
    this.m.update(f);
    if (this.pal.sync(f)) {
      this.glow = glowSprite(this.pal);
      this.ring = ringSprite(this.pal);
      this.coloured = true;
      this.colours();
    }
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    this.render(f, clamp01(finite(f.dt, 0) * 10) / 10, finite(f.t, 0));
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  dispose() {
    this.disposed = true;
    this.glow = null;
    this.ring = null;
    this.release();
  }

  /** dim anything that reaches under the side panels (1 in the column, `floor` far out) */
  protected side(x: number, floor = 0.18) {
    const d = Math.abs(x - this.cx);
    return 1 - (1 - floor) * smoothstep(this.hw * 0.8, this.hw * 1.55, d);
  }

  protected sprite(s: Sprite | null, x: number, y: number, size: number, alpha: number) {
    if (!s || alpha <= 0.002 || size <= 0) return;
    this.ctx.globalAlpha = clamp01(alpha);
    this.ctx.drawImage(s, x - size / 2, y - size / 2, size, size);
  }

  /** recompute geometry after a resize */
  protected abstract layout(): void;
  /** rebuild gradients after a palette or size change */
  protected colours(): void {}
  protected abstract render(f: VisualFrame, dt: number, t: number): void;
  protected release(): void {}
}

// ------------------------------------------------------------------------------------------
// Iris: one mechanical eye

class IrisLook extends Look {
  private static readonly N = 460;
  private static readonly NF = 64;
  private static readonly BUCKETS = [0.16, 0.28, 0.42, 0.62];
  private static readonly TICKS = 120;
  private static readonly CK = 96;
  private readonly coll = new Float32Array(IrisLook.CK);

  // fibres, sorted by brightness bucket
  private readonly ang = new Float32Array(IrisLook.N);
  private readonly len = new Float32Array(IrisLook.N);
  private readonly lean = new Float32Array(IrisLook.N);
  private readonly inner = new Float32Array(IrisLook.N);
  private readonly wob = new Float32Array(IrisLook.N);
  private readonly bucketEnd = new Int32Array(IrisLook.BUCKETS.length);
  // long bright filaments
  private readonly fAng = new Float32Array(IrisLook.NF);
  private readonly fLen = new Float32Array(IrisLook.NF);
  // tick directions
  private readonly tc = new Float32Array(IrisLook.TICKS);
  private readonly ts = new Float32Array(IrisLook.TICKS);

  private R = 100;
  private fibreGrad: CanvasGradient | null = null;
  private rot = 0;
  private tick = 0;
  private seg = 0;
  private scan = 0;
  private pupil = 0.25;
  private dx = 0;
  private dy = 0;
  private scale = 1;
  private focusAt = -100;
  private nextFocus = 7;
  private twist = 0;
  private readonly rand = rng(0x1915);

  constructor(ctx: CanvasRenderingContext2D) {
    super(ctx);
    const r = rng(0x7a11);
    const N = IrisLook.N;
    const B = IrisLook.BUCKETS.length;
    // brightness varies by sector so the iris has crypts and bright bands, like a real one
    const tmp: { a: number; b: number }[] = [];
    for (let i = 0; i < N; i++) {
      const a = (i / N) * TAU + (r() - 0.5) * (TAU / N) * 1.6;
      const sector = 0.5 + 0.3 * Math.sin(a * 7 + 1.3) + 0.2 * Math.sin(a * 17 + 0.4);
      const v = clamp01(sector * 0.75 + r() * 0.45);
      tmp.push({ a, b: Math.min(B - 1, Math.floor(v * B)) });
    }
    tmp.sort((p, q) => p.b - q.b);
    for (let i = 0; i < N; i++) {
      this.ang[i] = tmp[i].a;
      this.bucketEnd[tmp[i].b] = i + 1;
      this.len[i] = 0.55 + 0.45 * Math.pow(r(), 0.6);
      this.lean[i] = 0.05 + r() * 0.1;
      this.inner[i] = 1.02 + r() * 0.08;
      this.wob[i] = r() * TAU;
    }
    for (let b = 1; b < B; b++) if (this.bucketEnd[b] < this.bucketEnd[b - 1]) this.bucketEnd[b] = this.bucketEnd[b - 1];
    for (let i = 0; i < IrisLook.NF; i++) {
      this.fAng[i] = r() * TAU;
      this.fLen[i] = 0.7 + r() * 0.3;
    }
    for (let k = 0; k < IrisLook.CK; k++) this.coll[k] = 0.93 + 0.1 * r() + 0.04 * Math.sin(k * 0.9);
    for (let i = 0; i < IrisLook.TICKS; i++) {
      const a = (i / IrisLook.TICKS) * TAU;
      this.tc[i] = Math.cos(a);
      this.ts[i] = Math.sin(a);
    }
  }

  protected layout() {
    this.R = Math.max(40, Math.min(this.hw * 0.85, this.H * 0.29));
  }

  protected colours() {
    const R = this.R;
    const G = R * 0.92;
    const g = this.ctx.createRadialGradient(0, 0, 0, 0, 0, G);
    const p = this.pal;
    const s = (r: number) => clamp01(r / G);
    g.addColorStop(0, rgbaStr(p.h, 0));
    g.addColorStop(s(R * 0.16), rgbaStr(p.h, 1));
    g.addColorStop(s(R * 0.34), rgbaStr(p.h, 0.75));
    g.addColorStop(s(R * 0.44), rgbaStr(p.a, 0.85));
    g.addColorStop(s(R * 0.6), rgbaStr(p.a, 0.5));
    g.addColorStop(s(R * 0.72), rgbaStr(p.d, 0.6));
    g.addColorStop(s(R * 0.8), rgbaStr(p.d, 0.25));
    g.addColorStop(1, rgbaStr(p.d, 0));
    this.fibreGrad = g;
  }

  protected render(f: VisualFrame, dt: number, t: number) {
    const { ctx, m, pal } = this;
    const w = m.w;
    const amt = m.amt;
    const gain = pal.gain;
    const lv = m.level;
    const lvL = lv * w[LISTEN];
    const lvS = lv * w[SPEAK];
    const R = this.R;
    const Ri = R * 0.8;

    // idle focus: every 10-18 s the pupil tightens over ~0.9 s and relaxes over ~2 s
    if (t < this.focusAt - 1) this.focusAt = -100; // clock went backwards
    if (t > this.nextFocus) {
      this.focusAt = t;
      this.nextFocus = t + 10 + this.rand() * 8;
    }
    const ft = t - this.focusAt;
    const focus = ft < 0.9 ? smoothstep(0, 0.9, ft) : 1 - smoothstep(1.3, 3.3, ft);

    const pupilTarget =
      w[IDLE] * (0.25 - 0.05 * focus * (0.4 + 0.6 * amt)) +
      w[LISTEN] * (0.29 + 0.1 * lv) +
      w[THINK] * 0.21 +
      w[SPEAK] * (0.245 + 0.03 * lv);
    this.pupil += (pupilTarget - this.pupil) * ease(14, dt);

    // rotation, ticks, segments, scanner
    this.rot += (w[IDLE] * 0.012 + w[LISTEN] * 0.02 + w[THINK] * 0.32 + w[SPEAK] * 0.04) * amt * dt;
    this.tick -= 0.006 * amt * dt;
    this.seg += (0.03 + w[THINK] * 0.22) * amt * dt;
    this.scan = (this.scan + (1.4 + 0.8 * w[THINK]) * (0.5 + 0.5 * amt) * dt) % TAU;
    this.twist += (0.38 * lvL * amt - this.twist) * ease(10, dt);

    // the eye drifts a little when idle, and looks straight ahead when someone talks
    const drift = R * 0.022 * w[IDLE] * amt;
    const tdx = drift * (Math.sin(t * 0.11) + 0.6 * Math.sin(t * 0.071 + 1.3));
    const tdy = drift * 0.6 * (Math.sin(t * 0.083 + 2.1) + 0.5 * Math.sin(t * 0.13));
    this.dx += (tdx - this.dx) * ease(2, dt);
    this.dy += (tdy - this.dy) * ease(2, dt);
    this.scale += (1 + 0.055 * lvS * amt - this.scale) * ease(18, dt);

    const p = this.pupil * R;
    const ex = this.cx + this.dx;
    const ey = this.cy + this.dy;

    // soft light in the body of the iris (a ring, so the pupil stays black)
    const amb = (0.22 + 0.12 * lvS * m.pulse + 0.05 * w[THINK]) * gain;
    const ringSize = ((R * 0.52 * this.scale) / RING_PEAK) * 2;
    this.sprite(this.ring, ex, ey, ringSize, amb * (pal.bright ? 0.9 : 0.7));

    ctx.save();
    ctx.translate(ex, ey);
    ctx.scale(this.scale, this.scale);

    // fibres: one curved stroke each, batched by brightness
    if (this.fibreGrad) ctx.strokeStyle = this.fibreGrad;
    else ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 0.8;
    const ext = (0.24 * lvS + 0.08 * lvL) * amt;
    const tw = this.twist;
    const rot = this.rot;
    const wt = t * 0.6 * amt;
    let start = 0;
    const B = IrisLook.BUCKETS;
    const fibreGain = (0.85 + 0.15 * w[THINK] + 0.2 * lv * m.pulse) * gain;
    for (let b = 0; b < B.length; b++) {
      const end = this.bucketEnd[b];
      if (end > start) {
        ctx.globalAlpha = clamp01(B[b] * fibreGain);
        ctx.beginPath();
        for (let i = start; i < end; i++) this.fibre(i, rot, p, Ri, ext, tw, wt);
        ctx.stroke();
      }
      start = end;
    }

    // a few long, brighter filaments
    ctx.strokeStyle = pal.hot;
    ctx.lineWidth = 1;
    ctx.globalAlpha = clamp01((0.16 + 0.12 * lv * m.pulse) * gain);
    ctx.beginPath();
    for (let i = 0; i < IrisLook.NF; i++) {
      const a = this.fAng[i] + rot;
      const r0 = p * 1.15;
      const r1 = p + (Ri - p) * this.fLen[i] * 0.8 * (1 + ext);
      const a1 = a + 0.06 + tw;
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      ctx.lineTo(Math.cos(a1) * r1, Math.sin(a1) * r1);
    }
    ctx.stroke();

    // collarette: the jagged ridge a third of the way out, where the fibres gather
    ctx.strokeStyle = pal.hot;
    ctx.lineWidth = 0.9;
    ctx.globalAlpha = clamp01((0.17 + 0.08 * lv * m.pulse) * gain);
    ctx.beginPath();
    {
      const K = IrisLook.CK;
      const rc = p + (Ri - p) * 0.3 * (1 + ext * 0.5);
      for (let k = 0; k <= K; k++) {
        const kk = k === K ? 0 : k;
        const a = (kk / K) * TAU + rot;
        const r = rc * this.coll[kk];
        if (k === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
    }
    ctx.stroke();

    // thinking: the fibres under the scanner light up as it passes
    if (w[THINK] > 0.02) {
      ctx.strokeStyle = pal.hot;
      ctx.lineWidth = 0.9;
      const scan = this.scan;
      const N = IrisLook.N;
      // three bands trailing the scanner, so the light fades behind it instead of ending
      for (let band = 0; band < 3; band++) {
        const lo = -0.12 - band * 0.22;
        const hi = band === 0 ? 0.02 : -0.12 - (band - 1) * 0.22;
        ctx.globalAlpha = clamp01((0.34 - band * 0.1) * w[THINK] * gain);
        ctx.beginPath();
        for (let i = 0; i < N; i++) {
          const d = wrapPi(this.ang[i] + rot - scan - 0.06);
          if (d < lo || d >= hi) continue;
          this.fibre(i, rot, p, Ri, ext, tw, wt);
        }
        ctx.stroke();
      }
    }

    // pupil edge: the sharpest light on screen
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 5;
    ctx.globalAlpha = clamp01((0.1 + 0.08 * lv * m.pulse) * gain);
    ctx.beginPath();
    ctx.arc(0, 0, p * 1.02, 0, TAU);
    ctx.stroke();
    ctx.strokeStyle = pal.hot;
    ctx.lineWidth = 1.3;
    ctx.globalAlpha = clamp01((0.75 + 0.25 * lv * m.pulse) * gain);
    ctx.beginPath();
    ctx.arc(0, 0, p, 0, TAU);
    ctx.stroke();

    // limbus: the dark outer edge of the iris
    ctx.strokeStyle = pal.deep;
    ctx.lineWidth = 1;
    ctx.globalAlpha = clamp01(0.7 * gain);
    ctx.beginPath();
    ctx.arc(0, 0, Ri * (1 + ext * 0.6), 0, TAU);
    ctx.stroke();
    ctx.restore();

    // fixed housing: outer ring with ticks, segmented bezel, cardinal marks, scanner
    const cx = this.cx;
    const cy = this.cy;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 1;
    ctx.globalAlpha = clamp01(0.3 * gain);
    ctx.beginPath();
    ctx.arc(0, 0, R, 0, TAU);
    ctx.stroke();

    ctx.rotate(this.tick);
    ctx.globalAlpha = clamp01(0.26 * gain);
    ctx.beginPath();
    for (let i = 0; i < IrisLook.TICKS; i++) {
      if (i % 10 === 0) continue;
      const l = i % 5 === 0 ? 7 : 3.5;
      ctx.moveTo(this.tc[i] * (R - 2), this.ts[i] * (R - 2));
      ctx.lineTo(this.tc[i] * (R - 2 - l), this.ts[i] * (R - 2 - l));
    }
    ctx.stroke();
    ctx.strokeStyle = pal.hot;
    ctx.globalAlpha = clamp01(0.5 * gain);
    ctx.beginPath();
    for (let i = 0; i < IrisLook.TICKS; i += 10) {
      ctx.moveTo(this.tc[i] * (R - 2), this.ts[i] * (R - 2));
      ctx.lineTo(this.tc[i] * (R - 14), this.ts[i] * (R - 14));
    }
    ctx.stroke();
    ctx.rotate(-this.tick);

    ctx.strokeStyle = pal.accent;
    ctx.globalAlpha = clamp01((0.15 + 0.1 * w[THINK]) * gain);
    ctx.beginPath();
    for (let k = 0; k < 3; k++) {
      const a = this.seg + (k * TAU) / 3;
      ctx.moveTo(Math.cos(a) * R * 1.075, Math.sin(a) * R * 1.075);
      ctx.arc(0, 0, R * 1.075, a, a + 1.25);
    }
    ctx.stroke();

    ctx.strokeStyle = pal.hot;
    ctx.globalAlpha = clamp01(0.4 * gain);
    ctx.beginPath();
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      const c = Math.cos(a);
      const s = Math.sin(a);
      ctx.moveTo(c * R * 1.11, s * R * 1.11);
      ctx.lineTo(c * R * 1.15, s * R * 1.15);
    }
    ctx.stroke();

    // thinking: a scanning arc with a fading tail travels around the bezel
    if (w[THINK] > 0.02) {
      ctx.strokeStyle = pal.hot;
      ctx.lineWidth = 1.6;
      const rs = R * 1.035;
      const seg = 0.075;
      for (let s = 0; s < 10; s++) {
        const k = 1 - s / 10;
        ctx.globalAlpha = clamp01(0.85 * w[THINK] * k * k * gain);
        ctx.beginPath();
        ctx.arc(0, 0, rs, this.scan - (s + 1) * seg, this.scan - s * seg);
        ctx.stroke();
      }
      ctx.restore();
      this.sprite(this.glow, cx + Math.cos(this.scan) * rs, cy + Math.sin(this.scan) * rs, 34, 0.7 * w[THINK] * gain);
    } else {
      ctx.restore();
    }
  }

  /** add fibre i to the current path */
  private fibre(i: number, rot: number, p: number, Ri: number, ext: number, tw: number, wt: number) {
    const ctx = this.ctx;
    const a = this.ang[i] + rot;
    const n = 0.5 + 0.5 * Math.sin(this.ang[i] * 3 + wt + this.wob[i] * 0.3);
    const r0 = p * this.inner[i];
    const r1 = p + (Ri - p) * this.len[i] * (1 + ext * (0.4 + 0.9 * n));
    const l = this.lean[i] + tw;
    const rm = (r0 + r1) * 0.5;
    const am = a + l * 0.7;
    const a1 = a + l;
    ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
    ctx.quadraticCurveTo(Math.cos(am) * rm, Math.sin(am) * rm, Math.cos(a1) * r1, Math.sin(a1) * r1);
  }
}

// ------------------------------------------------------------------------------------------
// Waveform: layered voice ribbons across the centre band

class WaveformLook extends Look {
  private static readonly NR = 8;
  private static readonly NP = 6;
  private static readonly STEP = 4;

  private xs = new Float32Array(0);
  private env = new Float32Array(0);
  private ys = new Float32Array(0);
  private A = 100;
  private span = 100;
  private x0 = 0;
  private gDeep: CanvasGradient | null = null;
  private gAcc: CanvasGradient | null = null;
  private gHot: CanvasGradient | null = null;

  // per ribbon (radians per px for frequencies, radians per second for speeds)
  private readonly fL1 = new Float32Array(WaveformLook.NR);
  private readonly fL2 = new Float32Array(WaveformLook.NR);
  private readonly fS1 = new Float32Array(WaveformLook.NR);
  private readonly fS2 = new Float32Array(WaveformLook.NR);
  private readonly fI = new Float32Array(WaveformLook.NR);
  private readonly cL = new Float32Array(WaveformLook.NR);
  private readonly cS = new Float32Array(WaveformLook.NR);
  private readonly spL = new Float32Array(WaveformLook.NR);
  private readonly spS = new Float32Array(WaveformLook.NR);
  private readonly phL = new Float32Array(WaveformLook.NR);
  private readonly phS = new Float32Array(WaveformLook.NR);
  private readonly phI = new Float32Array(WaveformLook.NR);
  private readonly ampL = new Float32Array(WaveformLook.NR);
  private readonly ampS = new Float32Array(WaveformLook.NR);
  private readonly lag = new Float32Array(WaveformLook.NR);
  private readonly lvl = new Float32Array(WaveformLook.NR);
  private readonly sign = new Float32Array(WaveformLook.NR);
  // packets
  private readonly pk = new Float32Array(WaveformLook.NP);
  private readonly pkV = new Float32Array(WaveformLook.NP);
  private readonly pkA = new Float32Array(WaveformLook.NP);
  private readonly rand = rng(0xa5e1);

  constructor(ctx: CanvasRenderingContext2D) {
    super(ctx);
    const r = rng(0x3e7);
    for (let i = 0; i < WaveformLook.NR; i++) {
      // cycles across the span: listening is tight, speaking is broad
      this.fL1[i] = 5 + i * 0.9 + r() * 1.5;
      this.fL2[i] = 11 + i * 1.7 + r() * 3;
      this.fS1[i] = 1.4 + i * 0.28 + r() * 0.4;
      this.fS2[i] = 3 + i * 0.5 + r() * 0.8;
      this.fI[i] = 1.2 + r() * 0.8;
      this.cL[i] = r() * TAU;
      this.cS[i] = r() * TAU;
      this.spL[i] = (2.6 + r() * 1.6) * (i % 2 ? -1 : 1);
      this.spS[i] = (0.9 + r() * 0.6) * (i % 3 ? 1 : -1);
      this.phL[i] = r() * TAU;
      this.phS[i] = r() * TAU;
      this.phI[i] = r() * TAU;
      this.ampL[i] = i === 0 ? 1 : 0.45 + 0.5 * r();
      this.ampS[i] = i === 0 ? 1 : 0.35 + 0.55 * (1 - i / WaveformLook.NR);
      this.lag[i] = 1 / (0.05 + i * 0.035);
      this.sign[i] = i % 2 ? -1 : 1;
    }
    // ribbon 1 mirrors the main line (same shape, opposite sign, a little behind it)
    this.fL1[1] = this.fL1[0]; this.fL2[1] = this.fL2[0]; this.fS1[1] = this.fS1[0]; this.fS2[1] = this.fS2[0];
    this.cL[1] = this.cL[0]; this.cS[1] = this.cS[0]; this.spL[1] = this.spL[0]; this.spS[1] = this.spS[0];
    this.phL[1] = this.phL[0]; this.phS[1] = this.phS[0]; this.ampL[1] = 0.75; this.ampS[1] = 0.7;
    for (let k = 0; k < WaveformLook.NP; k++) this.spawn(k, true);
  }

  private spawn(k: number, anywhere: boolean) {
    const dir = this.rand() < 0.7 ? 1 : -1;
    this.pkV[k] = dir * (0.1 + this.rand() * 0.16);
    this.pk[k] = anywhere ? this.rand() : dir > 0 ? -0.12 : 1.12;
    this.pkA[k] = 0.5 + this.rand() * 0.5;
  }

  protected layout() {
    const W = this.W;
    this.span = this.W >= 900 ? W * 0.92 : W;
    this.x0 = (W - this.span) / 2;
    this.A = Math.max(20, Math.min(this.H * 0.17, this.hw * 0.48, 165));
    const n = Math.ceil(this.span / WaveformLook.STEP) + 1;
    if (this.xs.length !== n) {
      this.xs = new Float32Array(n);
      this.env = new Float32Array(n);
      this.ys = new Float32Array(n);
    }
    // amplitude window: full in the centre column, nearly flat under the panels
    const sig = Math.min(0.62, (this.hw / (this.span / 2)) * 0.66);
    for (let j = 0; j < n; j++) {
      const x = this.x0 + (j / (n - 1)) * this.span;
      this.xs[j] = x;
      const u = (x - this.cx) / (this.span / 2);
      const g = Math.exp(-(u * u) / (2 * sig * sig));
      this.env[j] = g * (1 - u * u);
    }
  }

  protected colours() {
    const mk = (c: RGB) => {
      const g = this.ctx.createLinearGradient(this.x0, 0, this.x0 + this.span, 0);
      const e = this.hw / this.span;
      g.addColorStop(0, rgbaStr(c, 0));
      g.addColorStop(clamp01(0.5 - e * 1.5), rgbaStr(c, 0.12));
      g.addColorStop(clamp01(0.5 - e * 0.75), rgbaStr(c, 0.75));
      g.addColorStop(0.5, rgbaStr(c, 1));
      g.addColorStop(clamp01(0.5 + e * 0.75), rgbaStr(c, 0.75));
      g.addColorStop(clamp01(0.5 + e * 1.5), rgbaStr(c, 0.12));
      g.addColorStop(1, rgbaStr(c, 0));
      return g;
    };
    this.gDeep = mk(this.pal.d);
    this.gAcc = mk(this.pal.a);
    this.gHot = mk(this.pal.h);
  }

  protected render(f: VisualFrame, dt: number, t: number) {
    const { ctx, m, pal } = this;
    const w = m.w;
    const amt = m.amt;
    const gain = pal.gain;
    const A = this.A;
    const cy = this.cy;
    const NR = WaveformLook.NR;
    const n = this.xs.length;
    const spanInv = TAU / this.span;
    const lv = m.level;
    const shape = 0.45 + 0.55 * amt; // reduced motion: smaller swings

    for (let i = 0; i < NR; i++) {
      this.lvl[i] += (lv - this.lvl[i]) * ease(this.lag[i], dt);
      this.phL[i] += this.spL[i] * amt * dt;
      this.phS[i] += this.spS[i] * amt * dt;
      this.phI[i] += 0.35 * amt * dt * (i % 2 ? -1 : 1);
    }
    const thinkSpeed = (0.4 + 0.6 * amt) * w[THINK];
    for (let k = 0; k < WaveformLook.NP; k++) {
      this.pk[k] += this.pkV[k] * thinkSpeed * dt;
      if (this.pk[k] > 1.15 || this.pk[k] < -0.15) this.spawn(k, false);
    }

    // a wide soft light behind the band, the only glow besides the lines themselves
    if (this.glow) {
      const a = (0.06 + 0.12 * lv * m.pulse + 0.03 * w[THINK]) * gain;
      ctx.globalAlpha = clamp01(a);
      const gw = this.hw * 1.5;
      const gh = A * (0.7 + 0.5 * lv * amt);
      ctx.drawImage(this.glow, this.cx - gw, cy - gh, gw * 2, gh * 2);
    }

    // graticule: a faint centre axis and tick rows framing the band
    ctx.strokeStyle = this.gAcc ?? pal.accent;
    ctx.lineWidth = 1;
    ctx.globalAlpha = clamp01(0.2 * gain);
    ctx.beginPath();
    const tick = 24;
    const first = Math.ceil((this.x0 - this.cx) / tick) * tick + this.cx;
    let c = Math.round((first - this.cx) / tick);
    for (let x = first; x <= this.x0 + this.span; x += tick, c++) {
      const l = c % 5 === 0 ? 6 : 3;
      ctx.moveTo(x, cy - A * 1.08);
      ctx.lineTo(x, cy - A * 1.08 + l);
      ctx.moveTo(x, cy + A * 1.08);
      ctx.lineTo(x, cy + A * 1.08 - l);
    }
    ctx.stroke();
    ctx.globalAlpha = clamp01(0.12 * gain);
    ctx.beginPath();
    ctx.moveTo(this.x0, cy);
    ctx.lineTo(this.x0 + this.span, cy);
    ctx.stroke();

    // ribbons, back to front; ribbon 0 is the hot main line
    for (let i = NR - 1; i >= 0; i--) {
      const back = i / (NR - 1);
      const visI = i === 0 ? 1 : i < 3 ? 0.35 : 0;
      const visT = i === 0 ? 1 : i === 1 ? 0.3 : 0;
      const visS = i < 5 ? 1 - i * 0.12 : 0;
      const vis = w[IDLE] * visI + w[LISTEN] * (1 - back * 0.45) + w[THINK] * visT + w[SPEAK] * visS;
      if (vis < 0.01) continue;
      const li = this.lvl[i];
      const aI = A * 0.018 * (w[IDLE] + 0.4 * w[THINK]) * (0.65 + 0.35 * Math.sin(t * 0.45 + i)) * shape;
      const aL = A * w[LISTEN] * (0.03 + 0.5 * li * this.ampL[i]) * shape;
      const aS = A * w[SPEAK] * (0.04 + 1.15 * li * this.ampS[i]) * shape;
      const fI = this.fI[i] * spanInv;
      const fL1 = this.fL1[i] * spanInv;
      const fL2 = this.fL2[i] * spanInv;
      const fS1 = this.fS1[i] * spanInv;
      const fS2 = this.fS2[i] * spanInv;
      const phI = this.phI[i];
      const phL = this.phL[i] + this.cL[i];
      const phS = this.phS[i] + this.cS[i];
      const sgn = this.sign[i];
      const pk = i < 2 && w[THINK] > 0.01;
      const pkAmp = A * 0.16 * w[THINK] * (i === 0 ? 1 : -0.6);
      const ys = this.ys;
      for (let j = 0; j < n; j++) {
        const x = this.xs[j] - this.x0;
        let v = aI * Math.sin(x * fI + phI);
        if (aL > 0.01) v += aL * (Math.sin(x * fL1 + phL) + 0.35 * Math.sin(x * fL2 - phL * 1.7));
        if (aS > 0.01) v += aS * (0.8 * Math.sin(x * fS1 + phS) + 0.3 * Math.sin(x * fS2 + phS * 0.6));
        v *= sgn;
        if (pk) {
          const u = x / this.span;
          for (let k = 0; k < WaveformLook.NP; k++) {
            const d = (u - this.pk[k]) * 40;
            if (d > -3 && d < 3) v += pkAmp * this.pkA[k] * Math.exp(-d * d) * Math.sin(u * 260 - t * 9 * amt);
          }
        }
        ys[j] = cy + v * this.env[j];
      }
      ctx.beginPath();
      ctx.moveTo(this.xs[0], ys[0]);
      for (let j = 1; j < n; j++) ctx.lineTo(this.xs[j], ys[j]);
      if (i === 0) {
        const main = (0.75 + 0.25 * lv * m.pulse) * gain;
        ctx.strokeStyle = this.gAcc ?? pal.accent;
        ctx.lineWidth = 7;
        ctx.globalAlpha = clamp01(main * 0.07);
        ctx.stroke();
        ctx.lineWidth = 2.6;
        ctx.globalAlpha = clamp01(main * 0.2);
        ctx.stroke();
        ctx.strokeStyle = this.gHot ?? pal.hot;
        ctx.lineWidth = 1.25;
        ctx.globalAlpha = clamp01(main * 0.95 * vis);
        ctx.stroke();
      } else {
        ctx.strokeStyle = (i < 4 ? this.gAcc : this.gDeep) ?? pal.accent;
        ctx.lineWidth = i < 4 ? 1 : 0.9;
        ctx.globalAlpha = clamp01((i < 4 ? 0.66 - i * 0.08 : 1 - (i - 4) * 0.12) * vis * gain);
        ctx.stroke();
      }
    }

    // thinking: a small light rides each packet
    if (w[THINK] > 0.02) {
      for (let k = 0; k < WaveformLook.NP; k++) {
        const u = this.pk[k];
        if (u < 0 || u > 1) continue;
        const j = Math.min(n - 1, Math.max(0, Math.round(u * (n - 1))));
        const x = this.xs[j];
        this.sprite(this.glow, x, cy, 38, 0.8 * w[THINK] * this.pkA[k] * this.env[j] * gain);
      }
    }
  }
}

// ------------------------------------------------------------------------------------------
// Constellation: a linked point field around a loose rotating core

class ConstellationLook extends Look {
  private static readonly NS = 280;
  private static readonly NFIELD = 190;
  private static readonly NRIP = 6;
  private static readonly NWALK = 7;
  private static readonly EB = [0.05, 0.1, 0.17, 0.27, 0.42, 0.65];

  private readonly N = ConstellationLook.NS + ConstellationLook.NFIELD;
  // sphere points in unit 3D
  private readonly sx = new Float32Array(ConstellationLook.NS);
  private readonly sy = new Float32Array(ConstellationLook.NS);
  private readonly sz = new Float32Array(ConstellationLook.NS);
  // field anchors in css px, drift phases
  private readonly fx = new Float32Array(ConstellationLook.NFIELD);
  private readonly fy = new Float32Array(ConstellationLook.NFIELD);
  private readonly fu = new Float32Array(ConstellationLook.NFIELD);
  private readonly fv = new Float32Array(ConstellationLook.NFIELD);
  // per point
  private readonly px = new Float32Array(this.N);
  private readonly py = new Float32Array(this.N);
  private readonly pa = new Float32Array(this.N);
  private readonly pb = new Float32Array(this.N); // boost from ripples and signals
  private readonly base = new Float32Array(this.N);
  private readonly twF = new Float32Array(this.N);
  private readonly twP = new Float32Array(this.N);
  // edges
  private ea = new Uint16Array(0);
  private eb = new Uint16Array(0);
  private eBucket = new Uint8Array(0);
  private sphereEdges = 0;
  // adjacency (CSR) of the sphere graph, for signals
  private adjStart = new Uint16Array(0);
  private adj = new Uint16Array(0);
  // ripples
  private readonly rr = new Float32Array(ConstellationLook.NRIP);
  private readonly rs = new Float32Array(ConstellationLook.NRIP);
  private ripNext = 0;
  private ripCool = 0;
  private lvPrev = 0;
  // signals walking the graph
  private readonly wFrom = new Uint16Array(ConstellationLook.NWALK);
  private readonly wTo = new Uint16Array(ConstellationLook.NWALK);
  private readonly wT = new Float32Array(ConstellationLook.NWALK);
  private readonly wV = new Float32Array(ConstellationLook.NWALK);

  private Rs = 100;
  private rotY = 0;
  private pull = 0;
  private readonly rand = rng(0xc0de);

  constructor(ctx: CanvasRenderingContext2D) {
    super(ctx);
    const r = rng(0x51a7);
    const NS = ConstellationLook.NS;
    // 70% on a jittered shell (fibonacci sphere), 30% inside, denser toward the centre
    const shell = Math.round(NS * 0.7);
    for (let i = 0; i < NS; i++) {
      let x: number, y: number, z: number, rad: number;
      if (i < shell) {
        const k = (i + 0.5) / shell;
        const phi = Math.acos(1 - 2 * k);
        const th = Math.PI * (1 + Math.sqrt(5)) * i;
        x = Math.cos(th) * Math.sin(phi);
        y = Math.cos(phi);
        z = Math.sin(th) * Math.sin(phi);
        rad = 0.86 + r() * 0.16;
        x += gauss(r) * 0.04; y += gauss(r) * 0.04; z += gauss(r) * 0.04;
      } else {
        const th = r() * TAU;
        const ph = Math.acos(2 * r() - 1);
        x = Math.cos(th) * Math.sin(ph);
        y = Math.cos(ph);
        z = Math.sin(th) * Math.sin(ph);
        rad = 0.12 + 0.65 * Math.pow(r(), 0.8);
      }
      const l = Math.hypot(x, y, z) || 1;
      this.sx[i] = (x / l) * rad;
      this.sy[i] = (y / l) * rad;
      this.sz[i] = (z / l) * rad;
    }
    for (let i = 0; i < this.N; i++) {
      this.twF[i] = 0.25 + r() * 0.55;
      this.twP[i] = r() * TAU;
    }
    for (let i = 0; i < ConstellationLook.NFIELD; i++) {
      this.fu[i] = r() * TAU;
      this.fv[i] = 0.05 + r() * 0.08;
    }
    for (let k = 0; k < ConstellationLook.NWALK; k++) this.wT[k] = 2; // pick an edge on first use
  }

  protected layout() {
    const { W, H } = this;
    const NS = ConstellationLook.NS;
    const NF = ConstellationLook.NFIELD;
    this.Rs = Math.max(40, Math.min(this.hw * 0.72, H * 0.27));
    const r = rng(0xf1e1d);
    // field points: denser toward the centre, kept off the sphere and inside the stage
    const maxR = Math.hypot(W, H) * 0.55;
    for (let i = 0; i < NF; i++) {
      let x = 0;
      let y = 0;
      for (let tries = 0; tries < 30; tries++) {
        const a = r() * TAU;
        const d = this.Rs * 1.2 + Math.pow(r(), 1.5) * maxR;
        x = this.cx + Math.cos(a) * d * (W >= H ? 1.25 : 0.8);
        y = this.cy + Math.sin(a) * d * (W >= H ? 0.75 : 1.1);
        if (x > 8 && x < W - 8 && y > 8 && y < H - 8) break;
      }
      this.fx[i] = Math.min(W - 8, Math.max(8, x));
      this.fy[i] = Math.min(H - 8, Math.max(8, y));
    }
    // neighbour lists, computed once per resize
    const ea: number[] = [];
    const eb: number[] = [];
    const seen = new Set<number>();
    const add = (a: number, b: number) => {
      const key = a < b ? a * 4096 + b : b * 4096 + a;
      if (seen.has(key)) return;
      seen.add(key);
      ea.push(a);
      eb.push(b);
    };
    const near = (count: number, idx: number, dist: (j: number) => number, k: number, maxD: number) => {
      const best: number[] = [];
      const bestD: number[] = [];
      for (let j = 0; j < count; j++) {
        if (j === idx) continue;
        const d = dist(j);
        if (d > maxD) continue;
        let p = best.length;
        while (p > 0 && bestD[p - 1] > d) p--;
        if (p < k) {
          best.splice(p, 0, j);
          bestD.splice(p, 0, d);
          if (best.length > k) { best.pop(); bestD.pop(); }
        }
      }
      return best;
    };
    for (let i = 0; i < NS; i++) {
      const x = this.sx[i], y = this.sy[i], z = this.sz[i];
      for (const j of near(NS, i, (j) => (this.sx[j] - x) ** 2 + (this.sy[j] - y) ** 2 + (this.sz[j] - z) ** 2, 3, 0.085)) add(i, j);
    }
    this.sphereEdges = ea.length;
    const linkD = Math.max(50, Math.min(W, H) * 0.12) ** 2;
    for (let i = 0; i < NF; i++) {
      const x = this.fx[i], y = this.fy[i];
      for (const j of near(NF, i, (j) => (this.fx[j] - x) ** 2 + (this.fy[j] - y) ** 2, 2, linkD)) add(NS + i, NS + j);
    }
    this.ea = Uint16Array.from(ea);
    this.eb = Uint16Array.from(eb);
    this.eBucket = new Uint8Array(ea.length);
    // CSR adjacency of the sphere graph
    const deg = new Uint16Array(NS + 1);
    for (let e = 0; e < this.sphereEdges; e++) { deg[ea[e]]++; deg[eb[e]]++; }
    this.adjStart = new Uint16Array(NS + 1);
    for (let i = 0; i < NS; i++) this.adjStart[i + 1] = this.adjStart[i] + deg[i];
    this.adj = new Uint16Array(this.adjStart[NS]);
    const fill = new Uint16Array(NS);
    for (let e = 0; e < this.sphereEdges; e++) {
      const a = ea[e], b = eb[e];
      this.adj[this.adjStart[a] + fill[a]++] = b;
      this.adj[this.adjStart[b] + fill[b]++] = a;
    }
    // base brightness: the core is brighter than the field, which fades under the panels
    for (let i = 0; i < NS; i++) this.base[i] = 1;
    for (let i = 0; i < NF; i++) {
      const d = Math.hypot((this.fx[i] - this.cx) / Math.max(this.hw, 1), (this.fy[i] - this.cy) / (H * 0.5));
      this.base[NS + i] = (0.5 + 0.4 * Math.exp(-d * d * 0.8)) * this.side(this.fx[i], 0.3);
    }
  }

  private nextEdge(k: number) {
    const NS = ConstellationLook.NS;
    const from = this.wT[k] > 1.5 ? Math.floor(this.rand() * NS) : this.wTo[k];
    const prev = this.wT[k] > 1.5 ? -1 : this.wFrom[k];
    const s = this.adjStart[from];
    const e = this.adjStart[from + 1];
    if (e <= s) {
      this.wT[k] = 2;
      return;
    }
    const deg = e - s;
    let pick = Math.floor(this.rand() * deg);
    if (this.adj[s + pick] === prev && deg > 1) pick = (pick + 1) % deg;
    const to = this.adj[s + pick];
    this.wFrom[k] = from;
    this.wTo[k] = to;
    this.wT[k] = 0;
    this.wV[k] = 1.6 + this.rand() * 1.6;
  }

  protected render(f: VisualFrame, dt: number, t: number) {
    const { ctx, m, pal } = this;
    const w = m.w;
    const amt = m.amt;
    const gain = pal.gain;
    const lv = m.level;
    const lvS = lv * w[SPEAK];
    const NS = ConstellationLook.NS;
    const NF = ConstellationLook.NFIELD;
    const Rs = this.Rs;
    const cx = this.cx;
    const cy = this.cy;

    this.rotY += (w[IDLE] * 0.035 + w[LISTEN] * 0.05 + w[THINK] * 0.14 + w[SPEAK] * 0.07) * amt * dt;
    this.pull += (w[LISTEN] * (0.05 + 0.1 * lv) * amt - this.pull) * ease(8, dt);
    const scale = Rs * (1 - this.pull) * (1 + 0.04 * lvS * amt);
    const cr = Math.cos(this.rotY);
    const sr = Math.sin(this.rotY);
    const tilt = 0.38;
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);
    const fov = 3.2;
    const twAmt = 0.3 * m.pulse * (w[IDLE] + 0.5 * (1 - w[IDLE]));

    // project the core
    for (let i = 0; i < NS; i++) {
      const x = this.sx[i] * cr + this.sz[i] * sr;
      const z0 = -this.sx[i] * sr + this.sz[i] * cr;
      const y = this.sy[i] * ct - z0 * st;
      const z = this.sy[i] * st + z0 * ct;
      const p = fov / (fov + z);
      this.px[i] = cx + x * scale * p;
      this.py[i] = cy + y * scale * p;
      const depth = clamp01(0.5 - z * 0.5); // 1 = front
      this.pa[i] = (0.25 + 0.75 * depth) * this.base[i];
    }
    // field points drift slowly around their anchors and lean in while listening
    const fieldPull = this.pull * 0.9;
    for (let i = 0; i < NF; i++) {
      const ph = this.fu[i] + t * this.fv[i] * amt;
      const ax = this.fx[i] + Math.cos(ph) * 5 * amt;
      const ay = this.fy[i] + Math.sin(ph * 1.3) * 4 * amt;
      this.px[NS + i] = ax + (cx - ax) * fieldPull;
      this.py[NS + i] = ay + (cy - ay) * fieldPull;
      this.pa[NS + i] = this.base[NS + i];
    }
    // slow twinkle, never a flicker (periods of 8-25 s)
    for (let i = 0; i < this.N; i++) {
      this.pa[i] *= 1 - twAmt * (0.5 + 0.5 * Math.sin(t * this.twF[i] + this.twP[i]));
      this.pb[i] = 0;
    }

    // speaking: ripples of light travel outward through the links
    const maxRip = Math.hypot(this.W, this.H) * 0.55;
    this.ripCool -= dt;
    const rise = lvS - this.lvPrev;
    this.lvPrev += (lvS - this.lvPrev) * ease(6, dt);
    if (w[SPEAK] > 0.3 && this.ripCool <= 0 && lvS > 0.12 && (rise > 0.06 || this.ripCool < -0.7)) {
      const k = this.ripNext;
      this.ripNext = (k + 1) % ConstellationLook.NRIP;
      this.rr[k] = Rs * 0.15;
      this.rs[k] = (0.35 + 0.65 * lvS) * (0.35 + 0.65 * m.pulse);
      this.ripCool = 0.32;
    }
    const ripV = maxRip / 2.4 * (0.5 + 0.5 * amt);
    const ripW = Rs * (0.22 + 0.2 * (1 - m.pulse));
    let ripples = 0;
    for (let k = 0; k < ConstellationLook.NRIP; k++) {
      if (this.rs[k] <= 0.01) { this.rs[k] = 0; continue; }
      this.rr[k] += ripV * dt;
      this.rs[k] *= Math.exp(-dt * 0.9);
      if (this.rr[k] > maxRip) this.rs[k] = 0;
      else ripples++;
    }
    if (ripples > 0) {
      for (let i = 0; i < this.N; i++) {
        const d = Math.hypot(this.px[i] - cx, this.py[i] - cy);
        let b = 0;
        for (let k = 0; k < ConstellationLook.NRIP; k++) {
          if (this.rs[k] === 0) continue;
          const q = (d - this.rr[k]) / ripW;
          if (q > -3 && q < 3) b += this.rs[k] * Math.exp(-q * q);
        }
        this.pb[i] = b;
      }
    }

    // thinking: signals run along random paths through the core
    const walkOn = w[THINK] > 0.02;
    if (walkOn) {
      for (let k = 0; k < ConstellationLook.NWALK; k++) {
        if (this.wT[k] >= 1) this.nextEdge(k);
        if (this.wT[k] > 1.5) continue;
        this.wT[k] += this.wV[k] * (0.4 + 0.6 * amt) * dt;
        this.pb[this.wFrom[k]] += 0.6 * w[THINK] * (1 - this.wT[k]);
        if (this.wT[k] < 1) this.pb[this.wTo[k]] += 0.6 * w[THINK] * this.wT[k];
      }
    }

    // core light
    const coreA = (0.07 + 0.08 * lvS * m.pulse + 0.03 * w[THINK] + 0.03 * w[LISTEN]) * gain;
    this.sprite(this.glow, cx, cy, scale * 1.7, coreA);

    // links, bucketed by brightness: one stroke per bucket
    const E = this.ea.length;
    const EB = ConstellationLook.EB;
    const nb = EB.length;
    const linkGain = (0.55 + 0.15 * w[LISTEN] + 0.1 * w[THINK]) * gain;
    for (let e = 0; e < E; e++) {
      const a = this.ea[e];
      const b = this.eb[e];
      const v = Math.min(this.pa[a], this.pa[b]) * 0.3 * linkGain + (this.pb[a] + this.pb[b]) * 0.3;
      let k = 0;
      while (k < nb - 1 && v > (EB[k] + EB[k + 1]) * 0.5) k++;
      this.eBucket[e] = v < EB[0] * 0.5 ? 255 : k;
    }
    ctx.lineWidth = 0.8;
    for (let k = 0; k < nb; k++) {
      ctx.strokeStyle = k >= nb - 2 ? pal.hot : pal.accent;
      ctx.globalAlpha = clamp01(EB[k]);
      ctx.beginPath();
      let any = false;
      for (let e = 0; e < E; e++) {
        if (this.eBucket[e] !== k) continue;
        const a = this.ea[e];
        const b = this.eb[e];
        ctx.moveTo(this.px[a], this.py[a]);
        ctx.lineTo(this.px[b], this.py[b]);
        any = true;
      }
      if (any) ctx.stroke();
    }

    // signal heads
    if (walkOn) {
      ctx.strokeStyle = pal.hot;
      ctx.lineWidth = 1.2;
      ctx.globalAlpha = clamp01(0.8 * w[THINK] * gain);
      ctx.beginPath();
      for (let k = 0; k < ConstellationLook.NWALK; k++) {
        const u = this.wT[k];
        if (u > 1) continue;
        const a = this.wFrom[k];
        const b = this.wTo[k];
        const u0 = Math.max(0, u - 0.45);
        ctx.moveTo(this.px[a] + (this.px[b] - this.px[a]) * u0, this.py[a] + (this.py[b] - this.py[a]) * u0);
        ctx.lineTo(this.px[a] + (this.px[b] - this.px[a]) * u, this.py[a] + (this.py[b] - this.py[a]) * u);
      }
      ctx.stroke();
      for (let k = 0; k < ConstellationLook.NWALK; k++) {
        const u = this.wT[k];
        if (u > 1) continue;
        const a = this.wFrom[k];
        const b = this.wTo[k];
        this.sprite(this.glow, this.px[a] + (this.px[b] - this.px[a]) * u, this.py[a] + (this.py[b] - this.py[a]) * u, 22, 0.8 * w[THINK] * gain);
      }
    }

    // points
    ctx.fillStyle = pal.accent;
    for (let i = 0; i < this.N; i++) {
      const v = clamp01((this.pa[i] * 0.95 + this.pb[i] * 0.8) * gain);
      if (v < 0.02) continue;
      const s = i < NS ? 1.2 + this.pa[i] * 1.4 : 1.4;
      ctx.globalAlpha = v;
      ctx.fillRect(this.px[i] - s / 2, this.py[i] - s / 2, s, s);
    }
    // the brightest points get a hot centre
    ctx.fillStyle = pal.hot;
    for (let i = 0; i < this.N; i++) {
      const v = this.pa[i] * 0.6 + this.pb[i];
      if (v < 0.55) continue;
      ctx.globalAlpha = clamp01((v - 0.5) * 1.5 * gain);
      ctx.fillRect(this.px[i] - 0.9, this.py[i] - 0.9, 1.8, 1.8);
    }
  }
}

// ------------------------------------------------------------------------------------------
// Halo: a thin ring that bends into a circular waveform, with particles orbiting it

class HaloLook extends Look {
  private static readonly M = 256;
  private static readonly P = 1200;
  private static readonly NH = 4;
  // listening: tight harmonics; speaking: broad swells
  private static readonly HL = [12, 17, 26, 37];
  private static readonly HS = [4, 6, 9, 14];

  private readonly ct = new Float32Array(HaloLook.M);
  private readonly st = new Float32Array(HaloLook.M);
  private readonly bend = new Float32Array(HaloLook.M + 1);
  private readonly gapM = new Float32Array(HaloLook.M + 1);
  private readonly hL = new Float32Array(HaloLook.NH);
  private readonly hS = new Float32Array(HaloLook.NH);
  private readonly hLv = new Float32Array(HaloLook.NH);
  private readonly hAmp = new Float32Array(HaloLook.NH);
  private readonly hLag = new Float32Array(HaloLook.NH);

  private readonly th = new Float32Array(HaloLook.P);
  private readonly om = new Float32Array(HaloLook.P);
  private readonly off = new Float32Array(HaloLook.P);
  private readonly sz = new Float32Array(HaloLook.P);
  private readonly al = new Float32Array(HaloLook.P);

  private R = 100;
  private gap = 0;
  private gapW = 0;
  private orbit = 0;
  private breath = 0;

  constructor(ctx: CanvasRenderingContext2D) {
    super(ctx);
    const M = HaloLook.M;
    for (let i = 0; i < M; i++) {
      const a = (i / M) * TAU;
      this.ct[i] = Math.cos(a);
      this.st[i] = Math.sin(a);
    }
    const r = rng(0x4a10);
    for (let k = 0; k < HaloLook.NH; k++) {
      this.hL[k] = r() * TAU;
      this.hS[k] = r() * TAU;
      this.hAmp[k] = 1 / (1 + k * 0.45);
      this.hLag[k] = 1 / (0.05 + k * 0.05);
    }
    for (let i = 0; i < HaloLook.P; i++) {
      this.th[i] = r() * TAU;
      this.om[i] = 0.6 + r() * 0.8;
      const wide = r() < 0.12;
      this.off[i] = gauss(r) * (wide ? 0.12 : 0.035);
      this.sz[i] = r() < 0.2 ? 2 : 1.3;
      this.al[i] = (0.35 + 0.65 * r()) * (wide ? 0.5 : 1);
    }
  }

  protected layout() {
    this.R = Math.max(40, Math.min(Math.min(this.W, this.H) * 0.3, this.hw * 0.82));
  }

  protected render(f: VisualFrame, dt: number, t: number) {
    const { ctx, m, pal } = this;
    const w = m.w;
    const amt = m.amt;
    const gain = pal.gain;
    const lv = m.level;
    const R = this.R;
    const cx = this.cx;
    const cy = this.cy;
    const M = HaloLook.M;
    const NH = HaloLook.NH;
    const shape = 0.45 + 0.55 * amt;

    // the waveform: a few harmonics, each with its own lag so the ring never moves as one
    for (let k = 0; k < NH; k++) {
      this.hLv[k] += (lv - this.hLv[k]) * ease(this.hLag[k], dt);
      this.hL[k] += (1.6 + k * 0.7) * (k % 2 ? -1 : 1) * amt * dt;
      this.hS[k] += (0.55 + k * 0.25) * (k % 2 ? 1 : -1) * amt * dt;
    }
    this.breath += 0.4 * amt * dt;
    const aL = R * 0.05 * w[LISTEN] * shape;
    const aS = R * 0.11 * w[SPEAK] * shape;
    const aI = R * 0.006 * (w[IDLE] + w[THINK]) * shape;
    const HL = HaloLook.HL;
    const HS = HaloLook.HS;

    // thinking: a gap opens and rotates; the ring and particles part around it
    this.gap += (0.25 + 1.1 * w[THINK]) * amt * dt;
    this.gapW += (w[THINK] * 0.6 - this.gapW) * ease(6, dt);
    const gw = this.gapW;
    for (let i = 0; i < M; i++) {
      const a = (i / M) * TAU;
      let b = aI * Math.sin(a * 3 + this.breath);
      const sweep = 0.65 + 0.35 * Math.sin(a + t * 0.3 * amt);
      for (let k = 0; k < NH; k++) {
        const lk = this.hLv[k] * this.hAmp[k];
        if (aL > 0.01) b += aL * (0.06 + lk) * Math.sin(a * HL[k] + this.hL[k]);
        if (aS > 0.01) b += aS * (0.04 + lk) * sweep * Math.sin(a * HS[k] + this.hS[k]);
      }
      this.bend[i] = b;
      const d = Math.abs(wrapPi(a - this.gap));
      this.gapM[i] = gw > 0.005 ? smoothstep(gw * 0.7, gw, d) : 1;
    }
    this.bend[M] = this.bend[0];
    this.gapM[M] = this.gapM[0];

    // soft light around the ring; the centre stays dark
    const amb = (0.2 + 0.12 * lv * m.pulse * (w[SPEAK] + 0.5 * w[LISTEN])) * gain;
    this.sprite(this.ring, cx, cy, (R / RING_PEAK) * 2, amb);

    // the ring: three strokes of one path (wide and faint, medium, thin and hot)
    const ringA = (0.8 + 0.2 * lv * m.pulse) * gain;
    this.ringPath(1, 0);
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 12;
    ctx.globalAlpha = clamp01(ringA * 0.035);
    ctx.stroke();
    ctx.lineWidth = 3.2;
    ctx.globalAlpha = clamp01(ringA * 0.13);
    ctx.stroke();
    ctx.strokeStyle = pal.hot;
    ctx.lineWidth = 1.2;
    ctx.globalAlpha = clamp01(ringA * 0.85);
    ctx.stroke();
    // a second, mirrored strand: one line when quiet, a ribbon when the voice bends it
    this.ringPath(-0.55, R * 0.012);
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 0.8;
    ctx.globalAlpha = clamp01(0.32 * gain);
    ctx.stroke();

    // gap edges: two short radial marks
    if (gw > 0.02) {
      ctx.strokeStyle = pal.hot;
      ctx.lineWidth = 1;
      ctx.globalAlpha = clamp01(0.7 * w[THINK] * gain);
      ctx.beginPath();
      for (let s = -1; s <= 1; s += 2) {
        const a = this.gap + s * gw * 0.85;
        const c = Math.cos(a);
        const sn = Math.sin(a);
        ctx.moveTo(cx + c * (R - 9), cy + sn * (R - 9));
        ctx.lineTo(cx + c * (R + 9), cy + sn * (R + 9));
      }
      ctx.stroke();
    }

    // particles
    this.orbit = (w[IDLE] * 0.05 + w[LISTEN] * 0.08 + w[THINK] * 0.42 + w[SPEAK] * 0.1) * amt;
    const spread = 1 + 0.7 * lv * w[SPEAK] * amt - 0.25 * lv * w[LISTEN] * amt;
    ctx.fillStyle = pal.accent;
    const P = HaloLook.P;
    const pGain = (0.9 + 0.3 * lv * m.pulse) * gain;
    for (let i = 0; i < P; i++) {
      let a = this.th[i] + this.orbit * this.om[i] * dt;
      if (a > TAU) a -= TAU;
      this.th[i] = a;
      const u = (a / TAU) * M;
      const j = u | 0;
      const fr = u - j;
      const jj = j >= M ? M - 1 : j;
      const b = this.bend[jj] + (this.bend[jj + 1] - this.bend[jj]) * fr;
      const g = this.gapM[jj];
      if (g < 0.02) continue;
      const off = this.off[i];
      const r = R + b * (1 - Math.min(1, Math.abs(off) * 6) * 0.5) + off * R * spread;
      const near = 1 - Math.min(1, Math.abs(off) * 7);
      const v = this.al[i] * (0.35 + 0.65 * near) * g * pGain;
      if (v < 0.02) continue;
      ctx.globalAlpha = clamp01(v);
      const s = this.sz[i];
      const c = Math.cos(a);
      const sn = Math.sin(a);
      ctx.fillRect(cx + c * r - s / 2, cy + sn * r - s / 2, s, s);
    }

    // a tiny, quiet centre mark so the dark middle reads as deliberate
    ctx.strokeStyle = pal.deep;
    ctx.lineWidth = 1;
    ctx.globalAlpha = clamp01(0.55 * gain);
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(3, R * 0.035), 0, TAU);
    ctx.stroke();
  }

  /** the ring as one path, scaled bend `k` plus radial offset, broken at the thinking gap */
  private ringPath(k: number, dr: number) {
    const ctx = this.ctx;
    const M = HaloLook.M;
    const R = this.R + dr;
    const cx = this.cx;
    const cy = this.cy;
    ctx.beginPath();
    let pen = false;
    for (let i = 0; i <= M; i++) {
      const ii = i === M ? 0 : i;
      if (this.gapM[i] < 0.5) {
        pen = false;
        continue;
      }
      const r = R + this.bend[i] * k;
      const x = cx + this.ct[ii] * r;
      const y = cy + this.st[ii] * r;
      if (pen) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      pen = true;
    }
  }
}

export const LOOKS: VisualSpec[] = [
  {
    id: 'iris',
    label: 'Iris',
    hint: 'A single mechanical eye whose pupil widens while you talk and whose iris turns while Ultron thinks.',
    create: (ctx) => new IrisLook(ctx),
  },
  {
    id: 'waveform',
    label: 'Waveform',
    hint: 'Thin layered voice lines across the middle of the screen that follow your voice and Ultron’s.',
    create: (ctx) => new WaveformLook(ctx),
  },
  {
    id: 'constellation',
    label: 'Constellation',
    hint: 'A field of linked points around a slowly turning core, with light running through the links as Ultron speaks.',
    create: (ctx) => new ConstellationLook(ctx),
  },
  {
    id: 'halo',
    label: 'Halo',
    hint: 'A thin ring of orbiting particles that bends with the voice and opens a turning gap while Ultron thinks.',
    create: (ctx) => new HaloLook(ctx),
  },
];
