/**
 * Cloud form: Ultron's hologram in Stark's lab (Avengers: Age of Ultron), as a full-stage look.
 *
 * Layers, back to front (all additive on a transparent canvas):
 * - a faint cavern of wireframe data cubes, pushed away from the mass so the mass is the hero;
 * - the mass: a wide, hollow, crumpled shell of translucent membranes. Sixteen sheets are low-poly
 *   patches on jittered spherical shells, folded with triangle-wave creases and torn ragged at the
 *   edges. Each facet is filled very faintly (brighter when seen edge-on, a fake fresnel), fold
 *   ridges and torn sheet edges are stroked hot, and a few thousand glinting specks plus etched
 *   streaks sit on the membranes like code scratched into glass;
 * - the core: a white-hot point low in the cavity with short jagged cracks radiating from it;
 * - the stream: a couple of thousand short streaks on two curved tails (one sweeping under the
 *   mass and trailing to the upper left, one shedding to the right) plus a tight halo, and
 *   fragments that break off the torn edges.
 *
 * Cause and effect: light waves start at the core and travel out across the cracks, creases and
 * specks (inward while listening). Listening pulls the stream inward and absorbs it; thinking
 * compresses the shell, races light along the folds, speeds and tightens the stream and fractures
 * sheets for a moment; speaking pulses the shell with the voice, flares the creases on syllables
 * and throws fragments off the edges.
 *
 * Conventions shared with looks.ts: colours only from frame.accent / deep / hot plus white;
 * phase weights through a two-stage exponential filter (~450 ms); voice envelope 60 ms attack,
 * 250 ms release; everything integrated with dt; reduced motion moves about a third as much and
 * never flashes; nothing allocated per frame (typed arrays, alpha-bucketed paths, pre-rendered
 * sprites, no shadowBlur); the mass sits in the centre column and everything under the side
 * panels, the header and the bottom controls is dimmed.
 */

import type { RGB, Visual, VisualFrame, VisualPhase, VisualSpec } from './types';

const TAU = Math.PI * 2;
const ease = (k: number, dt: number) => 1 - Math.exp(-k * dt);
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smoothstep = (e0: number, e1: number, x: number) => {
  const u = clamp01((x - e0) / (e1 - e0));
  return u * u * (3 - 2 * u);
};
const finite = (x: number, fallback: number) => (Number.isFinite(x) ? x : fallback);
/** triangle wave 0..1..0 with period 1: sharp ridges, the shape of a fold */
const tri = (x: number) => 2 * Math.abs(x - Math.floor(x + 0.5));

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
const gauss = (r: () => number) => (r() + r() + r() + r() - 2) * 1.7320508;

const PHASES: readonly VisualPhase[] = ['idle', 'listening', 'thinking', 'speaking'];
const IDLE = 0;
const LISTEN = 1;
const THINK = 2;
const SPEAK = 3;

/** eased phase weights, voice envelope and reduced-motion amount (same filter as looks.ts) */
class Motion {
  readonly w = new Float64Array(4);
  private readonly w1 = new Float64Array(4);
  level = 0;
  amt = 1;
  pulse = 1;
  private started = false;

  update(f: VisualFrame, dt: number) {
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
    /* no canvas available */
  }
  return null;
}

const rgbStr = (c: RGB) => `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])})`;
const rgbaStr = (c: RGB, a: number) =>
  `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${Math.round(a * 1000) / 1000})`;

const C_DEEP = 0;
const C_ACC = 1;
const C_HOT = 2;
const C_WHITE = 3;

class Palette {
  private readonly key = new Float64Array(10).fill(-1);
  a: RGB = [0, 0, 0];
  d: RGB = [0, 0, 0];
  h: RGB = [0, 0, 0];
  /** deep, accent, hot, white as css strings, indexed by colour bucket */
  readonly css: string[] = ['rgb(0,0,0)', 'rgb(0,0,0)', 'rgb(0,0,0)', 'rgb(255,255,255)'];
  bright = false;
  gain = 1;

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
    const fix = (c: RGB): RGB => [finite(c[0], 0), finite(c[1], 0), finite(c[2], 0)];
    this.a = fix(f.accent);
    this.d = fix(f.deep);
    this.h = fix(f.hot);
    this.css[C_DEEP] = rgbStr(this.d);
    this.css[C_ACC] = rgbStr(this.a);
    this.css[C_HOT] = rgbStr(this.h);
    this.bright = tone === 1;
    this.gain = this.bright ? 1.35 : 1;
    return true;
  }
}

/** soft round glow: hot centre, accent body, deep fringe */
function glowSprite(p: Palette, size = 128): Sprite | null {
  const c = makeCanvas(size);
  const g = c?.getContext('2d') as CanvasRenderingContext2D | null | undefined;
  if (!c || !g) return null;
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, rgbaStr(p.h, 0.9));
  grad.addColorStop(0.12, rgbaStr(p.a, 0.5));
  grad.addColorStop(0.35, rgbaStr(p.a, 0.16));
  grad.addColorStop(0.65, rgbaStr(p.d, 0.05));
  grad.addColorStop(1, rgbaStr(p.d, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

/** a small glint with a white centre */
function sparkSprite(p: Palette, size = 64): Sprite | null {
  const c = makeCanvas(size);
  const g = c?.getContext('2d') as CanvasRenderingContext2D | null | undefined;
  if (!c || !g) return null;
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, 'rgba(255,255,255,0.95)');
  grad.addColorStop(0.08, rgbaStr(p.h, 0.8));
  grad.addColorStop(0.25, rgbaStr(p.a, 0.3));
  grad.addColorStop(0.55, rgbaStr(p.d, 0.07));
  grad.addColorStop(1, rgbaStr(p.d, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

/** the core: a white-hot centre that falls off through hot and accent into deep */
function coreSprite(p: Palette, size = 256): Sprite | null {
  const c = makeCanvas(size);
  const g = c?.getContext('2d') as CanvasRenderingContext2D | null | undefined;
  if (!c || !g) return null;
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.035, 'rgba(255,255,255,0.95)');
  grad.addColorStop(0.09, rgbaStr(p.h, 0.7));
  grad.addColorStop(0.2, rgbaStr(p.a, 0.28));
  grad.addColorStop(0.45, rgbaStr(p.d, 0.08));
  grad.addColorStop(1, rgbaStr(p.d, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

/**
 * a tile of etched glass: fine specks, short scratches along one grain and a few broken
 * scanlines, in hot and white on transparent black; filled over each membrane with 'lighter'
 */
function etchSprite(p: Palette, tint: RGB, tintA: number, size = 256): Sprite | null {
  const c = makeCanvas(size);
  const g = c?.getContext('2d') as CanvasRenderingContext2D | null | undefined;
  if (!c || !g) return null;
  const r = rng(0xe7c4);
  g.fillStyle = rgbaStr(tint, tintA);
  g.fillRect(0, 0, size, size);
  // broken scanlines along the grain
  g.strokeStyle = rgbaStr(p.a, 0.35);
  g.lineWidth = 0.6;
  g.beginPath();
  for (let y = 2; y < size; y += 5 + Math.floor(r() * 4)) {
    let x = r() * 20;
    while (x < size) {
      const len = 6 + r() * 40;
      if (r() < 0.6) {
        g.moveTo(x, y + 0.5);
        g.lineTo(Math.min(size, x + len), y + 0.5);
      }
      x += len + 4 + r() * 30;
    }
  }
  g.stroke();
  // scratches: short, mostly along the grain, a few across it
  for (let k = 0; k < 220; k++) {
    const x = r() * size, y = r() * size;
    const a = (r() < 0.8 ? 0 : Math.PI / 2) + (r() - 0.5) * 0.5;
    const len = 2 + r() * r() * 22;
    g.strokeStyle = r() < 0.3 ? rgbaStr(p.h, 0.5 + 0.4 * r()) : rgbaStr(p.a, 0.4 + 0.4 * r());
    g.lineWidth = 0.5 + 0.5 * r();
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    g.stroke();
  }
  // specks: thousands of tiny points, a few white
  for (let k = 0; k < 2600; k++) {
    const x = Math.floor(r() * size), y = Math.floor(r() * size);
    const q = r();
    g.fillStyle = q < 0.12 ? 'rgba(255,255,255,0.95)' : q < 0.45 ? rgbaStr(p.h, 0.4 + 0.5 * r()) : rgbaStr(p.a, 0.3 + 0.4 * r());
    g.fillRect(x, y, 1, 1);
  }
  return c;
}

// ------------------------------------------------------------------------------------------

const NS = 14; // membranes
const G = 11; // grid vertices per side of a membrane patch
const MAXV = NS * G * G;
const MAXT = NS * (G - 1) * (G - 1) * 2;
const MAXE = MAXT * 2;
const MAXSPK = 520; // twinkling glints on the membranes (the fine texture is a pattern)
const NCR = 26; // cracks from the core
const CRK = 5; // points per crack
const MAXCP = NCR * CRK * 2;
const MAXF = 1500; // stream fragments
const NBU = 220; // fragments thrown off the edges
const NW = 12; // light waves
// mass shape on screen: wider than tall
const SX = 1.14;
const SY = 0.86;
const FOV = 3.2;
// alpha buckets
const EA = [0.06, 0.11, 0.19, 0.3, 0.46, 0.68, 0.92]; // creases and edges
const SA = [0.12, 0.24, 0.42, 0.7]; // specks
const PA = [0.1, 0.2, 0.36, 0.62]; // stream
const BC = [0.012, 0.025, 0.042, 0.065]; // cubes
const MAXC = 220;
const EW = [0.7, 0.7, 0.85, 1.1]; // edge width by colour
// shape morphing: target crumpled-ball shapes the mass re-forms between
const NK = 6;

/**
 * The target shapes, as low-frequency deformations of the shell (target 0 is the original):
 * anisotropic scale, a twist about the vertical axis, lobes (bulges, or dents when negative)
 * toward an axis, and a little smooth noise. Every target also slides each sheet over the
 * shell and lays down fresh creases, so moving between targets reads as re-crumpling.
 */
type ShapeField = {
  scale: [number, number, number];
  twist: number;
  lobes: [number, number, number, number, number][]; // axis x, y, z, amount, sharpness
  noise: number;
};
const FIELDS: ShapeField[] = [
  { scale: [1, 1, 1], twist: 0, lobes: [], noise: 0 },
  // wide and flat, like a cushion pressed from above
  { scale: [1.1, 0.86, 1.08], twist: 0.2, lobes: [[0, 1, 0, -0.12, 2]], noise: 0.05 },
  // tall and narrow, twisted
  { scale: [0.84, 1.24, 0.88], twist: 0.6, lobes: [[0, -1, 0, 0.12, 2]], noise: 0.05 },
  // lopsided: a heavy lobe low on one side
  { scale: [1, 0.95, 1], twist: 0, lobes: [[0.75, 0.35, 0.45, 0.34, 2], [-0.75, -0.3, -0.45, -0.14, 1]], noise: 0.06 },
  // a deep dent pushed into one side
  { scale: [1.08, 0.94, 1.04], twist: -0.35, lobes: [[-0.65, -0.4, -0.55, -0.4, 4], [0.5, 0.3, 0.6, 0.1, 2]], noise: 0.05 },
  // two lobes pulled apart and twisted, a peanut of foil
  { scale: [1.06, 0.88, 1], twist: 0.95, lobes: [[-0.6, -0.55, 0.55, 0.26, 3], [0.65, 0.45, -0.5, 0.22, 3]], noise: 0.04 },
];
// per phase: seconds between new shapes (min + random span) and seconds a blend takes
const HOLD0 = [8, 5, 2, 4];
const HOLD1 = [6, 3, 2, 3];
const BLEND0 = [4, 3, 1.1, 2];
const BLEND1 = [2, 1, 0.6, 1];

// ------------------------------------------------------------------------------------------

function bucket(levels: readonly number[], v: number) {
  let k = 0;
  while (k < levels.length - 1 && v > (levels[k] + levels[k + 1]) * 0.5) k++;
  return k;
}

class CloudLook implements Visual {
  private W = 1;
  private H = 1;
  private dpr = 1;
  private cx = 0.5;
  private cy = 0.4;
  private hw = 0.5;
  private R = 100;
  private readonly m = new Motion();
  private readonly pal = new Palette();
  private glow: Sprite | null = null;
  private spark: Sprite | null = null;
  private core: Sprite | null = null;
  private disposed = false;
  private sized = false;
  private projected = false;

  // membranes: vertices (rest direction, rest radius, crumple drift)
  private nv = 0;
  private readonly vdx = new Float32Array(MAXV);
  private readonly vdy = new Float32Array(MAXV);
  private readonly vdz = new Float32Array(MAXV);
  private readonly vrb = new Float32Array(MAXV);
  private readonly vda = new Float32Array(MAXV);
  private readonly vph = new Float32Array(MAXV);
  private readonly vsp = new Float32Array(MAXV);
  private readonly vUsed = new Uint8Array(MAXV);
  // shape morphing: where each vertex sits on its sheet, and each target shape
  private readonly vgu = new Float32Array(MAXV);
  private readonly vgv = new Float32Array(MAXV);
  private readonly vSh = new Uint8Array(MAXV);
  private readonly vjit = new Float32Array(MAXV); // jitter and ribbon curl, kept through morphs
  private readonly vn1 = new Float32Array(MAXV); // phases of the slow drift field
  private readonly vn2 = new Float32Array(MAXV);
  private readonly shC = new Float32Array(NS * 3);
  private readonly shT1 = new Float32Array(NS * 3);
  private readonly shT2 = new Float32Array(NS * 3);
  private readonly shSpan = new Float32Array(NS * 2);
  private readonly shRs = new Float32Array(NS);
  private readonly kPX = new Float32Array(NK * MAXV); // target positions before the creases
  private readonly kPY = new Float32Array(NK * MAXV);
  private readonly kPZ = new Float32Array(NK * MAXV);
  private readonly kFold = new Float32Array(NK * NS * 12); // [target][sheet][fold] angle, freq, amp, phase
  private readonly mW = new Float64Array(NK); // blend weights, critically damped springs
  private readonly mV = new Float64Array(NK);
  private readonly actK = new Uint8Array(NK);
  private readonly actW = new Float32Array(NK);
  private readonly fCos = new Float32Array(NS * 3); // blended creases this frame
  private readonly fSin = new Float32Array(NS * 3);
  private readonly fFq = new Float32Array(NS * 3);
  private readonly fAm = new Float32Array(NS * 3);
  private readonly fPh = new Float32Array(NS * 3);
  private goal = 0;
  private prevGoal = 0;
  private holdAcc = 0.4;
  private holdR = 0.5;
  private blendR = 0.5;
  private omBoost = 0;
  private morphCool = 0;
  private creep = 0;
  private drift = 0;
  // per frame
  private readonly X = new Float32Array(MAXV);
  private readonly Y = new Float32Array(MAXV);
  private readonly Z = new Float32Array(MAXV);
  private readonly px = new Float32Array(MAXV);
  private readonly py = new Float32Array(MAXV);
  private readonly vm = new Float32Array(MAXV); // panel mask x depth
  private readonly vb = new Float32Array(MAXV); // wave light
  // triangles
  private nt = 0;
  private readonly ta = new Uint16Array(MAXT);
  private readonly tb = new Uint16Array(MAXT);
  private readonly tc = new Uint16Array(MAXT);
  private readonly tS = new Uint8Array(MAXT);
  private readonly tsx = new Float32Array(MAXT); // shard direction
  private readonly tsy = new Float32Array(MAXT);
  private readonly tsz = new Float32Array(MAXT);
  private readonly tnx = new Float32Array(MAXT);
  private readonly tny = new Float32Array(MAXT);
  private readonly tnz = new Float32Array(MAXT);
  private readonly tF = new Float32Array(MAXT); // fresnel
  private readonly tox = new Float32Array(MAXT);
  private readonly toy = new Float32Array(MAXT);
  private readonly tKey = new Uint8Array(MAXT);
  // edges
  private ne = 0;
  private readonly ea = new Uint16Array(MAXE);
  private readonly eb = new Uint16Array(MAXE);
  private readonly e1 = new Int16Array(MAXE);
  private readonly e2 = new Int16Array(MAXE);
  private readonly eKey = new Uint8Array(MAXE);
  private readonly eV = new Float32Array(MAXE);
  private readonly bVert = new Uint16Array(MAXE); // vertices on torn edges
  private nbv = 0;
  // sheets
  private readonly sT0 = new Int32Array(NS);
  private readonly sT1 = new Int32Array(NS);
  private readonly frac = new Float32Array(NS);
  private readonly sAcc = new Float32Array(NS * 2);
  private readonly sCnt = new Int32Array(NS * 2);
  private readonly sAng = new Float32Array(NS);
  private texGain = 1;
  private patDeep: CanvasPattern | null = null;
  private patAcc: CanvasPattern | null = null;
  private readonly pm: DOMMatrix | null = typeof DOMMatrix !== 'undefined' ? new DOMMatrix() : null;
  private readonly fracT = new Float32Array(NS);
  private readonly fracEnd = new Float32Array(NS);
  // specks
  private nsp = 0;
  private readonly kT = new Uint16Array(MAXSPK);
  private readonly kB1 = new Float32Array(MAXSPK);
  private readonly kB2 = new Float32Array(MAXSPK);
  private readonly kBr = new Float32Array(MAXSPK);
  private readonly kTw = new Float32Array(MAXSPK);
  private readonly kPh = new Float32Array(MAXSPK);
  private readonly kKey = new Uint8Array(MAXSPK);
  private readonly kx = new Float32Array(MAXSPK);
  private readonly ky = new Float32Array(MAXSPK);

  // cracks (relative to the core, unit = R)
  private ncp = 0;
  private readonly cpx = new Float32Array(MAXCP);
  private readonly cpy = new Float32Array(MAXCP);
  private readonly cpz = new Float32Array(MAXCP);
  private readonly cpr = new Float32Array(MAXCP);
  private readonly cpd = new Uint8Array(MAXCP); // crack index (for its direction)
  private readonly cpPar = new Int16Array(MAXCP);
  private readonly cdx = new Float32Array(NCR * 2);
  private readonly cdy = new Float32Array(NCR * 2);
  private readonly cdz = new Float32Array(NCR * 2);
  private readonly cqx = new Float32Array(MAXCP);
  private readonly cqy = new Float32Array(MAXCP);
  private readonly cKey2 = new Uint8Array(MAXCP);

  // stream
  private nf = 0;
  private readonly fU = new Float32Array(MAXF);
  private readonly fCls = new Uint8Array(MAXF); // 0 upper-left tail, 1 right tail, 2 halo
  private readonly fLat = new Float32Array(MAXF);
  private readonly fR0 = new Float32Array(MAXF);
  private readonly fSpd = new Float32Array(MAXF);
  private readonly fLen = new Float32Array(MAXF);
  private readonly fBr = new Float32Array(MAXF);
  private readonly fCut = new Float32Array(MAXF);
  private readonly fA0 = new Float32Array(MAXF);
  private readonly fKey = new Uint8Array(MAXF);
  private readonly fx0 = new Float32Array(MAXF);
  private readonly fy0 = new Float32Array(MAXF);
  private readonly fx1 = new Float32Array(MAXF);
  private readonly fy1 = new Float32Array(MAXF);

  // bursts
  private readonly bx = new Float32Array(NBU);
  private readonly by = new Float32Array(NBU);
  private readonly bvx = new Float32Array(NBU);
  private readonly bvy = new Float32Array(NBU);
  private readonly bLife = new Float32Array(NBU);
  private readonly bAge = new Float32Array(NBU).fill(1e9);
  private readonly bIn = new Uint8Array(NBU);
  private bNext = 0;

  // waves
  private readonly wPos = new Float32Array(NW);
  private readonly wVel = new Float32Array(NW);
  private readonly wStr = new Float32Array(NW);
  private readonly wDx = new Float32Array(NW);
  private readonly wDy = new Float32Array(NW);
  private readonly wDz = new Float32Array(NW);
  private readonly wFoc = new Uint8Array(NW);
  private readonly wLive = new Uint8Array(NW);
  private wNext = 0;

  // glare
  private readonly order = new Uint16Array(Math.max(MAXE, MAXF, MAXSPK));
  private readonly bStart = new Int32Array(40);
  private readonly bCur = new Int32Array(40);
  private readonly glI = new Int32Array(16);
  private readonly glV = new Float32Array(16);
  private nGl = 0;

  // data cubes (x, y in px at depth 1 relative to the centre, z = depth)
  private nc = 0;
  private cell = 60;
  private cubeDim = 1;
  private readonly cX = new Float32Array(MAXC);
  private readonly cY = new Float32Array(MAXC);
  private readonly cZ = new Float32Array(MAXC);
  private readonly cS = new Float32Array(MAXC);
  private readonly cMv = new Float32Array(MAXC).fill(-1);
  private readonly cDx = new Float32Array(MAXC);
  private readonly cDy = new Float32Array(MAXC);
  private readonly cKey = new Uint8Array(MAXC);
  private static readonly ZMIN = 1.25;
  private static readonly ZMAX = 7.5;

  // clocks and state
  private clock = 0;
  private ph = 0;
  private crum = 0;
  private spin = 0.6;
  private flow = 0;
  private camX = 0;
  private camY = 0;
  private coreKick = 0;
  private flare = 0;
  private pump = 0;
  private lvPrev = 0;
  private peakCool = 0;
  private cubeAcc = 0;
  private shedAcc = 0;
  private absorbAcc = 0;
  private thinkAcc = 0;
  private nextIdleWave = 1.5;
  private nextFrac = 1;
  private readonly rand = rng(0xc10d5);

  constructor(private readonly ctx: CanvasRenderingContext2D) {
    this.buildMass();
    this.buildTargets();
    this.buildCracks();
  }

  // ---------------------------------------------------------------------------- generation

  /** the target shapes: each slides the sheets, lays fresh creases and bends the whole shell */
  private buildTargets() {
    const r = rng(0x3f0a7);
    const nv = this.nv;
    const { vgu, vgv, vSh, kPX, kPY, kPZ, kFold, shC, shT1, shT2, shSpan, shRs } = this;
    const c = new Float32Array(NS * 3);
    const sp = new Float32Array(NS * 2);
    const rs = new Float32Array(NS);
    let hb0 = 0, fb0 = 0, vb0 = 0;
    for (let k = 0; k < NK; k++) {
      const F = FIELDS[k];
      for (let s = 0; s < NS; s++) {
        if (k === 0) {
          c[s * 3] = shC[s * 3]; c[s * 3 + 1] = shC[s * 3 + 1]; c[s * 3 + 2] = shC[s * 3 + 2];
          sp[s * 2] = shSpan[s * 2]; sp[s * 2 + 1] = shSpan[s * 2 + 1];
          rs[s] = shRs[s];
          continue;
        }
        // slide the sheet across the shell, stretch it a little, move it in or out
        const su = gauss(r) * 0.12, sv = gauss(r) * 0.12;
        let x = shC[s * 3] + shT1[s * 3] * su + shT2[s * 3] * sv;
        let y = shC[s * 3 + 1] + shT1[s * 3 + 1] * su + shT2[s * 3 + 1] * sv;
        let z = shC[s * 3 + 2] + shT1[s * 3 + 2] * su + shT2[s * 3 + 2] * sv;
        const l = Math.hypot(x, y, z) || 1;
        c[s * 3] = x / l; c[s * 3 + 1] = y / l; c[s * 3 + 2] = z / l;
        sp[s * 2] = shSpan[s * 2] * (0.85 + 0.3 * r());
        sp[s * 2 + 1] = shSpan[s * 2 + 1] * (0.85 + 0.3 * r());
        rs[s] = shRs[s] * (0.92 + 0.16 * r());
        // fresh creases (same ranges as the original sheets)
        const o = (k * NS + s) * 12;
        kFold[o] = r() * Math.PI; kFold[o + 1] = 1.4 + 2.2 * r(); kFold[o + 2] = 0.05 + 0.05 * r(); kFold[o + 3] = r();
        kFold[o + 4] = r() * Math.PI; kFold[o + 5] = 1.8 + 2.4 * r(); kFold[o + 6] = 0.03 + 0.04 * r(); kFold[o + 7] = r();
        kFold[o + 8] = r() * Math.PI; kFold[o + 9] = 2.5 + 2.5 * r(); kFold[o + 10] = 0.02 + 0.03 * r(); kFold[o + 11] = r();
      }
      const n1x = gauss(r) * 1.6, n1y = gauss(r) * 1.6, n1z = gauss(r) * 1.6, n1p = r() * TAU;
      const n2x = gauss(r) * 2.2, n2y = gauss(r) * 2.2, n2z = gauss(r) * 2.2, n2p = r() * TAU;
      let hb = 0, fb = 0, vb = 0;
      const base = k * MAXV;
      for (let i = 0; i < nv; i++) {
        if (!this.vUsed[i]) continue;
        const s = vSh[i];
        const gu = vgu[i], gv = vgv[i];
        let x = c[s * 3] + shT1[s * 3] * gu * sp[s * 2] + shT2[s * 3] * gv * sp[s * 2 + 1];
        let y = c[s * 3 + 1] + shT1[s * 3 + 1] * gu * sp[s * 2] + shT2[s * 3 + 1] * gv * sp[s * 2 + 1];
        let z = c[s * 3 + 2] + shT1[s * 3 + 2] * gu * sp[s * 2] + shT2[s * 3 + 2] * gv * sp[s * 2 + 1];
        const l = Math.hypot(x, y, z) || 1;
        x /= l; y /= l; z /= l;
        let rad = rs[s];
        for (const [ax, ay, az, amt, pw] of F.lobes) {
          const al = Math.hypot(ax, ay, az) || 1;
          const d = (x * ax + y * ay + z * az) / al;
          if (d > 0) rad *= 1 + amt * Math.pow(d, pw);
        }
        rad *= 1 + F.noise * 0.5 * (Math.sin(x * n1x + y * n1y + z * n1z + n1p) + Math.sin(x * n2x + y * n2y + z * n2z + n2p));
        x *= rad * F.scale[0]; y *= rad * F.scale[1]; z *= rad * F.scale[2];
        if (F.twist !== 0) {
          const a = F.twist * y, ca = Math.cos(a), sa = Math.sin(a);
          const x1 = x * ca + z * sa;
          z = -x * sa + z * ca;
          x = x1;
        }
        kPX[base + i] = x; kPY[base + i] = y; kPZ[base + i] = z;
        hb = Math.max(hb, Math.hypot(x, z));
        vb = Math.max(vb, Math.abs(y));
        fb = Math.max(fb, Math.hypot(x, y, z));
      }
      if (k === 0) { hb0 = hb; fb0 = fb; vb0 = vb; }
      // size budget: every shape stays inside the original's footprint (a touch inside it at the
      // sides, so it clears the panels at any turn), a little taller at most
      const fit = Math.min(k === 0 ? 0.97 : (0.96 * hb0) / (hb || 1), (1.25 * fb0) / (fb || 1), (1.12 * vb0) / (vb || 1), 1);
      for (let i = 0; i < nv; i++) {
        kPX[base + i] *= fit; kPY[base + i] *= fit; kPZ[base + i] *= fit;
      }
    }
    // the slow drift field: two low-frequency waves over the shell
    for (let i = 0; i < nv; i++) {
      const x = this.vdx[i], y = this.vdy[i], z = this.vdz[i];
      this.vn1[i] = 1.7 * x + 1.1 * y - 1.3 * z;
      this.vn2[i] = -1.2 * x + 2.0 * y + 1.5 * z;
    }
    this.mW[0] = 1;
  }

  /** start re-forming toward another shape, never the one just left */
  private retarget() {
    const r = this.rand;
    let k = this.goal;
    for (let tries = 0; tries < 8 && (k === this.goal || k === this.prevGoal); tries++) k = Math.floor(r() * NK);
    if (k === this.goal) k = (this.goal + 1) % NK;
    this.prevGoal = this.goal;
    this.goal = k;
    this.holdAcc = 0;
    this.holdR = r();
    this.blendR = r();
  }

  /** advance the shape blend: pick new targets on the phase's pace, spring the weights to them */
  private morph(dt: number) {
    const w = this.m.w;
    const slow = 1 + 2 * (1 - this.m.pulse); // three times slower with reduced motion
    let hold = 0, blend = 0;
    for (let p = 0; p < 4; p++) {
      hold += w[p] * (HOLD0[p] + HOLD1[p] * this.holdR);
      blend += w[p] * (BLEND0[p] + BLEND1[p] * this.blendR);
    }
    this.holdAcc += dt / (Math.max(0.5, hold) * slow);
    if (this.holdAcc >= 1) this.retarget();
    // a critically damped spring per weight, solved exactly: frame-rate independent, eased in
    // and out, and a new target picks up from the current velocity instead of snapping
    this.omBoost *= Math.exp(-dt * 0.7);
    const om = Math.max(4.7 / (Math.max(0.3, blend) * slow), this.omBoost);
    const e = Math.exp(-om * dt);
    let n = 0;
    for (let k = 0; k < NK; k++) {
      const g = k === this.goal ? 1 : 0;
      const y = this.mW[k] - g;
      const tmp = (this.mV[k] + om * y) * dt;
      this.mW[k] = g + (y + tmp) * e;
      this.mV[k] = (this.mV[k] - om * tmp) * e;
      // settled: snap the last sliver so idle targets drop out of the vertex loop
      if (Math.abs(this.mW[k] - g) < 2e-4 && Math.abs(this.mV[k]) < 2e-3) {
        this.mW[k] = g;
        this.mV[k] = 0;
      }
      if (this.mW[k] !== 0) {
        this.actK[n] = k;
        this.actW[n] = this.mW[k];
        n++;
      }
    }
    // the creases of every sheet, blended between the targets and always creeping
    const amt = this.m.amt;
    this.creep += dt * (0.025 + 0.06 * w[THINK]) * amt;
    for (let s = 0; s < NS; s++) {
      for (let q = 0; q < 3; q++) {
        let a = 0, f = 0, am = 0, ph = 0;
        for (let j = 0; j < n; j++) {
          const o = (this.actK[j] * NS + s) * 12 + q * 4;
          const wk = this.actW[j];
          a += wk * this.kFold[o];
          f += wk * this.kFold[o + 1];
          am += wk * this.kFold[o + 2];
          ph += wk * this.kFold[o + 3];
        }
        const o = s * 3 + q;
        this.fCos[o] = Math.cos(a);
        this.fSin[o] = Math.sin(a);
        this.fFq[o] = f;
        this.fAm[o] = am;
        this.fPh[o] = ph + this.creep * (q === 1 ? -1 : 1) * (0.7 + 0.3 * q);
      }
    }
    return n;
  }

  // ---------------------------------------------------------------------------- shell

  /** the crumpled shell: folded, torn membrane patches on jittered spherical shells */
  private buildMass() {
    const r = rng(0x5ee75);
    let nv = 0;
    let nt = 0;
    let ne = 0;
    const lgu = new Float32Array(G * G);
    const lgv = new Float32Array(G * G);
    const base = new Int32Array(1);
    const edgeMap = new Map<number, number>();
    const addEdge = (a: number, b: number, t: number) => {
      const key = a < b ? a * 4096 + b : b * 4096 + a;
      const e = edgeMap.get(key);
      if (e === undefined) {
        if (ne >= MAXE) return;
        edgeMap.set(key, ne);
        this.ea[ne] = a;
        this.eb[ne] = b;
        this.e1[ne] = t;
        this.e2[ne] = -1;
        ne++;
      } else this.e2[e] = t;
    };
    const addTri = (s: number, a: number, b: number, c: number) => {
      this.ta[nt] = a; this.tb[nt] = b; this.tc[nt] = c;
      this.tS[nt] = s;
      r(); // keeps the seeded shape stable
      let sx = this.vdx[a] + this.vdx[b] + this.vdx[c] + gauss(r) * 0.5;
      let sy = this.vdy[a] + this.vdy[b] + this.vdy[c] + gauss(r) * 0.5;
      let sz = this.vdz[a] + this.vdz[b] + this.vdz[c] + gauss(r) * 0.5;
      const l = Math.hypot(sx, sy, sz) || 1;
      sx /= l; sy /= l; sz /= l;
      this.tsx[nt] = sx; this.tsy[nt] = sy; this.tsz[nt] = sz;
      this.vUsed[a] = this.vUsed[b] = this.vUsed[c] = 1;
      addEdge(a, b, nt);
      addEdge(b, c, nt);
      addEdge(c, a, nt);
      nt++;
    };
    for (let s = 0; s < NS; s++) {
      this.sT0[s] = nt;
      const inner = s % 4 === 3;
      // spread the patch centres over the sphere (fibonacci), then jitter
      const k = (s + 0.5) / NS;
      const phi = Math.acos(1 - 2 * k);
      const th = Math.PI * (1 + Math.sqrt(5)) * s + 0.7;
      let ccx = Math.cos(th) * Math.sin(phi) + gauss(r) * 0.15;
      let ccy = Math.cos(phi) + gauss(r) * 0.15;
      let ccz = Math.sin(th) * Math.sin(phi) + gauss(r) * 0.15;
      const cl = Math.hypot(ccx, ccy, ccz) || 1;
      ccx /= cl; ccy /= cl; ccz /= cl;
      // tangent basis, turned by a random angle
      let ux = ccy * 0 - ccz * 1, uy = ccz * 0 - ccx * 0, uz = ccx * 1 - ccy * 0; // c x (0,1,0)
      if (Math.hypot(ux, uy, uz) < 0.2) { ux = 0; uy = -ccz; uz = ccy; } // c x (1,0,0)
      const ul = Math.hypot(ux, uy, uz) || 1;
      ux /= ul; uy /= ul; uz /= ul;
      const vx = ccy * uz - ccz * uy, vy = ccz * ux - ccx * uz, vz = ccx * uy - ccy * ux;
      const rot = r() * TAU;
      this.sAng[s] = r() * TAU;
      const cr = Math.cos(rot), sr = Math.sin(rot);
      const t1x = ux * cr + vx * sr, t1y = uy * cr + vy * sr, t1z = uz * cr + vz * sr;
      const t2x = vx * cr - ux * sr, t2y = vy * cr - uy * sr, t2z = vz * cr - uz * sr;
      const rs = inner ? 0.5 + 0.18 * r() : 0.8 + 0.24 * r();
      const spanU = (0.85 + 0.5 * r()) * (inner ? 0.8 : 1);
      const spanV = (0.65 + 0.45 * r()) * (inner ? 0.8 : 1);
      // three folds per sheet: direction, frequency, amplitude, phase
      const fa = [r() * Math.PI, r() * Math.PI, r() * Math.PI];
      const ff = [1.4 + 2.2 * r(), 1.8 + 2.4 * r(), 2.5 + 2.5 * r()];
      const fm = [0.05 + 0.05 * r(), 0.03 + 0.04 * r(), 0.02 + 0.03 * r()];
      const fp = [r(), r(), r()];
      const curlP = r() * TAU;
      this.shC[s * 3] = ccx; this.shC[s * 3 + 1] = ccy; this.shC[s * 3 + 2] = ccz;
      this.shT1[s * 3] = t1x; this.shT1[s * 3 + 1] = t1y; this.shT1[s * 3 + 2] = t1z;
      this.shT2[s * 3] = t2x; this.shT2[s * 3 + 1] = t2y; this.shT2[s * 3 + 2] = t2z;
      this.shSpan[s * 2] = spanU; this.shSpan[s * 2 + 1] = spanV;
      this.shRs[s] = rs;
      for (let q = 0; q < 3; q++) {
        const o = (s * 3 + q) * 4; // target 0 keeps the original creases
        this.kFold[o] = fa[q]; this.kFold[o + 1] = ff[q]; this.kFold[o + 2] = fm[q]; this.kFold[o + 3] = fp[q];
      }
      base[0] = nv;
      for (let j = 0; j < G; j++) {
        for (let i = 0; i < G; i++) {
          const gu = -1 + (2 * i) / (G - 1) + (r() - 0.5) * 0.16;
          const gv = -1 + (2 * j) / (G - 1) + (r() - 0.5) * 0.16;
          const li = j * G + i;
          lgu[li] = gu;
          lgv[li] = gv;
          const edgeness = Math.min(1, Math.hypot(gu, gv) / 1.1);
          let off = gauss(r) * 0.012;
          // torn edges curl into ribbons
          off += 0.05 * edgeness * edgeness * edgeness * Math.sin(Math.atan2(gv, gu) * 3 + curlP);
          this.vjit[nv] = off;
          this.vgu[nv] = gu;
          this.vgv[nv] = gv;
          this.vSh[nv] = s;
          for (let q = 0; q < 3; q++) {
            off += fm[q] * (tri(ff[q] * (gu * Math.cos(fa[q]) + gv * Math.sin(fa[q])) + fp[q]) * 2 - 1);
          }
          let dx = ccx + (t1x * gu * spanU + t2x * gv * spanV);
          let dy = ccy + (t1y * gu * spanU + t2y * gv * spanV);
          let dz = ccz + (t1z * gu * spanU + t2z * gv * spanV);
          const dl = Math.hypot(dx, dy, dz) || 1;
          dx /= dl; dy /= dl; dz /= dl;
          this.vdx[nv] = dx; this.vdy[nv] = dy; this.vdz[nv] = dz;
          this.vrb[nv] = rs * (1 + off);
          this.vda[nv] = 0.012 + 0.025 * r() + 0.04 * edgeness * edgeness;
          this.vph[nv] = r() * TAU;
          this.vsp[nv] = 0.6 + 0.8 * r();
          nv++;
        }
      }
      // ragged outline: keep the triangles inside a wobbling, torn boundary
      const p1 = r() * TAU, p2 = r() * TAU;
      const keep = (cu: number, cv: number) => {
        const a = Math.atan2(cv, cu);
        const lim = 0.8 + 0.15 * Math.sin(3 * a + p1) + 0.1 * Math.sin(5 * a + p2) + (r() - 0.5) * 0.2;
        return Math.hypot(cu, cv) < lim && r() > 0.035;
      };
      const b0 = base[0];
      for (let j = 0; j < G - 1; j++) {
        for (let i = 0; i < G - 1; i++) {
          const v00 = j * G + i, v10 = v00 + 1, v01 = v00 + G, v11 = v01 + 1;
          // both triangles wound the same way in (u, v), so neighbouring normals agree
          if (r() < 0.5) {
            if (keep((lgu[v00] + lgu[v10] + lgu[v11]) / 3, (lgv[v00] + lgv[v10] + lgv[v11]) / 3)) addTri(s, b0 + v00, b0 + v10, b0 + v11);
            if (keep((lgu[v00] + lgu[v11] + lgu[v01]) / 3, (lgv[v00] + lgv[v11] + lgv[v01]) / 3)) addTri(s, b0 + v00, b0 + v11, b0 + v01);
          } else {
            if (keep((lgu[v00] + lgu[v10] + lgu[v01]) / 3, (lgv[v00] + lgv[v10] + lgv[v01]) / 3)) addTri(s, b0 + v00, b0 + v10, b0 + v01);
            if (keep((lgu[v10] + lgu[v11] + lgu[v01]) / 3, (lgv[v10] + lgv[v11] + lgv[v01]) / 3)) addTri(s, b0 + v10, b0 + v11, b0 + v01);
          }
        }
      }
      this.sT1[s] = nt;
    }
    this.nv = nv;
    this.nt = nt;
    this.ne = ne;
    // vertices on torn edges, for fragments that break off
    const seen = new Uint8Array(nv);
    let nb = 0;
    for (let e = 0; e < ne; e++) {
      if (this.e2[e] >= 0) continue;
      const a = this.ea[e];
      if (!seen[a]) { seen[a] = 1; this.bVert[nb++] = a; }
    }
    this.nbv = nb;
    // specks: random points on the facets, a few of them bright
    let nsp = 0;
    while (nsp < MAXSPK && nt > 0) {
      const t = Math.floor(r() * nt);
      let b1 = r(), b2 = r();
      if (b1 + b2 > 1) { b1 = 1 - b1; b2 = 1 - b2; }
      this.kT[nsp] = t;
      this.kB1[nsp] = b1;
      this.kB2[nsp] = b2;
      this.kBr[nsp] = 0.25 + 0.75 * r() * r();
      this.kTw[nsp] = 0.6 + 2.2 * r();
      this.kPh[nsp] = r() * TAU;
      nsp++;
    }
    this.nsp = nsp;
  }

  /** short jagged cracks from the core, some with a side branch */
  private buildCracks() {
    const r = rng(0xc4ac5);
    let n = 0;
    for (let c = 0; c < NCR && n < MAXCP - CRK * 2; c++) {
      let dx = gauss(r), dy = gauss(r) * 0.8, dz = gauss(r) * 0.7;
      const l = Math.hypot(dx, dy, dz) || 1;
      dx /= l; dy /= l; dz /= l;
      this.cdx[c] = dx; this.cdy[c] = dy; this.cdz[c] = dz;
      const len = 0.18 + 0.42 * Math.pow(r(), 1.3);
      let jx = 0, jy = 0, jz = 0;
      let prev = -1;
      let mid = -1;
      for (let k = 0; k < CRK; k++) {
        const s = 0.02 + (len * k) / (CRK - 1);
        if (k > 0) { jx += gauss(r) * 0.018; jy += gauss(r) * 0.018; jz += gauss(r) * 0.018; }
        this.cpx[n] = dx * s + jx; this.cpy[n] = dy * s + jy; this.cpz[n] = dz * s + jz;
        this.cpr[n] = s;
        this.cpd[n] = c;
        this.cpPar[n] = prev;
        if (k === 2) mid = n;
        prev = n++;
      }
      if (r() < 0.45 && mid >= 0) {
        // a side branch from the middle, turned away
        let bx = dx + gauss(r) * 0.7, by = dy + gauss(r) * 0.7, bz = dz + gauss(r) * 0.7;
        const bl = Math.hypot(bx, by, bz) || 1;
        bx /= bl; by /= bl; bz /= bl;
        let p = mid;
        for (let k = 1; k <= 2; k++) {
          const s = len * 0.18 * k;
          this.cpx[n] = this.cpx[mid] + bx * s + gauss(r) * 0.01;
          this.cpy[n] = this.cpy[mid] + by * s + gauss(r) * 0.01;
          this.cpz[n] = this.cpz[mid] + bz * s + gauss(r) * 0.01;
          this.cpr[n] = this.cpr[mid] + s;
          this.cpd[n] = c;
          this.cpPar[n] = p;
          p = n++;
        }
      }
    }
    this.ncp = n;
  }

  /** the stream: two tails and a halo, with density thinning along each tail */
  private buildStream() {
    const r = rng(0x57e4a);
    const cap = Math.round(MAXF * Math.max(0.42, Math.min(1, (this.W * this.H) / (1440 * 900))));
    this.nf = cap;
    for (let i = 0; i < cap; i++) {
      const q = r();
      const cls = q < 0.6 ? 0 : q < 0.78 ? 1 : 2;
      this.fCls[i] = cls;
      this.fU[i] = cls === 0 ? Math.pow(r(), 0.75) : r();
      this.fLat[i] = gauss(r);
      this.fR0[i] = cls === 2 ? 1.0 + 0.32 * r() : 0.95 + 0.25 * r();
      this.fSpd[i] = 0.6 + 0.8 * r();
      this.fLen[i] = r() < 0.15 ? 5 + 6 * r() : 1.2 + 3 * r();
      this.fBr[i] = 0.4 + 0.9 * r() * r();
      this.fCut[i] = 0.55 + 0.45 * Math.sqrt(r());
      this.fA0[i] = r() * TAU;
    }
  }

  /** the cavern: cubes on a grid at a few depths, in maze-like runs, denser toward the edges */
  private buildCubes() {
    const r = rng(0xb10c5);
    const { W, H } = this;
    const g = (this.cell = Math.max(30, Math.min(64, Math.min(W, H) * 0.075)));
    const levels = [1.45, 2.0, 2.7, 3.6, 4.8, 6.3];
    const cap = Math.round(MAXC * Math.max(0.45, Math.min(1, (W * H) / (1440 * 900))));
    this.cubeDim = W >= 900 ? 1 : 0.7;
    let nc = 0;
    const seen = new Set<number>();
    const halfW = W / 2 + g;
    const halfH = H / 2 + g;
    let guard = 0;
    while (nc < cap && guard++ < 6000) {
      const li = Math.floor(r() * levels.length);
      const z = levels[li];
      const sx = (r() * 2 - 1) * halfW;
      const sy = (r() * 2 - 1) * halfH;
      const ex = Math.abs(sx) / halfW;
      const ey = Math.abs(sy) / halfH;
      const edge = Math.max(smoothstep(0.2, 0.95, ex), smoothstep(0.55, 1, ey) * 0.8);
      if (r() > 0.22 + 0.78 * edge) continue;
      let ix = Math.round((sx * z) / g);
      let iy = Math.round((sy * z) / g);
      const horiz = r() < 0.55;
      const run = 2 + Math.floor(r() * 5);
      for (let k = 0; k < run && nc < cap; k++) {
        const key = (li * 4096 + (ix + 2048)) * 4096 + (iy + 2048);
        if (!seen.has(key)) {
          seen.add(key);
          this.cX[nc] = ix * g;
          this.cY[nc] = iy * g;
          this.cZ[nc] = z + (r() - 0.5) * 0.06;
          this.cS[nc] = g * (0.78 + r() * 0.12);
          this.cMv[nc] = -1;
          nc++;
        }
        if (horiz) ix += 1;
        else iy += 1;
        if (r() < 0.25) {
          if (horiz) iy += r() < 0.5 ? 1 : -1;
          else ix += r() < 0.5 ? 1 : -1;
        }
      }
    }
    this.nc = nc;
  }

  // ---------------------------------------------------------------------------- Visual

  resize(width: number, height: number, dpr: number) {
    this.W = Math.max(1, finite(width, 1));
    this.H = Math.max(1, finite(height, 1));
    this.dpr = Math.max(0.5, finite(dpr, 1));
    this.cx = this.W / 2;
    this.cy = this.H * 0.4;
    this.hw = this.W >= 900 ? Math.max(220, (this.W - 760) / 2) : this.W / 2;
    // about 230 px on a 1440x900 desktop, scaled to the short side; narrower on a phone
    this.R = Math.max(36, Math.min(this.H * 0.255, this.W * 0.33));
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.sized = true;
    this.buildCubes();
    this.buildStream();
  }

  draw(f: VisualFrame) {
    if (this.disposed) return;
    if (!this.sized) {
      const c = this.ctx.canvas as HTMLCanvasElement | undefined;
      const d = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1;
      this.resize(c && c.width ? c.width / d : 1440, c && c.height ? c.height / d : 900, d);
    }
    const dt = clamp01(finite(f.dt, 0) * 10) / 10;
    this.m.update(f, dt);
    if (this.pal.sync(f)) {
      this.glow = glowSprite(this.pal);
      this.spark = sparkSprite(this.pal);
      this.core = coreSprite(this.pal);
      this.patDeep = this.makePattern(etchSprite(this.pal, this.pal.d, 0.35));
      this.patAcc = this.makePattern(etchSprite(this.pal, this.pal.a, 0.22));
    }
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    this.render(dt);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  dispose() {
    this.disposed = true;
    this.glow = null;
    this.spark = null;
    this.patDeep = null;
    this.patAcc = null;
    this.core = null;
  }

  // ---------------------------------------------------------------------------- helpers

  /** 1 in the centre column, `floor` under the side panels, the header and the bottom controls */
  private mask(x: number, y: number, floor: number) {
    const d = Math.abs(x - this.cx);
    const side = 1 - (1 - floor) * smoothstep(this.hw * 0.8, this.hw * 1.5, d);
    const top = 1 - (1 - floor) * (1 - smoothstep(this.H * 0.04, this.H * 0.14, y));
    const bottom = 1 - (1 - floor) * smoothstep(this.H * 0.7, this.H * 0.86, y);
    return side * top * bottom;
  }

  private makePattern(tile: Sprite | null): CanvasPattern | null {
    if (!tile || !this.pm) return null;
    try {
      const cp = (this.ctx as Partial<CanvasRenderingContext2D>).createPattern;
      if (typeof cp !== 'function') return null;
      const p = this.ctx.createPattern(tile as CanvasImageSource, 'repeat');
      return p && typeof p.setTransform === 'function' ? p : null;
    } catch {
      return null;
    }
  }

  /** the path of one sheet's visible facets at one fresnel level, all wound the same way */
  private fillSheet(s: number, lvl: number) {
    const { ctx, px, py, tox, toy } = this;
    ctx.beginPath();
    for (let t = this.sT0[s]; t < this.sT1[s]; t++) {
      if (this.tKey[t] !== lvl) continue;
      const a = this.ta[t], b = this.tb[t], c = this.tc[t];
      const ox = tox[t], oy = toy[t];
      // one screen winding for every triangle, so overlaps inside a path never cancel
      const cross = (px[b] - px[a]) * (py[c] - py[a]) - (py[b] - py[a]) * (px[c] - px[a]);
      ctx.moveTo(px[a] + ox, py[a] + oy);
      if (cross >= 0) {
        ctx.lineTo(px[b] + ox, py[b] + oy);
        ctx.lineTo(px[c] + ox, py[c] + oy);
      } else {
        ctx.lineTo(px[c] + ox, py[c] + oy);
        ctx.lineTo(px[b] + ox, py[b] + oy);
      }
      ctx.closePath();
    }
  }

  /** counting sort of keys (255 = skip) into this.order; bucket k is order[st[k]..st[k+1]) */
  private sortKeys(keys: Uint8Array, n: number, nk: number) {
    const st = this.bStart;
    const cur = this.bCur;
    st.fill(0, 0, nk + 1);
    for (let i = 0; i < n; i++) {
      const k = keys[i];
      if (k < nk) st[k + 1]++;
    }
    for (let k = 0; k < nk; k++) {
      st[k + 1] += st[k];
      cur[k] = st[k];
    }
    const order = this.order;
    for (let i = 0; i < n; i++) {
      const k = keys[i];
      if (k < nk) order[cur[k]++] = i;
    }
  }

  private sprite(s: Sprite | null, x: number, y: number, size: number, alpha: number) {
    if (!s || !(alpha > 0.003) || !(size > 0)) return;
    this.ctx.globalAlpha = clamp01(alpha);
    this.ctx.drawImage(s, x - size / 2, y - size / 2, size, size);
  }

  /** a wave of light through the shell; foc 0 = all round, 2 or 4 = toward (dx, dy, dz) */
  private wave(out: boolean, str: number, speed: number, foc: number) {
    const k = this.wNext;
    this.wNext = (k + 1) % NW;
    const r = this.rand;
    let dx = gauss(r), dy = gauss(r), dz = gauss(r);
    const l = Math.hypot(dx, dy, dz) || 1;
    dx /= l; dy /= l; dz /= l;
    this.wLive[k] = 1;
    this.wPos[k] = out ? 0 : 1.3;
    this.wVel[k] = out ? speed : -speed;
    this.wStr[k] = str * (0.45 + 0.55 * this.m.pulse); // gentler light with reduced motion
    this.wDx[k] = dx; this.wDy[k] = dy; this.wDz[k] = dz;
    this.wFoc[k] = foc;
  }

  private waveLight(rad: number, ex: number, ey: number, ez: number, nLive: number) {
    if (nLive === 0) return 0;
    let b = 0;
    for (let k = 0; k < NW; k++) {
      if (!this.wLive[k]) continue;
      let d = (rad - this.wPos[k]) / 0.085;
      if (this.wVel[k] > 0 ? d < 0 : d > 0) d *= 0.35; // a tail behind the front
      if (d < -3 || d > 3) continue;
      let g = this.wStr[k] * Math.exp(-d * d);
      const foc = this.wFoc[k];
      if (foc > 0) {
        const q = 0.5 + 0.5 * (ex * this.wDx[k] + ey * this.wDy[k] + ez * this.wDz[k]);
        const q2 = q * q;
        g *= foc === 2 ? q2 : q2 * q2;
      }
      b += g;
    }
    return b;
  }

  private burst(x: number, y: number, vx: number, vy: number, life: number, inward: boolean) {
    const k = this.bNext;
    this.bNext = (k + 1) % NBU;
    this.bx[k] = x; this.by[k] = y;
    this.bvx[k] = vx; this.bvy[k] = vy;
    this.bLife[k] = life;
    this.bAge[k] = 0;
    this.bIn[k] = inward ? 1 : 0;
  }

  /** throw `count` fragments off the torn edges */
  private shed(count: number, speed: number) {
    const r = this.rand;
    if (this.nbv === 0 || !this.projected) return;
    for (let q = 0; q < count; q++) {
      const v = this.bVert[Math.floor(r() * this.nbv)];
      const x = this.px[v], y = this.py[v];
      let dx = x - this.cx, dy = y - this.cy;
      const l = Math.hypot(dx, dy) || 1;
      dx /= l; dy /= l;
      const s = speed * (0.4 + 0.9 * r());
      const tw = (r() - 0.5) * 0.8;
      this.burst(x, y, (dx - dy * tw) * s, (dy + dx * tw) * s, 0.5 + 0.7 * r(), false);
    }
  }

  // ---------------------------------------------------------------------------- frame

  private render(dt: number) {
    const { ctx, m, pal } = this;
    const w = m.w;
    const amt = m.amt;
    const calm = m.pulse; // 0 with reduced motion: no flares
    const gain = pal.gain;
    const lv = m.level;
    const lvL = lv * w[LISTEN];
    const lvS = lv * w[SPEAK];
    const R = this.R;
    const cx = this.cx;
    const cy = this.cy;
    const rand = this.rand;

    this.clock += dt;
    const clock = this.clock;
    this.ph += dt * amt;
    this.crum += dt * (0.22 * w[IDLE] + 0.3 * w[LISTEN] + 0.85 * w[THINK] + 0.4 * w[SPEAK]) * amt;
    this.spin += (0.045 * w[IDLE] + 0.035 * w[LISTEN] + 0.13 * w[THINK] + 0.06 * w[SPEAK]) * amt * dt;
    this.flow += (0.015 + 0.08 * w[THINK]) * amt * dt;
    this.coreKick *= Math.exp(-dt * 2.4);
    this.flare *= Math.exp(-dt * 5.5);
    this.pump *= Math.exp(-dt * 6);
    const ph = this.ph;

    // -------------------------------------------------------------- events
    if (w[IDLE] > 0.5 && clock > this.nextIdleWave) {
      this.wave(true, 0.35 + 0.15 * rand(), 0.22, 2);
      this.nextIdleWave = clock + 3.5 + rand() * 3;
    }
    // idle and listening: a fragment breaks off the edge now and then
    this.shedAcc += dt * (0.9 * w[IDLE] + 2 * w[THINK]) * (0.4 + 0.6 * amt);
    while (this.shedAcc >= 1) {
      this.shedAcc -= 1;
      this.shed(1, 40 + 50 * w[THINK]);
    }
    // listening: light flows in to the core, and fragments fly in from outside and are absorbed
    if (w[LISTEN] > 0.05) {
      this.absorbAcc += dt * w[LISTEN] * (0.9 + 3.5 * lvL);
      while (this.absorbAcc >= 1) {
        this.absorbAcc -= 1;
        this.wave(false, 0.35 + 0.5 * lvL, 0.45 + 0.4 * lvL, 2);
      }
      const n = Math.floor(dt * w[LISTEN] * (8 + 26 * lvL) * (0.4 + 0.6 * amt) + rand());
      for (let q = 0; q < n; q++) {
        const a = rand() * TAU;
        const d = R * (1.7 + 1.1 * rand());
        const x = cx + Math.cos(a) * d * SX, y = cy + Math.sin(a) * d * SY;
        const s = (140 + 160 * lvL) * (0.5 + 0.5 * amt);
        const tw = 0.35;
        const ux = -Math.cos(a), uy = -Math.sin(a);
        this.burst(x, y, (ux - uy * tw) * s, (uy + ux * tw) * s, 2.5, true);
      }
    } else this.absorbAcc = 0;
    // thinking: light races along the folds; a sheet fractures and snaps back
    if (w[THINK] > 0.05) {
      this.thinkAcc += dt * w[THINK] * 4.5;
      while (this.thinkAcc >= 1) {
        this.thinkAcc -= 1;
        this.wave(rand() < 0.75, 0.5 + 0.35 * rand(), 0.9 + 0.6 * rand(), 4);
      }
      if (w[THINK] > 0.6 && calm > 0.5 && clock > this.nextFrac) {
        const s = Math.floor(rand() * NS);
        if (this.fracT[s] === 0) {
          this.fracT[s] = 0.7 + 0.3 * rand();
          this.fracEnd[s] = clock + 0.3 + 0.35 * rand();
          this.coreKick += 0.12;
        }
        this.nextFrac = clock + 0.45 + rand() * 0.9;
      }
    } else this.thinkAcc = 0;
    for (let s = 0; s < NS; s++) {
      if (this.fracT[s] > 0 && (clock > this.fracEnd[s] || w[THINK] < 0.4 || calm < 0.5)) this.fracT[s] = 0;
      const tgt = this.fracT[s];
      // snaps apart fast, reassembles a little slower
      this.frac[s] += (tgt - this.frac[s]) * ease(tgt > this.frac[s] ? 22 : 7, dt);
      if (this.frac[s] < 0.002 && tgt === 0) this.frac[s] = 0;
    }
    // speaking: each syllable sends light out from the core, flares the creases and sheds
    this.peakCool -= dt;
    this.morphCool -= dt;
    const rise = lvS - this.lvPrev;
    this.lvPrev += (lvS - this.lvPrev) * ease(7, dt);
    if (w[SPEAK] > 0.3 && this.peakCool <= 0 && lvS > 0.12 && (rise > 0.05 || this.peakCool < -0.7)) {
      this.peakCool = 0.17;
      this.wave(true, 0.5 + 0.6 * lvS, 0.85 + 0.5 * lvS, rand() < 0.5 ? 0 : 2);
      this.pump += (0.03 + 0.05 * lvS) * (0.35 + 0.65 * amt);
      this.coreKick += 0.25 * lvS * (0.3 + 0.7 * calm);
      // a strong peak pushes the mass toward a new shape, re-formed in about 1.4 s
      if (lvS > 0.42 && this.morphCool <= 0) {
        this.retarget();
        this.omBoost = 4.7 / (1.4 * (1 + 2 * (1 - calm)));
        this.morphCool = (1.6 + 0.8 * rand()) * (1 + 2 * (1 - calm));
      }
      if (calm > 0.5) {
        this.flare = Math.max(this.flare, 0.35 + 0.55 * lvS);
        this.shed(Math.round(6 + 16 * lvS), 120 + 200 * lvS);
      } else this.shed(Math.round(2 + 4 * lvS), 60);
    }

    let nLive = 0;
    for (let k = 0; k < NW; k++) {
      if (!this.wLive[k]) continue;
      this.wPos[k] += this.wVel[k] * (0.45 + 0.55 * amt) * dt;
      this.wStr[k] *= Math.exp(-dt * 0.5);
      if (this.wVel[k] < 0 && this.wPos[k] < 0.02) {
        this.coreKick += this.wStr[k] * 0.3; // what was heard arrives at the core
        this.wLive[k] = 0;
      } else if (this.wPos[k] > 1.45 || this.wStr[k] < 0.03) this.wLive[k] = 0;
      else nLive++;
    }

    // -------------------------------------------------------------- pose
    const breath = 1 + 0.025 * w[IDLE] * Math.sin(ph * 0.45) * (0.5 + 0.5 * amt);
    const scale =
      breath *
      (1 - 0.13 * w[THINK]) *
      (1 + 0.03 * w[LISTEN] + 0.04 * lvL * amt) *
      (1 + (0.02 + 0.06 * lvS) * w[SPEAK] * amt + this.pump);
    const fwd = w[LISTEN] * (0.08 + 0.12 * lvL) * (0.4 + 0.6 * amt); // lean toward the viewer
    const yaw = this.spin;
    const cr = Math.cos(yaw), sr = Math.sin(yaw);
    const tilt = 0.32 + 0.07 * Math.sin(ph * 0.07) - 0.1 * fwd;
    const ct = Math.cos(tilt), st = Math.sin(tilt);
    const crumAmp = (1 + 0.8 * w[THINK]) * (0.5 + 0.5 * amt);
    const crum = this.crum;
    const phaseGain = (0.85 * w[IDLE] + 1.0 * w[LISTEN] + 1.1 * w[THINK] + 0.95 * w[SPEAK] + 0.35 * lvS) * gain;
    const coreB = (0.75 + 0.12 * w[THINK] + 0.5 * lvL + 0.25 * lvS + Math.min(0.8, this.coreKick)) * gain;

    // -------------------------------------------------------------- vertices
    const nAct = this.morph(dt);
    const { actK, actW, kPX, kPY, kPZ, vgu, vgv, vSh, fCos, fSin, fFq, fAm, fPh } = this;
    // thinking folds sharper; the voice deepens them a little
    const foldGain = 1 + 0.75 * w[THINK] + 0.3 * lvS * amt;
    this.drift += dt * (0.12 + 0.1 * w[THINK] + 0.08 * w[LISTEN]) * amt;
    const d1 = this.drift, d2 = this.drift * 1.37 + 2;
    const driftAmp = 0.02 + 0.012 * amt;
    // listening: the front of the shell opens toward the viewer
    const open = w[LISTEN] * (0.035 + 0.06 * lvL) * (0.4 + 0.6 * amt);
    const { X, Y, Z, px, py, vm, vb } = this;
    for (let i = 0; i < this.nv; i++) {
      if (!this.vUsed[i]) continue;
      let x0 = 0, y0 = 0, z0 = 0;
      for (let j = 0; j < nAct; j++) {
        const o = actK[j] * MAXV + i;
        const wk = actW[j];
        x0 += wk * kPX[o]; y0 += wk * kPY[o]; z0 += wk * kPZ[o];
      }
      const s3 = vSh[i] * 3;
      const gu = vgu[i], gv = vgv[i];
      let fold = 0;
      for (let q = s3; q < s3 + 3; q++) {
        fold += fAm[q] * (tri(fFq[q] * (gu * fCos[q] + gv * fSin[q]) + fPh[q]) * 2 - 1);
      }
      const dr = driftAmp * (Math.sin(this.vn1[i] + d1) + Math.sin(this.vn2[i] - d2));
      const rr =
        (1 + this.vjit[i] + fold * foldGain + dr) *
        (1 + this.vda[i] * crumAmp * Math.sin(crum * this.vsp[i] + this.vph[i])) *
        scale;
      const x = x0 * rr, y = y0 * rr, z = z0 * rr;
      const x1 = x * cr + z * sr;
      const z1 = -x * sr + z * cr;
      const y2 = y * ct - z1 * st;
      let z2 = y * st + z1 * ct - fwd;
      let xs = x1 * SX, ys = y2 * SY;
      if (open > 0) {
        const fr = open * clamp01(-z2 * 1.3);
        xs *= 1 + fr;
        ys *= 1 + fr;
        z2 -= fr * 0.6;
      }
      X[i] = xs; Y[i] = ys; Z[i] = z2;
      const p = FOV / (FOV + Math.max(-2, z2));
      const sx = cx + xs * R * p;
      const sy = cy + ys * R * p;
      px[i] = sx;
      py[i] = sy;
      const depth = 0.5 + 0.5 * clamp01(0.6 - z2 * 0.5);
      vm[i] = depth * this.mask(sx, sy, 0.2);
      vb[i] = this.waveLight(this.vrb[i], this.vdx[i], this.vdy[i], this.vdz[i], nLive);
    }

    this.projected = true;

    // -------------------------------------------------------------- facets
    const { tnx, tny, tnz, tF, tox, toy } = this;
    const fillGain = (0.9 + 0.15 * w[THINK] + 0.15 * w[LISTEN] + 0.35 * lvS) * gain;
    this.texGain = (1.5 + 0.4 * w[THINK] + 0.6 * lvS + 0.6 * this.flare * calm) * gain;
    this.sAcc.fill(0);
    this.sCnt.fill(0);
    for (let s = 0; s < NS; s++) {
      const fr = this.frac[s];
      for (let t = this.sT0[s]; t < this.sT1[s]; t++) {
        const a = this.ta[t], b = this.tb[t], c = this.tc[t];
        const ux = X[b] - X[a], uy = Y[b] - Y[a], uz = Z[b] - Z[a];
        const vx = X[c] - X[a], vy = Y[c] - Y[a], vz = Z[c] - Z[a];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const l = Math.hypot(nx, ny, nz) || 1;
        nx /= l; ny /= l; nz /= l;
        tnx[t] = nx; tny[t] = ny; tnz[t] = nz;
        const fres = 1 - Math.abs(nz);
        tF[t] = fres;
        if (fr > 0) {
          // shards fly out along their own direction, turned with the mass
          const sx = this.tsx[t], sy = this.tsy[t], sz = this.tsz[t];
          const k = fr * R * 0.2;
          tox[t] = (sx * cr + sz * sr) * SX * k;
          toy[t] = (sy * ct - (-sx * sr + sz * cr) * st) * SY * k;
        } else {
          tox[t] = 0;
          toy[t] = 0;
        }
        const mk = (vm[a] + vm[b] + vm[c]) / 3;
        const inner = 1.25 - 0.35 * this.vrb[a];
        const v = (0.18 + 0.82 * fres * fres) * mk * inner * fillGain * (1 + 0.4 * fr);
        if (v < 0.04) {
          this.tKey[t] = 255;
        } else {
          const lvl = fres > 0.45 ? 1 : 0;
          this.tKey[t] = lvl;
          this.sAcc[s * 2 + lvl] += v;
          this.sCnt[s * 2 + lvl]++;
        }
      }
    }

    // -------------------------------------------------------------- background
    this.drawCubes(dt, gain, amt, calm);

    // haze inside the shell, lit by the core
    const coreX = cx;
    const coreY = cy + R * 0.3 * scale;
    this.sprite(this.glow, cx, cy, R * 3.4 * scale, (0.1 + 0.04 * w[THINK] + 0.04 * lv) * gain);
    this.sprite(this.glow, coreX, coreY, R * 1.6, (0.16 + 0.1 * Math.min(1, this.coreKick) + 0.1 * lv) * gain);

    // -------------------------------------------------------------- membranes
    // With patterns: each sheet is filled once per fresnel level with a tile of etched glass
    // (a faint tint plus fine specks, scratches and broken scanlines), turned to the sheet's own
    // angle and carried with it. Without (tests, old browsers): flat tinted fills.
    if (this.patDeep && this.patAcc && this.pm) {
      const pm = this.pm;
      for (let s = 0; s < NS; s++) {
        const t0 = this.sT0[s];
        if (t0 >= this.sT1[s]) continue;
        const anchor = this.ta[t0];
        const ang = this.sAng[s] + this.spin * 0.6;
        const c = Math.cos(ang), sn = Math.sin(ang);
        pm.a = c; pm.b = sn; pm.c = -sn; pm.d = c;
        pm.e = px[anchor] + tox[t0];
        pm.f = py[anchor] + toy[t0];
        for (let lvl = 0; lvl < 2; lvl++) {
          const cnt = this.sCnt[s * 2 + lvl];
          if (cnt === 0) continue;
          const v = (this.sAcc[s * 2 + lvl] / cnt) * this.texGain * (lvl === 0 ? 0.7 : 1);
          if (v < 0.02) continue;
          const pat = lvl === 0 ? this.patDeep : this.patAcc;
          pat.setTransform(pm);
          ctx.fillStyle = pat;
          this.fillSheet(s, lvl);
          ctx.globalAlpha = clamp01(v);
          ctx.fill();
        }
      }
    } else {
      for (let s = 0; s < NS; s++) {
        for (let lvl = 0; lvl < 2; lvl++) {
          const cnt = this.sCnt[s * 2 + lvl];
          if (cnt === 0) continue;
          const v = (this.sAcc[s * 2 + lvl] / cnt) * this.texGain * 0.12;
          if (v < 0.004) continue;
          ctx.fillStyle = pal.css[lvl === 0 ? C_DEEP : C_ACC];
          this.fillSheet(s, lvl);
          ctx.globalAlpha = clamp01(v);
          ctx.fill();
        }
      }
    }
    // -------------------------------------------------------------- specks on the membranes
    {
      const tw = this.clock * (0.4 + 0.6 * calm) + ph * 0.3;
      for (let k = 0; k < this.nsp; k++) {
        const t = this.kT[k];
        const a = this.ta[t], b = this.tb[t], c = this.tc[t];
        const b1 = this.kB1[k], b2 = this.kB2[k];
        const mk = (vm[a] + vm[b] + vm[c]) / 3;
        const fres = tF[t];
        let tw1 = Math.sin(tw * this.kTw[k] + this.kPh[k]);
        tw1 = tw1 > 0 ? tw1 * tw1 * tw1 * tw1 : 0;
        const bo = (vb[a] + vb[b] + vb[c]) / 3;
        const v = (this.kBr[k] * (0.2 + 0.5 * fres + 0.6 * tw1) * phaseGain * (1 + 0.5 * this.flare) + bo * 0.7) * mk;
        if (v < SA[0] * 0.6) {
          this.kKey[k] = 255;
          continue;
        }
        this.kx[k] = px[a] + (px[b] - px[a]) * b1 + (px[c] - px[a]) * b2 + tox[t];
        this.ky[k] = py[a] + (py[b] - py[a]) * b1 + (py[c] - py[a]) * b2 + toy[t];
        this.kKey[k] = (v > 0.75 ? SA.length : 0) + bucket(SA, v);
      }
      ctx.lineCap = 'butt';
      this.sortKeys(this.kKey, this.nsp, 2 * SA.length);
      for (let col = 0; col < 2; col++) {
        ctx.strokeStyle = pal.css[col === 0 ? C_HOT : C_WHITE];
        ctx.lineWidth = col === 0 ? 1.1 : 1.4;
        for (let lvl = 0; lvl < SA.length; lvl++) {
          const key = col * SA.length + lvl;
          const q0 = this.bStart[key], q1 = this.bStart[key + 1];
          const any = q1 > q0;
          if (any) ctx.beginPath();
          for (let q = q0; q < q1; q++) {
            const k = this.order[q];
            const x = this.kx[k], y = this.ky[k];
            ctx.moveTo(x - 0.6, y);
            ctx.lineTo(x + 0.6, y);
          }
          if (any) {
            ctx.globalAlpha = clamp01(SA[lvl] * (col === 1 ? 0.8 : 1));
            ctx.stroke();
          }
        }
      }
      ctx.lineCap = 'round';
    }

    // -------------------------------------------------------------- creases and torn edges
    const flare = this.flare * calm;
    this.nGl = 0;
    for (let e = 0; e < this.ne; e++) {
      const a = this.ea[e], b = this.eb[e];
      const t1 = this.e1[e], t2 = this.e2[e];
      let v: number;
      let crease = 1;
      if (t2 >= 0) {
        const d = tnx[t1] * tnx[t2] + tny[t1] * tny[t2] + tnz[t1] * tnz[t2];
        crease = clamp01((1 - d) * 3.2);
        const fres = 0.5 * (tF[t1] + tF[t2]);
        v = crease < 0.3 ? 0 : crease * crease * (0.25 + 0.95 * fres);
      } else {
        const f1 = tF[t1];
        v = 0.12 + 0.95 * f1 * f1; // torn edges, hottest where the sheet turns edge-on (ribbons)
      }
      const mk = 0.5 * (vm[a] + vm[b]);
      const bo = 0.5 * (vb[a] + vb[b]);
      v = (v * phaseGain * (1 + 0.9 * flare) + bo * (0.35 + 0.65 * crease) * (1 + 0.5 * w[THINK])) * mk;
      this.eV[e] = v;
      if (v < EA[0] * 0.6) {
        this.eKey[e] = 255;
        continue;
      }
      const col = v > 1.05 ? C_WHITE : v > 0.42 ? C_HOT : C_ACC;
      this.eKey[e] = (col - 1) * EA.length + bucket(EA, v);
      if (v > 0.8 && this.nGl < 16) {
        this.glI[this.nGl] = e;
        this.glV[this.nGl] = v;
        this.nGl++;
      }
    }
    this.sortKeys(this.eKey, this.ne, 3 * EA.length);
    for (let col = C_ACC; col <= C_WHITE; col++) {
      ctx.strokeStyle = pal.css[col];
      ctx.lineWidth = EW[col];
      for (let lvl = 0; lvl < EA.length; lvl++) {
        const key = (col - 1) * EA.length + lvl;
        const q0 = this.bStart[key], q1 = this.bStart[key + 1];
        if (q1 <= q0) continue;
        const any = true;
        ctx.beginPath();
        for (let q = q0; q < q1; q++) {
          const e = this.order[q];
          const a = this.ea[e], b = this.eb[e];
          const t = this.e1[e];
          const ox = tox[t], oy = toy[t];
          ctx.moveTo(px[a] + ox, py[a] + oy);
          ctx.lineTo(px[b] + ox, py[b] + oy);
        }
        if (any) {
          ctx.globalAlpha = clamp01(EA[lvl]);
          ctx.stroke();
        }
      }
    }

    // -------------------------------------------------------------- core and cracks
    const { cqx, cqy } = this;
    const cs = scale * (1 + 0.1 * lvS * amt);
    for (let i = 0; i < this.ncp; i++) {
      const x = this.cpx[i] * cs, y = this.cpy[i] * cs, z = this.cpz[i] * cs;
      const x1 = x * cr + z * sr;
      const z1 = -x * sr + z * cr;
      const y2 = y * ct - z1 * st;
      cqx[i] = coreX + x1 * SX * R;
      cqy[i] = coreY + y2 * SY * R;
      if (this.cpPar[i] < 0) {
        this.cKey2[i] = 255;
        continue;
      }
      const c = this.cpd[i];
      const fall = 1 - this.cpr[i] / 0.75;
      const bo = this.waveLight(this.cpr[i] * 1.6, this.cdx[c], this.cdy[c], this.cdz[c], nLive);
      const v = (fall * fall * coreB * 0.85 + bo * 0.9) * (1 + 0.6 * flare);
      if (v < 0.05) {
        this.cKey2[i] = 255;
        continue;
      }
      const col = v > 0.7 ? 2 : v > 0.32 ? 1 : 0;
      this.cKey2[i] = col * 4 + (v < 0.15 ? 0 : v < 0.32 ? 1 : v < 0.6 ? 2 : 3);
    }
    for (let col = 0; col < 3; col++) {
      ctx.strokeStyle = pal.css[col === 0 ? C_ACC : col === 1 ? C_HOT : C_WHITE];
      ctx.lineWidth = col === 0 ? 0.8 : col === 1 ? 1 : 1.3;
      for (let lvl = 0; lvl < 4; lvl++) {
        const key = col * 4 + lvl;
        let any = false;
        ctx.beginPath();
        for (let i = 0; i < this.ncp; i++) {
          if (this.cKey2[i] !== key) continue;
          const p = this.cpPar[i];
          ctx.moveTo(cqx[p], cqy[p]);
          ctx.lineTo(cqx[i], cqy[i]);
          any = true;
        }
        if (any) {
          ctx.globalAlpha = lvl === 0 ? 0.12 : lvl === 1 ? 0.25 : lvl === 2 ? 0.45 : 0.75;
          ctx.stroke();
        }
      }
    }
    this.sprite(this.core, coreX, coreY, R * 0.95 * (1 + 0.12 * lvS * amt), clamp01(0.55 + 0.35 * coreB));
    this.sprite(this.spark, coreX, coreY, R * 0.18, clamp01(0.4 * coreB));

    // glare on the hottest creases
    if (this.spark) {
      for (let g = 0; g < this.nGl; g++) {
        const e = this.glI[g];
        const a = this.ea[e], b = this.eb[e];
        const t = this.e1[e];
        const x = 0.5 * (px[a] + px[b]) + tox[t];
        const y = 0.5 * (py[a] + py[b]) + toy[t];
        this.sprite(this.spark, x, y, 10 + 10 * Math.min(1, this.glV[g] - 0.8), (this.glV[g] - 0.75) * 0.9 * (0.5 + 0.5 * calm));
      }
      // fractured sheets: a small glint where they break
      for (let s = 0; s < NS; s++) {
        const fr = this.frac[s];
        if (fr < 0.05) continue;
        const t = (this.sT0[s] + this.sT1[s]) >> 1;
        if (t >= this.sT1[s]) continue;
        const a = this.ta[t];
        this.sprite(this.spark, px[a], py[a], 14 + 12 * fr, 0.6 * fr * calm * vm[a]);
      }
    }

    // -------------------------------------------------------------- stream
    this.drawStream(dt, amt, gain, lvL, lvS);
  }

  /** a point on one of the stream's paths, written to sx/sy; returns the depth (front > 0) */
  private streamAt(i: number, u: number, tight: number, reach: number) {
    const R = this.R;
    const cls = this.fCls[i];
    let ang: number;
    let rr: number;
    let spread: number;
    let dA = 0;
    let dR = 0;
    if (cls === 0) {
      // sweeps under the mass from the right and trails off to the upper left
      const uu = u * reach;
      const q = 1 - uu;
      const q6 = Math.pow(q, 0.6);
      ang = this.a0 - 4.1 * q * q6;
      rr = this.fR0[i] * 1.12 + 0.1 * uu + 0.55 * uu * uu;
      spread = 0.03 + 0.16 * uu;
      dA = 6.56 * q6 * reach;
      dR = (0.1 + 1.1 * uu + 0.16 * this.fLat[i]) * reach;
    } else if (cls === 1) {
      // sheds off the right side and drifts out to the right, rising a little
      const uu = u * reach;
      ang = this.a1 + 1.2 * (1 - uu) * (1 - uu);
      rr = this.fR0[i] * 1.1 + 1.3 * uu;
      spread = 0.04 + 0.22 * uu;
      dA = -2.4 * (1 - uu) * reach;
      dR = (1.3 + 0.22 * this.fLat[i]) * reach;
    } else {
      // tight halo around the shell
      ang = this.fA0[i] + u * TAU;
      rr = this.fR0[i];
      spread = 0.05;
      dA = TAU;
    }
    rr = (rr + this.fLat[i] * spread) * tight;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const kx = R * (cls === 2 ? SX : 0.92);
    const ky = R * (cls === 2 ? SY : sa > 0 ? 0.78 : 0.95);
    this.sx = this.cx + ca * rr * kx;
    this.sy = this.cy + sa * rr * ky;
    // d(position)/du, for the direction and length of the motion streak
    dR *= tight;
    this.tx = (ca * dR - sa * rr * dA) * kx;
    this.ty = (sa * dR + ca * rr * dA) * ky;
    return sa;
  }
  private sx = 0;
  private sy = 0;
  private tx = 0;
  private ty = 0;
  private a0 = 0;
  private a1 = 0;

  private drawStream(dt: number, amt: number, gain: number, lvL: number, lvS: number) {
    const { ctx, m, pal } = this;
    const w = m.w;
    const n = this.nf;
    const tight = 1 - 0.22 * w[THINK] - 0.06 * w[LISTEN];
    const reach = 1 - 0.3 * w[THINK];
    // flow along the tails, in u per second: outward at rest, inward while listening
    const du =
      (0.016 * w[IDLE] - (0.05 + 0.12 * lvL) * w[LISTEN] + 0.1 * w[THINK] + (0.03 + 0.07 * lvS) * w[SPEAK]) * (0.3 + 0.7 * amt);
    const blur = 0.07;
    this.a0 = -1.8 + 0.05 * Math.sin(this.ph * 0.07);
    this.a1 = -0.35 + 0.05 * Math.sin(this.ph * 0.09 + 1);
    const gainS = (0.8 * w[IDLE] + 1.0 * w[LISTEN] + 1.15 * w[THINK] + 0.95 * w[SPEAK] + 0.3 * lvS) * gain;
    for (let i = 0; i < n; i++) {
      const cls = this.fCls[i];
      let u = this.fU[i] + du * this.fSpd[i] * dt * (cls === 2 ? 1.6 : 1);
      if (u >= 1) u -= 1;
      else if (u < 0) {
        u += 1;
        if (w[LISTEN] > 0.5) this.coreKick = Math.min(1, this.coreKick + 0.0015); // absorbed
      }
      this.fU[i] = u;
      this.fKey[i] = 255;
      if (cls !== 2 && u > this.fCut[i]) continue;
      const front = this.streamAt(i, u, tight, reach);
      const x = this.sx, y = this.sy;
      if (x < -20 || x > this.W + 20 || y < -20 || y > this.H + 20) continue;
      const dl = Math.hypot(this.tx, this.ty) || 1;
      const sg = du >= 0 ? 1 : -1;
      const dx = (this.tx / dl) * sg, dy = (this.ty / dl) * sg;
      const speedPx = Math.abs(du) * this.fSpd[i] * dl;
      const len = Math.min(26, this.fLen[i] + speedPx * blur);
      const env = cls === 2 ? 0.6 : smoothstep(0, 0.05, u) * (1 - smoothstep(0.82, 1, u)) * (cls === 0 ? 1.15 : 0.9);
      const v = this.fBr[i] * env * (0.65 + 0.35 * front) * this.mask(x, y, 0.25) * gainS;
      if (v < PA[0] * 0.6) continue;
      this.fx0[i] = x;
      this.fy0[i] = y;
      this.fx1[i] = x - dx * len;
      this.fy1[i] = y - dy * len;
      this.fKey[i] = (v > 0.36 ? PA.length : 0) + bucket(PA, v);
    }
    ctx.lineCap = 'butt';
    this.sortKeys(this.fKey, n, 2 * PA.length);
    for (let col = 0; col < 2; col++) {
      ctx.strokeStyle = pal.css[col === 0 ? C_ACC : C_HOT];
      ctx.lineWidth = col === 0 ? 1.2 : 1.3;
      for (let lvl = 0; lvl < PA.length; lvl++) {
        const key = col * PA.length + lvl;
        const q0 = this.bStart[key], q1 = this.bStart[key + 1];
        const any = q1 > q0;
        if (any) ctx.beginPath();
        for (let q = q0; q < q1; q++) {
          const i = this.order[q];
          ctx.moveTo(this.fx0[i], this.fy0[i]);
          ctx.lineTo(this.fx1[i], this.fy1[i]);
        }
        if (any) {
          ctx.globalAlpha = clamp01(PA[lvl]);
          ctx.stroke();
        }
      }
    }

    // fragments thrown off the edges or pulled in while listening
    const drag = Math.exp(-dt * 1.6);
    ctx.strokeStyle = pal.css[C_HOT];
    ctx.lineWidth = 1.3;
    for (let lvl = 0; lvl < 2; lvl++) {
      let any = false;
      ctx.beginPath();
      for (let k = 0; k < NBU; k++) {
        if (lvl === 0) {
          // integrate once, on the first pass
          if (this.bAge[k] >= this.bLife[k]) continue;
          this.bAge[k] += dt;
          if (this.bIn[k]) {
            const ddx = this.cx - this.bx[k], ddy = this.cy - this.by[k];
            if (ddx * ddx + ddy * ddy < this.R * this.R * 0.5) {
              this.bAge[k] = 1e9;
              this.coreKick = Math.min(1, this.coreKick + 0.01);
              continue;
            }
          } else {
            this.bvx[k] *= drag;
            this.bvy[k] *= drag;
          }
          this.bx[k] += this.bvx[k] * dt;
          this.by[k] += this.bvy[k] * dt;
        }
        if (this.bAge[k] >= this.bLife[k]) continue;
        const e = this.bAge[k] / this.bLife[k];
        const fade = this.bIn[k] ? smoothstep(0, 0.15, e) : (1 - e) * (1 - e);
        const x = this.bx[k], y = this.by[k];
        const v = fade * this.mask(x, y, 0.15) * gain;
        if ((lvl === 0) !== v < 0.45) continue;
        if (v < 0.05) continue;
        const sp = Math.hypot(this.bvx[k], this.bvy[k]) || 1;
        const len = Math.min(26, 3 + sp * 0.06);
        ctx.moveTo(x, y);
        ctx.lineTo(x - (this.bvx[k] / sp) * len, y - (this.bvy[k] / sp) * len);
        any = true;
      }
      if (any) {
        ctx.globalAlpha = lvl === 0 ? 0.28 : 0.65;
        ctx.stroke();
      }
    }
    ctx.lineCap = 'round';
  }

  private drawCubes(dt: number, gain: number, amt: number, calm: number) {
    const { ctx, m, pal } = this;
    const w = m.w;
    const cx = this.cx;
    const cy = this.cy;
    const ZMIN = CloudLook.ZMIN;
    const ZR = CloudLook.ZMAX - ZMIN;
    const rand = this.rand;
    const g = this.cell;
    const nc = this.nc;
    if (nc === 0) return;
    // the camera drifts a little, so depth reads as parallax
    const ph = this.ph;
    const tcx = Math.sin(ph * 0.05) * g * 0.9 + Math.sin(ph * 0.023 + 1) * g * 0.5;
    const tcy = Math.sin(ph * 0.041 + 2) * g * 0.5;
    this.camX += (tcx - this.camX) * ease(2, dt);
    this.camY += (tcy - this.camY) * ease(2, dt);

    // rearranging: blocks slide one cell, rarely at rest, more often while thinking
    this.cubeAcc += dt * (0.3 * w[IDLE] + 0.5 * w[LISTEN] + 4 * w[THINK] + 0.9 * w[SPEAK]) * (0.4 + 0.6 * amt);
    while (this.cubeAcc >= 1) {
      this.cubeAcc -= 1;
      const c = Math.floor(rand() * nc);
      if (this.cMv[c] < 0) {
        this.cMv[c] = 0;
        const h = rand() < 0.5;
        const sgn = rand() < 0.5 ? -1 : 1;
        this.cDx[c] = h ? sgn * g : 0;
        this.cDy[c] = h ? 0 : sgn * g;
      }
    }
    const mvSpeed = (1 / 0.55) * (0.5 + 0.5 * amt);
    const thinkGain = 1 + 0.4 * w[THINK];
    const hole0 = this.R * 1.1;
    const hole1 = this.R * 2.6;
    const NBc = BC.length;
    for (let c = 0; c < nc; c++) {
      this.cKey[c] = 255;
      if (this.cMv[c] >= 0) {
        this.cMv[c] += dt * mvSpeed;
        if (this.cMv[c] >= 1) {
          this.cX[c] += this.cDx[c];
          this.cY[c] += this.cDy[c];
          this.cMv[c] = -1;
        }
      }
      let z = this.cZ[c] - this.flow;
      z = ZMIN + (((z - ZMIN) % ZR) + ZR) % ZR;
      const near = smoothstep(ZMIN, ZMIN + 0.5, z);
      const far = Math.pow(1 - (z - ZMIN) / ZR, 1.4);
      const X = this.cX[c] - this.camX * (z - 1);
      const Y = this.cY[c] - this.camY * (z - 1);
      const sx = cx + X / z;
      const sy = cy + Y / z;
      const s = this.cS[c] / z;
      if (sx < -s || sx > this.W + s || sy < -s || sy > this.H + s) continue;
      // keep the blocks out from behind the mass, so it stays the hero
      const hole = smoothstep(hole0, hole1, Math.hypot(sx - cx, (sy - cy) * 1.3));
      const v = 0.11 * near * far * hole * this.mask(sx, sy, 0.3) * thinkGain * gain * this.cubeDim;
      if (v < BC[0] * 0.5) continue;
      this.cKey[c] = this.cMv[c] >= 0 ? NBc : bucket(BC, v);
    }
    ctx.lineWidth = 0.7;
    for (let k = 0; k <= NBc; k++) {
      const moving = k === NBc;
      ctx.strokeStyle = moving ? pal.css[C_HOT] : pal.css[C_ACC];
      ctx.globalAlpha = moving ? clamp01((0.06 + 0.03 * calm) * gain) : BC[k];
      ctx.beginPath();
      let any = false;
      for (let c = 0; c < nc; c++) {
        if (this.cKey[c] !== k) continue;
        any = true;
        let z = this.cZ[c] - this.flow;
        z = ZMIN + (((z - ZMIN) % ZR) + ZR) % ZR;
        let X = this.cX[c] - this.camX * (z - 1);
        let Y = this.cY[c] - this.camY * (z - 1);
        if (moving) {
          const u = this.cMv[c];
          const e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
          X += this.cDx[c] * e;
          Y += this.cDy[c] * e;
        }
        const h = this.cS[c] / 2;
        const z2 = z + (h * 2) / (this.cell * 3.2);
        const fx = cx + X / z, fy = cy + Y / z, fs = h / z;
        const bx = cx + X / z2, by = cy + Y / z2, bs = h / z2;
        ctx.moveTo(fx - fs, fy - fs);
        ctx.lineTo(fx + fs, fy - fs);
        ctx.lineTo(fx + fs, fy + fs);
        ctx.lineTo(fx - fs, fy + fs);
        ctx.closePath();
        if (z < 4.2) {
          ctx.moveTo(bx - bs, by - bs);
          ctx.lineTo(bx + bs, by - bs);
          ctx.lineTo(bx + bs, by + bs);
          ctx.lineTo(bx - bs, by + bs);
          ctx.closePath();
          ctx.moveTo(fx - fs, fy - fs); ctx.lineTo(bx - bs, by - bs);
          ctx.moveTo(fx + fs, fy - fs); ctx.lineTo(bx + bs, by - bs);
          ctx.moveTo(fx + fs, fy + fs); ctx.lineTo(bx + bs, by + bs);
          ctx.moveTo(fx - fs, fy + fs); ctx.lineTo(bx - bs, by + bs);
        }
      }
      if (any) ctx.stroke();
    }
    // a few translucent faces, so the blocks read as solid data and not only wire
    ctx.fillStyle = pal.css[C_DEEP];
    for (let c = 0; c < nc; c += 4) {
      const k = this.cKey[c];
      if (k === 255) continue;
      let z = this.cZ[c] - this.flow;
      z = ZMIN + (((z - ZMIN) % ZR) + ZR) % ZR;
      const X = this.cX[c] - this.camX * (z - 1);
      const Y = this.cY[c] - this.camY * (z - 1);
      const fs = this.cS[c] / 2 / z;
      ctx.globalAlpha = clamp01((k === NBc ? 0.06 : BC[k] * 0.7) * gain);
      ctx.fillRect(cx + X / z - fs, cy + Y / z - fs, fs * 2, fs * 2);
    }
  }
}

export const CLOUD: VisualSpec = {
  id: 'cloud',
  label: 'Cloud form',
  hint: 'Ultron as a crumpled shell of glassy light around a white-hot core, shedding a stream of data shards that flows in while it listens and bursts out as it speaks.',
  create: (ctx) => new CloudLook(ctx),
};
