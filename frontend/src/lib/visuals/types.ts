/**
 * Shared contract for Ultron's visuals.
 *
 * A *core* draws inside the orb's ring (a square canvas). A *look* fills the whole stage behind
 * the HUD panels, like the humanoid hologram. Both get the same frame every animation tick and
 * draw with Canvas 2D on a transparent canvas.
 */

export type VisualPhase = 'idle' | 'listening' | 'thinking' | 'speaking';
export type RGB = readonly [number, number, number];

export interface VisualFrame {
  /** seconds since the page loaded */
  t: number;
  /** seconds since the previous frame, clamped to 0..0.1 */
  dt: number;
  phase: VisualPhase;
  /** 0..1, already smoothed: the mic while listening, Ultron's voice while speaking, 0 otherwise */
  level: number;
  /** the user's accent (already moved to read on black) and two shades of the same hue */
  accent: RGB;
  deep: RGB;
  hot: RGB;
  /** 'deep' = the dark crimson default; 'bright' = the older, lighter and hotter look */
  tone: 'deep' | 'bright';
  /** prefers-reduced-motion: move about a third as much, no flashing */
  reduced: boolean;
}

export interface Visual {
  /** css size of the canvas and the device pixel ratio already applied to its backing store */
  resize(width: number, height: number, dpr: number): void;
  draw(frame: VisualFrame): void;
  dispose(): void;
}

export interface VisualSpec {
  id: string;
  label: string;
  /** one sentence for the settings tooltip */
  hint: string;
  create(ctx: CanvasRenderingContext2D): Visual;
}
