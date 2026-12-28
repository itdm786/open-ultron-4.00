import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOOKS } from './looks';
import type { VisualFrame, VisualPhase } from './types';

type Call = { name: string; args: unknown[] };

/** A minimal CanvasRenderingContext2D that records every call and property write. */
function fakeContext(width = 1440, height = 900) {
  const calls: Call[] = [];
  const record = (name: string) => (...args: unknown[]) => {
    calls.push({ name, args });
    return undefined;
  };
  const gradient = () => ({ addColorStop: record('addColorStop') });
  const ctx = {
    canvas: { width, height },
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    strokeStyle: '#000' as unknown,
    fillStyle: '#000' as unknown,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    setTransform: record('setTransform'),
    clearRect: record('clearRect'),
    save: record('save'),
    restore: record('restore'),
    translate: record('translate'),
    scale: record('scale'),
    rotate: record('rotate'),
    beginPath: record('beginPath'),
    closePath: record('closePath'),
    moveTo: record('moveTo'),
    lineTo: record('lineTo'),
    quadraticCurveTo: record('quadraticCurveTo'),
    bezierCurveTo: record('bezierCurveTo'),
    arc: record('arc'),
    stroke: record('stroke'),
    fill: record('fill'),
    fillRect: record('fillRect'),
    drawImage: record('drawImage'),
    createRadialGradient: (...args: unknown[]) => {
      calls.push({ name: 'createRadialGradient', args });
      return gradient();
    },
    createLinearGradient: (...args: unknown[]) => {
      calls.push({ name: 'createLinearGradient', args });
      return gradient();
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, raw: ctx, calls };
}

const PHASES: VisualPhase[] = ['idle', 'listening', 'thinking', 'speaking'];
const SIZES: [number, number][] = [[1440, 900], [390, 844]];

function frame(t: number, phase: VisualPhase, over: Partial<VisualFrame> = {}): VisualFrame {
  return {
    t,
    dt: 1 / 60,
    phase,
    level: phase === 'listening' || phase === 'speaking' ? 0.5 + 0.5 * Math.sin(t * 9) : 0,
    accent: [232, 36, 61],
    deep: [110, 12, 28],
    hot: [255, 140, 150],
    tone: 'deep',
    reduced: false,
    ...over,
  };
}

/** every numeric argument of every drawing call must be finite */
function badCalls(calls: Call[]) {
  return calls.filter((c) => c.args.some((a) => typeof a === 'number' && !Number.isFinite(a)));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('LOOKS', () => {
  it('exports the four looks in order, each with a label and a one-sentence hint', () => {
    expect(LOOKS.map((l) => l.id)).toEqual(['iris', 'waveform', 'constellation', 'halo']);
    expect(LOOKS.map((l) => l.label)).toEqual(['Iris', 'Waveform', 'Constellation', 'Halo']);
    for (const l of LOOKS) {
      expect(l.hint.length).toBeGreaterThan(20);
      expect(l.hint).not.toContain('!');
      expect(l.hint.trim().endsWith('.')).toBe(true);
      expect(typeof l.create).toBe('function');
    }
  });

  for (const spec of LOOKS) {
    describe(spec.id, () => {
      for (const [w, h] of SIZES) {
        it(`draws every phase at ${w}x${h} without throwing or NaN coordinates`, () => {
          const { ctx, calls } = fakeContext(w * 1.5, h * 1.5);
          const v = spec.create(ctx);
          v.resize(w, h, 1.5);
          expect(calls.some((c) => c.name === 'setTransform' && c.args[0] === 1.5 && c.args[3] === 1.5)).toBe(true);
          let t = 0;
          for (const phase of PHASES) {
            for (let i = 0; i < 90; i++) {
              t += 1 / 60;
              v.draw(frame(t, phase));
            }
          }
          // a hard switch through every phase pair, reduced motion and bright tone
          for (let i = 0; i < 120; i++) {
            t += 1 / 60;
            v.draw(frame(t, PHASES[i % 4], { reduced: i > 60, tone: i % 2 ? 'bright' : 'deep' }));
          }
          expect(calls.filter((c) => c.name === 'stroke' || c.name === 'fillRect').length).toBeGreaterThan(0);
          expect(badCalls(calls)).toEqual([]);
        });
      }

      it('survives odd frames: zero and huge dt, out-of-range level, clock jumps', () => {
        const { ctx, calls, raw } = fakeContext();
        const v = spec.create(ctx);
        v.resize(1440, 900, 1);
        v.draw(frame(0, 'idle', { dt: 0 }));
        v.draw(frame(1, 'speaking', { dt: 5, level: 7 }));
        v.draw(frame(0.5, 'listening', { level: -3 }));
        v.draw(frame(100000, 'thinking', { level: Number.NaN }));
        v.draw(frame(100000.02, 'speaking', { dt: Number.NaN }));
        expect(badCalls(calls)).toEqual([]);
        expect(raw.globalAlpha).toBeGreaterThanOrEqual(0);
        expect(raw.globalAlpha).toBeLessThanOrEqual(1);
        expect(raw.globalCompositeOperation).toBe('source-over');
      });

      it('uses glow sprites when an offscreen canvas exists, and dispose stops drawing', () => {
        class FakeOffscreen {
          width: number;
          height: number;
          constructor(w: number, h: number) {
            this.width = w;
            this.height = h;
          }
          getContext() {
            return fakeContext(this.width, this.height).ctx;
          }
        }
        vi.stubGlobal('OffscreenCanvas', FakeOffscreen);
        const { ctx, calls } = fakeContext();
        const v = spec.create(ctx);
        v.resize(1440, 900, 1);
        let t = 0;
        for (const phase of PHASES) {
          for (let i = 0; i < 30; i++) v.draw(frame((t += 1 / 60), phase));
        }
        expect(calls.some((c) => c.name === 'drawImage')).toBe(true);
        expect(badCalls(calls)).toEqual([]);
        v.dispose();
        const before = calls.length;
        v.draw(frame(t + 1, 'speaking'));
        expect(calls.length).toBe(before);
        expect(() => v.dispose()).not.toThrow();
      });

      it('resizes between desktop and phone without breaking', () => {
        const { ctx, calls } = fakeContext();
        const v = spec.create(ctx);
        v.resize(1440, 900, 1);
        v.draw(frame(0.1, 'speaking'));
        v.resize(390, 844, 3);
        v.draw(frame(0.2, 'speaking'));
        v.resize(0, 0, 0);
        v.draw(frame(0.3, 'thinking'));
        expect(badCalls(calls)).toEqual([]);
      });
    });
  }
});
