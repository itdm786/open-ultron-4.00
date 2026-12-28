/**
 * Four Canvas 2D cores for the orb in the middle of the HUD: a wireframe sphere, pulse rings,
 * contained plasma and a dot lattice.
 *
 * Shared rules, so the four feel like one family:
 * - Every phase change goes through a critically damped spring (no overshoot, ~0.45 s to settle),
 *   and every speed is integrated into its own clock, so a change of speed never jumps the picture.
 * - The voice level gets a fast attack (60 ms) and a slower release (250 ms).
 * - Light adds up ('lighter'), so overlaps glow. Glow comes from small pre-rendered sprites and a
 *   few wide low-alpha strokes, never shadowBlur.
 * - Colours come only from accent, deep and hot, plus white. tone 'bright' moves the centre
 *   towards white and lifts the alphas.
 * - reduced: a third of the movement and no brightness that pulses with the voice or a beat.
 * - Nothing is allocated per frame in the hot loops: geometry lives in typed arrays made once.
 */
import type { RGB, Visual, VisualFrame, VisualPhase, VisualSpec } from './types';

const TAU = Math.PI * 2;
const PHASE_INDEX: Record<VisualPhase, number> = { idle: 0, listening: 1, thinking: 2, speaking: 3 };

const clamp01 = (x: number) => (x > 1 ? 1 : x > 0 ? x : 0);
const finite = (x: number, fallback = 0) => (Number.isFinite(x) ? x : fallback);
const smoothstep = (a: number, b: number, x: number) => {
  const u = clamp01((x - a) / (b - a));
  return u * u * (3 - 2 * u);
};

/** Small deterministic PRNG so every core looks the same on every load. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------------------------
// Drive: phase weights, voice envelope and the reduced-motion scale, shared by every core.
// ---------------------------------------------------------------------------------------------

class Drive {
  /** phase weights idle, listening, thinking, speaking; they always sum to about 1 */
  readonly w = new Float64Array(4);
  private readonly v = new Float64Array(4);
  /** voice envelope 0..1: attack 60 ms, release 250 ms */
  env = 0;
  /** movement scale: 1, or about a third with reduced motion */
  m = 1;
  /** brightness modulation allowed: 1, or 0 with reduced motion */
  flash = 1;
  dt = 0;
  private started = false;

  step(f: VisualFrame) {
    const dt = Math.min(0.1, Math.max(0, finite(f.dt)));
    this.dt = dt;
    const target = PHASE_INDEX[f.phase] ?? 0;
    const level = clamp01(finite(f.level));
    if (!this.started) {
      this.started = true;
      this.w[target] = 1;
      this.m = f.reduced ? 0.33 : 1;
      this.flash = f.reduced ? 0 : 1;
      this.env = level;
    }
    // Critically damped spring per weight: omega 9 settles 95 % in ~0.5 s with no overshoot.
    const om = 9;
    const n = Math.max(1, Math.ceil(dt / 0.0167));
    const h = dt / n;
    for (let s = 0; s < n; s++) {
      for (let i = 0; i < 4; i++) {
        const goal = i === target ? 1 : 0;
        const a = om * om * (goal - this.w[i]) - 2 * om * this.v[i];
        this.v[i] += a * h;
        this.w[i] += this.v[i] * h;
      }
    }
    for (let i = 0; i < 4; i++) this.w[i] = clamp01(this.w[i]);

    const tau = level > this.env ? 0.06 : 0.25;
    this.env += (level - this.env) * (1 - Math.exp(-dt / tau));
    const k = 1 - Math.exp(-dt * 5);
    this.m += ((f.reduced ? 0.33 : 1) - this.m) * k;
    this.flash += ((f.reduced ? 0 : 1) - this.flash) * k;
  }
}

// ---------------------------------------------------------------------------------------------
// Palette: colour strings and glow sprites, rebuilt only when the accent or tone changes.
// ---------------------------------------------------------------------------------------------

type Sprite = CanvasImageSource | null;

function makeCanvas(size: number): { canvas: CanvasImageSource; ctx: CanvasRenderingContext2D } | null {
  try {
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      const c = document.createElement('canvas');
      c.width = size;
      c.height = size;
      const x = c.getContext('2d');
      if (x) return { canvas: c, ctx: x };
    }
    if (typeof OffscreenCanvas !== 'undefined') {
      const c = new OffscreenCanvas(size, size);
      const x = c.getContext('2d') as unknown as CanvasRenderingContext2D | null;
      if (x) return { canvas: c, ctx: x };
    }
  } catch {
    // No canvas available (tests, old webviews): glows fall back to plain arcs.
  }
  return null;
}

const css = (c: RGB, a = 1) =>
  a >= 1
    ? `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])})`
    : `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a})`;

const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

const WHITE: RGB = [255, 255, 255];
const SPRITE = 128;

/** A soft round glow, close to a gaussian, in one colour. */
function glowSprite(c: RGB): Sprite {
  const s = makeCanvas(SPRITE);
  if (!s) return null;
  const g = s.ctx.createRadialGradient(SPRITE / 2, SPRITE / 2, 0, SPRITE / 2, SPRITE / 2, SPRITE / 2);
  const stops: [number, number][] = [
    [0, 1], [0.1, 0.82], [0.22, 0.5], [0.36, 0.24], [0.52, 0.09], [0.7, 0.025], [1, 0],
  ];
  for (const [o, a] of stops) g.addColorStop(o, css(c, a));
  s.ctx.fillStyle = g;
  s.ctx.fillRect(0, 0, SPRITE, SPRITE);
  return s.canvas;
}

class Palette {
  bright = false;
  accent: RGB = [232, 36, 61];
  deep: RGB = [120, 10, 30];
  hot: RGB = [255, 140, 150];
  /** the centre: hot pushed towards white, more so for tone 'bright' */
  core: RGB = WHITE;
  /** strings */
  sAccent = '';
  sDeep = '';
  sHot = '';
  sCore = '';
  sWhite = '#fff';
  /** a ramp of 8 colours from accent to the core, for lines and dots that heat up */
  ramp: string[] = [];
  gAccent: Sprite = null;
  gDeep: Sprite = null;
  gHot: Sprite = null;
  gCore: Sprite = null;
  private last = new Float64Array(10).fill(-1);

  /** returns true when the colours changed (cores rebuild their gradients then) */
  update(f: VisualFrame): boolean {
    const L = this.last;
    const bright = f.tone === 'bright' ? 1 : 0;
    const same =
      L[9] === bright &&
      L[0] === f.accent[0] && L[1] === f.accent[1] && L[2] === f.accent[2] &&
      L[3] === f.deep[0] && L[4] === f.deep[1] && L[5] === f.deep[2] &&
      L[6] === f.hot[0] && L[7] === f.hot[1] && L[8] === f.hot[2];
    if (same) return false;
    L[0] = f.accent[0]; L[1] = f.accent[1]; L[2] = f.accent[2];
    L[3] = f.deep[0]; L[4] = f.deep[1]; L[5] = f.deep[2];
    L[6] = f.hot[0]; L[7] = f.hot[1]; L[8] = f.hot[2];
    L[9] = bright;
    const safe = (c: RGB): RGB => [clamp01(finite(c[0]) / 255) * 255, clamp01(finite(c[1]) / 255) * 255, clamp01(finite(c[2]) / 255) * 255];
    this.bright = bright === 1;
    this.accent = safe(f.accent);
    this.deep = safe(f.deep);
    this.hot = safe(f.hot);
    this.core = mix(this.hot, WHITE, this.bright ? 0.6 : 0.28);
    this.sAccent = css(this.accent);
    this.sDeep = css(this.deep);
    this.sHot = css(this.hot);
    this.sCore = css(this.core);
    this.ramp = [];
    for (let i = 0; i < 8; i++) {
      const t = i / 7;
      this.ramp.push(css(t < 0.6 ? mix(this.accent, this.hot, t / 0.6) : mix(this.hot, this.core, (t - 0.6) / 0.4)));
    }
    this.gAccent = glowSprite(this.accent);
    this.gDeep = glowSprite(this.deep);
    this.gHot = glowSprite(this.hot);
    this.gCore = glowSprite(this.core);
    return true;
  }
}

/** Draw a glow sprite centred on x,y with radius r; plain arc when no sprite could be made. */
function glow(ctx: CanvasRenderingContext2D, sprite: Sprite, fallback: string, x: number, y: number, r: number, alpha: number) {
  if (!(alpha > 0.003) || !(r > 0.5)) return;
  if (sprite) {
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.drawImage(sprite, x - r, y - r, r * 2, r * 2);
  } else {
    ctx.globalAlpha = Math.min(1, alpha) * 0.3;
    ctx.fillStyle = fallback;
    ctx.beginPath();
    ctx.arc(x, y, r * 0.45, 0, TAU);
    ctx.fill();
  }
}

/** Common base: size, drive, palette, the frame clear. */
abstract class CoreBase implements Visual {
  protected w = 0;
  protected h = 0;
  protected dpr = 1;
  protected cx = 0;
  protected cy = 0;
  /** the shorter side in css px */
  protected S = 0;
  protected readonly drive = new Drive();
  protected readonly pal = new Palette();
  protected disposed = false;

  constructor(protected ctx: CanvasRenderingContext2D) {}

  resize(width: number, height: number, dpr: number) {
    this.w = Math.max(0, finite(width));
    this.h = Math.max(0, finite(height));
    this.dpr = Math.max(0.5, finite(dpr, 1));
    this.cx = this.w / 2;
    this.cy = this.h / 2;
    this.S = Math.min(this.w, this.h);
    this.onResize();
  }

  draw(f: VisualFrame) {
    if (this.disposed) return;
    const ctx = this.ctx;
    this.drive.step(f);
    const changed = this.pal.update(f);
    if (changed) this.onPalette();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, this.w, this.h);
    if (this.S < 8) return;
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    this.render(f);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  dispose() {
    this.disposed = true;
    this.pal.gAccent = this.pal.gDeep = this.pal.gHot = this.pal.gCore = null;
    this.release();
  }

  protected onResize() {}
  protected onPalette() {}
  protected release() {}
  protected abstract render(f: VisualFrame): void;
}

// ---------------------------------------------------------------------------------------------
// 1. Wire sphere
// ---------------------------------------------------------------------------------------------

interface Mesh {
  pos: Float32Array; // unit vectors, xyz per vertex
  edges: Uint16Array; // a,b per edge
  adjStart: Uint16Array; // CSR: edges incident to vertex v are adj[adjStart[v] .. adjStart[v+1])
  adj: Uint16Array;
}

function icosphere(sub: number): Mesh {
  const t = (1 + Math.sqrt(5)) / 2;
  const v: number[][] = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t],
    [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map((p) => {
    const l = Math.hypot(p[0], p[1], p[2]);
    return [p[0] / l, p[1] / l, p[2] / l];
  });
  let faces: number[][] = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  for (let s = 0; s < sub; s++) {
    const cache = new Map<string, number>();
    const mid = (a: number, b: number) => {
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      const hit = cache.get(key);
      if (hit !== undefined) return hit;
      const p = [(v[a][0] + v[b][0]) / 2, (v[a][1] + v[b][1]) / 2, (v[a][2] + v[b][2]) / 2];
      const l = Math.hypot(p[0], p[1], p[2]);
      v.push([p[0] / l, p[1] / l, p[2] / l]);
      cache.set(key, v.length - 1);
      return v.length - 1;
    };
    const next: number[][] = [];
    for (const [a, b, c] of faces) {
      const ab = mid(a, b);
      const bc = mid(b, c);
      const ca = mid(c, a);
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = next;
  }
  const seen = new Set<string>();
  const edges: number[] = [];
  for (const f of faces) {
    for (let i = 0; i < 3; i++) {
      const a = f[i];
      const b = f[(i + 1) % 3];
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      if (!seen.has(key)) {
        seen.add(key);
        edges.push(a, b);
      }
    }
  }
  const nv = v.length;
  const ne = edges.length / 2;
  const deg = new Array<number>(nv).fill(0);
  for (let e = 0; e < ne; e++) {
    deg[edges[e * 2]]++;
    deg[edges[e * 2 + 1]]++;
  }
  const adjStart = new Uint16Array(nv + 1);
  for (let i = 0; i < nv; i++) adjStart[i + 1] = adjStart[i] + deg[i];
  const fill = Array.from(adjStart.subarray(0, nv));
  const adj = new Uint16Array(ne * 2);
  for (let e = 0; e < ne; e++) {
    adj[fill[edges[e * 2]]++] = e;
    adj[fill[edges[e * 2 + 1]]++] = e;
  }
  const pos = new Float32Array(nv * 3);
  for (let i = 0; i < nv; i++) {
    pos[i * 3] = v[i][0];
    pos[i * 3 + 1] = v[i][1];
    pos[i * 3 + 2] = v[i][2];
  }
  return { pos, edges: new Uint16Array(edges), adjStart, adj };
}

let ICO: Mesh | null = null;
const WIRE_BUCKETS = 6;
const SPARKS = 7;

class WireCore extends CoreBase {
  private readonly mesh: Mesh;
  private readonly px: Float32Array;
  private readonly py: Float32Array;
  private readonly pz: Float32Array;
  private readonly bucket: Uint8Array;
  private readonly rand = rng(7);
  private yaw = 0.6;
  private breathe = 0;
  private idleClock = 0;
  private sparkFrom = new Uint16Array(SPARKS);
  private sparkTo = new Uint16Array(SPARKS);
  private sparkPrev = new Uint16Array(SPARKS);
  private sparkEdge = new Uint16Array(SPARKS);
  private sparkP = new Float32Array(SPARKS);
  private sparkSpeed = new Float32Array(SPARKS);

  constructor(ctx: CanvasRenderingContext2D) {
    super(ctx);
    this.mesh = ICO ?? (ICO = icosphere(2));
    const nv = this.mesh.pos.length / 3;
    this.px = new Float32Array(nv);
    this.py = new Float32Array(nv);
    this.pz = new Float32Array(nv);
    this.bucket = new Uint8Array(this.mesh.edges.length / 2);
    for (let i = 0; i < SPARKS; i++) {
      const e = Math.floor(this.rand() * this.bucket.length);
      this.sparkEdge[i] = e;
      this.sparkFrom[i] = this.mesh.edges[e * 2];
      this.sparkTo[i] = this.mesh.edges[e * 2 + 1];
      this.sparkPrev[i] = this.sparkFrom[i];
      this.sparkP[i] = this.rand();
      this.sparkSpeed[i] = 1.3 + this.rand() * 0.9;
    }
  }

  private advanceSpark(i: number) {
    const { edges, adjStart, adj } = this.mesh;
    const at = this.sparkTo[i];
    const from = adjStart[at];
    const count = adjStart[at + 1] - from;
    let e = this.sparkEdge[i];
    for (let tries = 0; tries < 4 && e === this.sparkEdge[i]; tries++) e = adj[from + Math.floor(this.rand() * count)];
    const a = edges[e * 2];
    const b = edges[e * 2 + 1];
    this.sparkPrev[i] = this.sparkFrom[i];
    this.sparkFrom[i] = at;
    this.sparkTo[i] = a === at ? b : a;
    this.sparkEdge[i] = e;
  }

  protected render() {
    const { ctx, drive: d, pal: p, cx, cy, S } = this;
    const [wi, wl, wt, ws] = d.w;
    const dt = d.dt;
    const env = d.env;
    const m = d.m;

    this.yaw += m * (0.1 * wi + 0.14 * wl + 0.62 * wt + 0.2 * ws) * dt;
    this.breathe += m * (0.7 + 0.9 * ws) * dt;
    this.idleClock += dt * 0.55;
    // Listening: the top tips towards the viewer and the sphere comes a little closer.
    const pitch = 0.42 - wl * m * (0.55 + env * 0.15) + wt * 0.06;
    const R = S * 0.3 * (1 + wl * m * 0.045 + ws * env * m * 0.03);
    const cyw = Math.cos(this.yaw);
    const syw = Math.sin(this.yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const idleBreath = wi * m * 0.008 * Math.sin(this.idleClock);
    const voice = ws * env * m * 0.22;
    const ph = this.breathe;

    const pos = this.mesh.pos;
    const nv = this.px.length;
    for (let i = 0; i < nv; i++) {
      const x0 = pos[i * 3];
      const y0 = pos[i * 3 + 1];
      const z0 = pos[i * 3 + 2];
      // Outward breath with the voice, shaped by a slow field so the surface moves unevenly.
      const field = 0.55 + 0.45 * Math.sin(3.1 * x0 + 2.3 * y0 + ph) * Math.cos(2.7 * z0 - ph * 0.8);
      const r = 1 + idleBreath + voice * field;
      const x1 = (x0 * cyw + z0 * syw) * r;
      const z1 = (-x0 * syw + z0 * cyw) * r;
      const y1 = y0 * r;
      const y2 = y1 * cp - z1 * sp;
      const z2 = y1 * sp + z1 * cp;
      const persp = 3.4 / (3.4 - z2);
      this.px[i] = cx + x1 * R * persp;
      this.py[i] = cy - y2 * R * persp;
      this.pz[i] = z2;
    }

    // Inner light, behind the wire.
    const bright = p.bright;
    const inner = (bright ? 0.18 : 0.1) + wt * 0.04 + ws * env * 0.18 * d.flash + wl * env * 0.08 * d.flash;
    glow(ctx, p.gDeep, p.sDeep, cx, cy, S * 0.47, 0.45);
    glow(ctx, p.gAccent, p.sAccent, cx, cy, S * 0.36, inner);
    glow(ctx, p.gCore, p.sCore, cx, cy, S * 0.07, (bright ? 0.3 : 0.12) + ws * env * 0.25 * d.flash);

    const edges = this.mesh.edges;
    const ne = this.bucket.length;
    for (let e = 0; e < ne; e++) {
      const z = (this.pz[edges[e * 2]] + this.pz[edges[e * 2 + 1]]) * 0.5;
      const b = Math.floor(((z + 1) / 2) * WIRE_BUCKETS);
      this.bucket[e] = b < 0 ? 0 : b >= WIRE_BUCKETS ? WIRE_BUCKETS - 1 : b;
    }

    // The mic brightens the lines; with reduced motion they stay at a steady lift instead.
    const gain = (bright ? 1.15 : 1) * (1 + wl * (0.2 + env * 0.9 * d.flash) + wt * 0.12 + ws * env * 0.3 * d.flash);
    const lw = Math.max(0.6, S / 520);
    for (let b = 0; b < WIRE_BUCKETS; b++) {
      const front = b / (WIRE_BUCKETS - 1);
      const alpha = (0.022 + 0.76 * Math.pow(front, 4)) * gain;
      ctx.strokeStyle = b === 5 ? p.ramp[bright ? 3 : 1] : p.sAccent;
      ctx.lineWidth = lw * (0.7 + 0.45 * front);
      ctx.globalAlpha = Math.min(1, alpha);
      ctx.beginPath();
      for (let e = 0; e < ne; e++) {
        if (this.bucket[e] !== b) continue;
        const a = edges[e * 2];
        const c = edges[e * 2 + 1];
        ctx.moveTo(this.px[a], this.py[a]);
        ctx.lineTo(this.px[c], this.py[c]);
      }
      ctx.stroke();
      if (b >= 4) {
        // A wide, faint second pass gives the front lines a halo.
        ctx.globalAlpha = Math.min(1, alpha * 0.11);
        ctx.lineWidth = lw * 4;
        ctx.stroke();
      }
    }

    // Vertex points on the front face.
    ctx.fillStyle = p.ramp[bright ? 6 : 3];
    ctx.globalAlpha = Math.min(1, 0.5 * gain);
    ctx.beginPath();
    const ds = lw * 1.5;
    for (let i = 0; i < nv; i++) {
      if (this.pz[i] < 0.35) continue;
      ctx.rect(this.px[i] - ds / 2, this.py[i] - ds / 2, ds, ds);
    }
    ctx.fill();

    // Thinking: light travelling along the edges.
    const sparkSpeed = m * (0.35 + wt * 1.2);
    for (let i = 0; i < SPARKS; i++) {
      this.sparkP[i] += this.sparkSpeed[i] * sparkSpeed * dt;
      while (this.sparkP[i] >= 1) {
        this.sparkP[i] -= 1;
        this.advanceSpark(i);
      }
    }
    if (wt > 0.01) {
      ctx.strokeStyle = p.sCore;
      ctx.lineWidth = lw * 1.6;
      for (let i = 0; i < SPARKS; i++) {
        const a = this.sparkFrom[i];
        const b = this.sparkTo[i];
        const q = this.sparkP[i];
        const hx = this.px[a] + (this.px[b] - this.px[a]) * q;
        const hy = this.py[a] + (this.py[b] - this.py[a]) * q;
        const hz = this.pz[a] + (this.pz[b] - this.pz[a]) * q;
        const vis = wt * smoothstep(-0.35, 0.5, hz);
        if (vis < 0.01) continue;
        ctx.globalAlpha = vis * 0.9;
        ctx.beginPath();
        if (q < 0.5) {
          const pr = this.sparkPrev[i];
          const tq = 0.5 + q;
          ctx.moveTo(this.px[pr] + (this.px[a] - this.px[pr]) * tq, this.py[pr] + (this.py[a] - this.py[pr]) * tq);
          ctx.lineTo(this.px[a], this.py[a]);
        } else {
          const tq = q - 0.5;
          ctx.moveTo(this.px[a] + (this.px[b] - this.px[a]) * tq, this.py[a] + (this.py[b] - this.py[a]) * tq);
        }
        ctx.lineTo(hx, hy);
        ctx.stroke();
        glow(ctx, p.gHot, p.sHot, hx, hy, S * 0.035, vis * 0.85);
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// 2. Pulse rings
// ---------------------------------------------------------------------------------------------

const RIPPLES = 18;

class PulseCore extends CoreBase {
  private readonly age = new Float32Array(RIPPLES);
  private readonly life = new Float32Array(RIPPLES);
  private readonly str = new Float32Array(RIPPLES);
  private readonly inward = new Uint8Array(RIPPLES);
  private readonly alive = new Uint8Array(RIPPLES);
  private fastEnv = 0;
  private slowEnv = 0;
  private sinceVoice = 9;
  private listenAcc = 0;
  private beatClock = 2.4;
  private sinceBeat = 9;
  private arcA = 0;
  private arcB = 2.2;

  private emit(inward: boolean, strength: number, life: number) {
    let slot = 0;
    let oldest = -1;
    for (let i = 0; i < RIPPLES; i++) {
      if (!this.alive[i]) {
        slot = i;
        oldest = Infinity;
        break;
      }
      const u = this.age[i] / this.life[i];
      if (u > oldest) {
        oldest = u;
        slot = i;
      }
    }
    this.alive[slot] = 1;
    this.age[slot] = 0;
    this.life[slot] = life;
    this.str[slot] = strength;
    this.inward[slot] = inward ? 1 : 0;
  }

  /** a soft double beat: lub at 0, dub 0.32 s later and smaller */
  private static beat(t: number) {
    const g = (x: number) => (x <= 0 ? 0 : (x / 0.13) * Math.exp(1 - x / 0.13));
    return g(t) + 0.55 * g(t - 0.32);
  }

  protected render(f: VisualFrame) {
    const { ctx, drive: d, pal: p, cx, cy, S } = this;
    const [wi, wl, wt, ws] = d.w;
    const dt = d.dt;
    const env = d.env;
    const m = d.m;
    const level = f.phase === 'speaking' ? clamp01(finite(f.level)) : 0;

    // Voice peaks: a fast follower rising clearly above a slow one marks a syllable onset.
    this.fastEnv += (level - this.fastEnv) * (1 - Math.exp(-dt / (level > this.fastEnv ? 0.03 : 0.12)));
    this.slowEnv += (level - this.slowEnv) * (1 - Math.exp(-dt / 0.4));
    this.sinceVoice += dt;
    if (f.phase === 'speaking') {
      const onset = this.fastEnv - this.slowEnv > 0.05 && this.fastEnv > 0.1 && this.sinceVoice > 0.17;
      const held = this.fastEnv > 0.22 && this.sinceVoice > 0.55;
      if (onset || held) {
        this.sinceVoice = 0;
        this.emit(false, 0.3 + this.fastEnv * 0.8, 1.7);
      }
    }
    if (f.phase === 'listening') {
      this.listenAcc += dt * (0.75 + env * 2.2);
      if (this.listenAcc >= 1) {
        this.listenAcc -= 1;
        this.emit(true, 0.25 + env * 0.7, 1.5);
      }
    } else this.listenAcc = 0.6;
    if (f.phase === 'idle') {
      this.beatClock += dt;
      if (this.beatClock >= 5.2) {
        this.beatClock = 0;
        this.sinceBeat = 0;
        this.emit(false, 0.42, 4.2);
      }
    } else this.beatClock = 3.4;
    this.sinceBeat += dt;
    this.arcA += m * 0.85 * dt;
    this.arcB -= m * 0.5 * dt;

    const bright = p.bright;
    const Rmax = S * 0.43;
    const beat = PulseCore.beat(this.sinceBeat) * wi;
    const rc = S * 0.034 * (1 + m * (beat * 0.22 + ws * env * 0.55 + wl * env * 0.2));
    const lw = Math.max(0.7, S / 480);

    // Quiet frame: two hairline guide circles.
    ctx.strokeStyle = p.sAccent;
    ctx.lineWidth = lw * 0.7;
    ctx.globalAlpha = bright ? 0.13 : 0.1;
    ctx.beginPath();
    ctx.arc(cx, cy, S * 0.24, 0, TAU);
    ctx.moveTo(cx + Rmax, cy);
    ctx.arc(cx, cy, Rmax, 0, TAU);
    ctx.stroke();

    // Ripples.
    for (let i = 0; i < RIPPLES; i++) {
      if (!this.alive[i]) continue;
      this.age[i] += dt * (0.4 + 0.6 * m);
      const u = this.age[i] / this.life[i];
      if (u >= 1) {
        this.alive[i] = 0;
        continue;
      }
      let r: number;
      let a: number;
      if (this.inward[i]) {
        // Converging: starts at the rim, speeds up towards the core, fades just before it.
        const e = u * u * (3 - 2 * u);
        r = Rmax - (Rmax - rc * 2.2) * e;
        a = this.str[i] * Math.sin(Math.PI * u) ** 1.2 * (1 - u * 0.4);
      } else {
        const e = 1 - (1 - u) ** 3;
        r = rc * 1.4 + (Rmax - rc * 1.4) * e;
        a = this.str[i] * (1 - u) ** 1.7 * smoothstep(0, 0.06, u);
      }
      a *= bright ? 1.15 : 1;
      if (a < 0.004) continue;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TAU);
      ctx.strokeStyle = p.sAccent;
      ctx.lineWidth = lw * (5 + 5 * this.str[i]);
      ctx.globalAlpha = Math.min(1, a * 0.2);
      ctx.stroke();
      ctx.strokeStyle = p.ramp[3];
      ctx.lineWidth = lw * (0.9 + this.str[i] * 0.8);
      ctx.globalAlpha = Math.min(1, a * 0.85);
      ctx.stroke();
    }

    // Thinking: two arcs orbit slowly in opposite directions, each with a fading tail.
    if (wt > 0.01) {
      for (let k = 0; k < 2; k++) {
        const head = k === 0 ? this.arcA : this.arcB;
        const dir = k === 0 ? -1 : 1;
        const len = k === 0 ? 1.5 : 1.0;
        const r = k === 0 ? S * 0.33 : S * 0.24;
        const SEG = 12;
        ctx.strokeStyle = k === 0 ? p.ramp[3] : p.sAccent;
        ctx.lineWidth = lw * (k === 0 ? 1.4 : 1.1);
        for (let s = 0; s < SEG; s++) {
          const a0 = head + dir * (len * s) / SEG;
          const a1 = head + dir * (len * (s + 1)) / SEG;
          ctx.globalAlpha = wt * 0.8 * (1 - s / SEG) ** 1.6;
          ctx.beginPath();
          if (dir < 0) ctx.arc(cx, cy, r, a1, a0);
          else ctx.arc(cx, cy, r, a0, a1);
          ctx.stroke();
        }
        glow(ctx, p.gHot, p.sHot, cx + Math.cos(head) * r, cy + Math.sin(head) * r, S * 0.04, wt * 0.7);
      }
    }

    // The core: deep halo, accent bloom, small hot centre.
    const lift = d.flash * (beat * 0.35 + ws * env * 0.5 + wl * env * 0.25);
    glow(ctx, p.gDeep, p.sDeep, cx, cy, S * 0.46, 0.45);
    glow(ctx, p.gAccent, p.sAccent, cx, cy, S * 0.2 * (1 + ws * env * 0.4 * m), (bright ? 0.32 : 0.22) + lift * 0.4 + wt * 0.05);
    glow(ctx, p.gCore, p.sCore, cx, cy, rc * 2.6, (bright ? 0.9 : 0.6) + lift * 0.3);
    ctx.globalAlpha = bright ? 0.95 : 0.7;
    ctx.fillStyle = p.sCore;
    ctx.beginPath();
    ctx.arc(cx, cy, rc * 0.55, 0, TAU);
    ctx.fill();
  }
}

// ---------------------------------------------------------------------------------------------
// 3. Plasma
// ---------------------------------------------------------------------------------------------

const PL_LAYERS = 6;
const PL_POINTS = 120;
const PL_HARM = [2, 3, 4, 5, 7];
const NH = PL_HARM.length;

class PlasmaCore extends CoreBase {
  private readonly sinK = new Float32Array(NH * PL_POINTS);
  private readonly cosK = new Float32Array(NH * PL_POINTS);
  private readonly cosT = new Float32Array(PL_POINTS);
  private readonly sinT = new Float32Array(PL_POINTS);
  private readonly phase = new Float64Array(PL_LAYERS * NH);
  private readonly speed = new Float32Array(PL_LAYERS * NH);
  private readonly cphi = new Float32Array(NH);
  private readonly sphi = new Float32Array(NH);
  private readonly amp = new Float32Array(NH);
  private readonly xs = new Float32Array(PL_POINTS);
  private readonly ys = new Float32Array(PL_POINTS);
  private grad: CanvasGradient | null = null;
  private clock = 0;
  private spin = 0;

  constructor(ctx: CanvasRenderingContext2D) {
    super(ctx);
    for (let j = 0; j < PL_POINTS; j++) {
      const th = (j / PL_POINTS) * TAU;
      this.cosT[j] = Math.cos(th);
      this.sinT[j] = Math.sin(th);
      for (let h = 0; h < NH; h++) {
        this.sinK[h * PL_POINTS + j] = Math.sin(PL_HARM[h] * th);
        this.cosK[h * PL_POINTS + j] = Math.cos(PL_HARM[h] * th);
      }
    }
    const r = rng(31);
    for (let i = 0; i < PL_LAYERS * NH; i++) {
      this.phase[i] = r() * TAU;
      this.speed[i] = (0.35 + r() * 0.65) * (r() < 0.5 ? -1 : 1);
    }
  }

  protected onResize() {
    this.grad = null;
  }
  protected onPalette() {
    this.grad = null;
  }

  private gradient(): CanvasGradient {
    if (this.grad) return this.grad;
    const { ctx, pal: p, cx, cy, S } = this;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, S * 0.4);
    g.addColorStop(0, css(p.core, 0.9));
    g.addColorStop(0.14, css(p.hot, 0.6));
    g.addColorStop(0.4, css(p.accent, 0.5));
    g.addColorStop(0.72, css(p.deep, 0.45));
    g.addColorStop(1, css(p.deep, 0));
    this.grad = g;
    return g;
  }

  protected render() {
    const { ctx, drive: d, pal: p, cx, cy, S } = this;
    const [wi, wl, wt, ws] = d.w;
    const dt = d.dt;
    const env = d.env;
    const m = d.m;
    const bright = p.bright;

    // How fast the surface churns, and how far it bends.
    const churn = m * (0.12 * wi + 0.3 * wl + 1.05 * wt + (0.35 + env * 0.9) * ws);
    this.clock += churn * dt;
    this.spin += m * (0.03 + 0.12 * wt) * dt;
    const bend = m * (0.022 * wi + (0.035 + env * 0.08) * wl + 0.085 * wt + (0.03 + env * 0.15) * ws);
    const voiceHigh = m * env * (ws * 0.11 + wl * 0.04);
    const swell = 1 + m * (ws * env * 0.07 + wl * env * 0.03 + wt * 0.02);
    for (let i = 0; i < NH * PL_LAYERS; i++) this.phase[i] += this.speed[i] * churn * dt * (1 + (i % NH) * 0.25);

    // The halo the plasma sits in.
    glow(ctx, p.gDeep, p.sDeep, cx, cy, S * 0.47, 0.5);
    glow(ctx, p.gAccent, p.sAccent, cx, cy, S * 0.42, (bright ? 0.24 : 0.16) + d.flash * env * (ws * 0.12 + wl * 0.06));

    const grad = this.gradient();
    const lw = Math.max(0.6, S / 520);
    const base = S * 0.27 * swell;
    for (let L = 0; L < PL_LAYERS; L++) {
      const t = L / (PL_LAYERS - 1); // 0 outer .. 1 inner
      const rl = base * (1 - t * 0.55);
      for (let h = 0; h < NH; h++) {
        const ph = this.phase[L * NH + h] + this.spin * (L % 2 ? 1 : -1);
        this.cphi[h] = Math.cos(ph);
        this.sphi[h] = Math.sin(ph);
        const k = PL_HARM[h];
        this.amp[h] = (bend / Math.pow(k, 0.7)) * (1 + t * 0.3) + (k >= 5 ? voiceHigh : 0);
      }
      for (let j = 0; j < PL_POINTS; j++) {
        let s = 0;
        for (let h = 0; h < NH; h++) {
          const o = h * PL_POINTS + j;
          s += this.amp[h] * (this.sinK[o] * this.cphi[h] + this.cosK[o] * this.sphi[h]);
        }
        const r = rl * (1 + s);
        this.xs[j] = cx + this.cosT[j] * r;
        this.ys[j] = cy + this.sinT[j] * r;
      }
      // Smooth closed curve through the points (quadratic through midpoints).
      ctx.beginPath();
      ctx.moveTo((this.xs[PL_POINTS - 1] + this.xs[0]) / 2, (this.ys[PL_POINTS - 1] + this.ys[0]) / 2);
      for (let j = 0; j < PL_POINTS; j++) {
        const n = j + 1 === PL_POINTS ? 0 : j + 1;
        ctx.quadraticCurveTo(this.xs[j], this.ys[j], (this.xs[j] + this.xs[n]) / 2, (this.ys[j] + this.ys[n]) / 2);
      }
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.globalAlpha = (bright ? 0.13 : 0.075) + d.flash * env * ws * 0.04;
      ctx.fill();
      // The contained edge: a thin line on each shell, stronger on the outside.
      ctx.strokeStyle = t > 0.5 ? p.ramp[bright ? 4 : 2] : p.sAccent;
      ctx.lineWidth = lw * (t > 0.5 ? 0.8 : 1.1);
      ctx.globalAlpha = (0.12 + 0.34 * (1 - t)) * (bright ? 1.2 : 1) * (1 + d.flash * env * ws * 0.6);
      ctx.stroke();
      if (L === 0) {
        ctx.lineWidth = lw * 7;
        ctx.strokeStyle = p.sAccent;
        ctx.globalAlpha = 0.05 + d.flash * env * ws * 0.05;
        ctx.stroke();
      }
    }
    glow(ctx, p.gCore, p.sCore, cx, cy, S * 0.09 * swell, (bright ? 0.5 : 0.22) + d.flash * env * ws * 0.2);
  }
}

// ---------------------------------------------------------------------------------------------
// 4. Lattice
// ---------------------------------------------------------------------------------------------

const LAT_N = 760;
const LAT_BUCKETS = 8;

class LatticeCore extends CoreBase {
  private readonly ux = new Float32Array(LAT_N);
  private readonly uy = new Float32Array(LAT_N);
  private readonly uz = new Float32Array(LAT_N);
  private readonly px = new Float32Array(LAT_N);
  private readonly py = new Float32Array(LAT_N);
  private readonly pr = new Float32Array(LAT_N);
  private readonly bucket = new Uint8Array(LAT_N);
  private readonly heat = new Float32Array(LAT_N);
  private yaw = 0;
  private ripple = 0;
  private scan = 0;
  private pulse = 0;
  private wobble = 0;
  private dotColour(b: number) {
    return b < 3 ? this.pal.sAccent : this.pal.ramp[Math.min(7, b - 1)];
  }

  constructor(ctx: CanvasRenderingContext2D) {
    super(ctx);
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < LAT_N; i++) {
      const y = 1 - (2 * (i + 0.5)) / LAT_N;
      const r = Math.sqrt(1 - y * y);
      const th = golden * i;
      this.ux[i] = Math.cos(th) * r;
      this.uy[i] = y;
      this.uz[i] = Math.sin(th) * r;
    }
  }

  protected render() {
    const { ctx, drive: d, pal: p, cx, cy, S } = this;
    const [wi, wl, wt, ws] = d.w;
    const dt = d.dt;
    const env = d.env;
    const m = d.m;
    const bright = p.bright;

    this.yaw += m * (0.09 * wi + 0.12 * wl + 0.42 * wt + 0.16 * ws) * dt;
    this.ripple += m * (0.55 + env * 0.7) * dt;
    this.scan += m * 0.75 * dt;
    this.pulse += m * (0.6 + env * 0.8) * dt;
    this.wobble += dt * 0.21;
    const tilt = 0.38 + 0.06 * Math.sin(this.wobble) * m;
    const cyw = Math.cos(this.yaw);
    const syw = Math.sin(this.yaw);
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);
    const R = S * 0.31 * (1 + ws * env * m * 0.025);
    // Listening band: a ring travelling from the face of the sphere out to its edge.
    const band = ((this.ripple % 1.6) / 1.6) * 1.75;
    const bandGain = wl * (0.5 + env * 0.8);
    const bandZ = Math.cos(band);
    // 0.3 rad wide on the surface, whatever its latitude
    const bandW = Math.max(0.06, 0.3 * Math.sin(band));
    const bandFade = 1 - smoothstep(1.15, 1.75, band);
    // Thinking scan: one latitude, in the sphere's own frame, sweeping up and down.
    const scanY = Math.sin(this.scan) * 0.92;
    const pulseGain = ws * env;
    const r0 = Math.max(0.75, S * 0.0034);

    for (let i = 0; i < LAT_N; i++) {
      const x0 = this.ux[i];
      const y0 = this.uy[i];
      const z0 = this.uz[i];
      const x1 = x0 * cyw + z0 * syw;
      const z1 = -x0 * syw + z0 * cyw;
      const y2 = y0 * ct - z1 * st;
      const z2 = y0 * st + z1 * ct;
      // Effects, each 0..1.
      // Distance to the band measured along the surface; a compact bump instead of exp().
      const db = (z2 - bandZ) / bandW;
      const db2 = db * db;
      const bandHit = db2 < 1 ? (1 - db2) * (1 - db2) * bandFade : 0;
      const ds = (y0 - scanY) / 0.15;
      const ds2 = ds * ds;
      const scanHit = ds2 < 1 ? (1 - ds2) * (1 - ds2) : 0;
      const field = 0.5 + 0.5 * Math.sin(2.6 * x0 + this.pulse * 1.7) * Math.sin(2.2 * y0 - this.pulse * 1.1 + z0 * 1.5);
      const push = 1 + m * (bandHit * bandGain * 0.07 + pulseGain * field * 0.09);
      const persp = 3.6 / (3.6 - z2 * push);
      this.px[i] = cx + x1 * push * R * persp;
      this.py[i] = cy - y2 * push * R * persp;
      const depth = (z2 + 1) / 2;
      this.pr[i] = r0 * (0.5 + 0.9 * depth) * (1 + m * (pulseGain * field * 0.9 + bandHit * bandGain * 0.5) + wt * scanHit * 0.4);
      let heat = 0.05 + 0.6 * depth * depth;
      heat += bandHit * bandGain * (0.45 + 0.4 * d.flash) * (0.4 + 0.6 * depth);
      heat += wt * scanHit * 0.75 * (0.3 + 0.7 * depth);
      heat += pulseGain * field * 0.6 * d.flash * depth;
      heat *= bright ? 1.15 : 1;
      this.heat[i] = heat;
      const b = Math.floor(clamp01(heat) * (LAT_BUCKETS - 0.001));
      this.bucket[i] = b;
    }

    glow(ctx, p.gDeep, p.sDeep, cx, cy, S * 0.47, 0.45);
    glow(ctx, p.gAccent, p.sAccent, cx, cy, S * 0.3, (bright ? 0.18 : 0.1) + wt * 0.03 + d.flash * pulseGain * 0.12);

    const rectBelow = 1.6 / this.dpr;
    for (let b = 0; b < LAT_BUCKETS; b++) {
      const t = (b + 0.5) / LAT_BUCKETS;
      ctx.globalAlpha = 0.12 + 0.88 * t;
      ctx.fillStyle = this.dotColour(b);
      const dim = b < 2;
      ctx.beginPath();
      for (let i = 0; i < LAT_N; i++) {
        if (this.bucket[i] !== b) continue;
        const r = this.pr[i];
        // Dim back dots and tiny dots read as round anyway, and a rect costs about half an arc.
        if (dim || r < rectBelow) ctx.rect(this.px[i] - r, this.py[i] - r, r * 2, r * 2);
        else {
          ctx.moveTo(this.px[i] + r, this.py[i]);
          ctx.arc(this.px[i], this.py[i], r, 0, TAU);
        }
      }
      ctx.fill();
    }
    // The hottest dots get a small halo.
    for (let i = 0; i < LAT_N; i++) {
      if (this.heat[i] < 0.78) continue;
      glow(ctx, p.gHot, p.sHot, this.px[i], this.py[i], this.pr[i] * 5, (this.heat[i] - 0.7) * 0.5);
    }
    glow(ctx, p.gCore, p.sCore, cx, cy, S * 0.08, (bright ? 0.35 : 0.16) + d.flash * pulseGain * 0.2);
  }
}

// ---------------------------------------------------------------------------------------------

export const CORES: VisualSpec[] = [
  {
    id: 'wire',
    label: 'Wire sphere',
    hint: 'A turning wireframe sphere that tilts towards you when you talk and swells with the voice when Ultron answers.',
    create: (ctx) => new WireCore(ctx),
  },
  {
    id: 'pulse',
    label: 'Pulse rings',
    hint: 'A small bright core that sends rings out on each spoken word and draws them in while you talk.',
    create: (ctx) => new PulseCore(ctx),
  },
  {
    id: 'plasma',
    label: 'Plasma',
    hint: 'Layered soft shells of light that bend with the voice and churn while Ultron thinks.',
    create: (ctx) => new PlasmaCore(ctx),
  },
  {
    id: 'lattice',
    label: 'Lattice',
    hint: 'A turning sphere of points that ripples while you talk, scans while Ultron thinks and pulses as it speaks.',
    create: (ctx) => new LatticeCore(ctx),
  },
];
