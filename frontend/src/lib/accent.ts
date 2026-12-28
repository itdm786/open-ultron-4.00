/**
 * The user's accent colour, made safe to use on Ultron's black HUD.
 *
 * Any colour can be picked. It is moved in OKLCH (perceptual lightness, chroma, hue) so that
 * it always reads on black: lightness is kept between 0.60 and 0.86, which in OKLCH means a
 * contrast of at least about 4.6:1 against #000 whatever the hue, and chroma is clamped to the
 * sRGB gamut so the colour never clips. The hue the user chose is kept exactly.
 */

export type RGB = readonly [number, number, number];

export const ACCENT_L_MIN = 0.6;
export const ACCENT_L_MAX = 0.86;

export function parseHex(hex: string): RGB | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function toHex([r, g, b]: RGB): string {
  return '#' + [r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
}

const toLin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function rgbToOklch([r, g, b]: RGB): [number, number, number] {
  const [lr, lg, lb] = [r / 255, g / 255, b / 255].map(toLin);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const C = Math.hypot(A, B);
  const H = ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
  return [L, C, H];
}

/** OKLCH to linear sRGB; components may fall outside 0..1 when out of gamut. */
function oklchToLinear(L: number, C: number, H: number): [number, number, number] {
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const inGamut = (v: number[]) => v.every((c) => c >= -1e-4 && c <= 1 + 1e-4);

/** OKLCH to sRGB 0-255, lowering chroma (never hue or lightness) until it fits the gamut. */
export function oklchToRgb(L: number, C: number, H: number): RGB {
  let lo = 0;
  let hi = C;
  let lin = oklchToLinear(L, C, H);
  if (!inGamut(lin)) {
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToLinear(L, mid, H))) lo = mid;
      else hi = mid;
    }
    lin = oklchToLinear(L, lo, H);
  }
  return lin.map((c) => toSrgb(Math.min(1, Math.max(0, c))) * 255) as unknown as RGB;
}

export function luminance([r, g, b]: RGB): number {
  const [lr, lg, lb] = [r / 255, g / 255, b / 255].map(toLin);
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

export function contrast(a: RGB, b: RGB): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

export type AccentPalette = {
  /** the accent as used on screen */
  hex: string;
  rgb: RGB;
  /** a darker shade of the same hue (pressed states, the deep end of the orb) */
  deep: RGB;
  /** a lighter, softer shade of the same hue (the hot centre of the orb) */
  hot: RGB;
  /** the accent for small text on the HUD's dark glass: same hue, lightness at least 0.70 (about 6:1 on #0f0f0f) */
  text: string;
  /** black or white, whichever reads better on the accent */
  onAccent: string;
  /** contrast of the accent against black */
  onBlack: number;
  /** true when the picked colour had to be moved to stay readable */
  adjusted: boolean;
};

export function accentPalette(input: string): AccentPalette {
  const picked = parseHex(input) ?? ([232, 36, 61] as RGB);
  const [L0, C0, H] = rgbToOklch(picked);
  const L = Math.min(ACCENT_L_MAX, Math.max(ACCENT_L_MIN, L0));
  const rgb = oklchToRgb(L, C0, H);
  const hex = toHex(rgb);
  const deep = oklchToRgb(L * 0.55, C0 * 0.85, H);
  const hot = oklchToRgb(Math.min(0.92, L + 0.16), C0 * 0.6, H);
  const black: RGB = [0, 0, 0];
  const white: RGB = [255, 255, 255];
  const text = toHex(oklchToRgb(Math.max(0.7, L), C0, H));
  return {
    hex,
    rgb,
    deep,
    hot,
    text,
    onAccent: contrast(rgb, black) >= contrast(rgb, white) ? '#000000' : '#ffffff',
    onBlack: contrast(rgb, black),
    adjusted: hex.toLowerCase() !== toHex(picked).toLowerCase(),
  };
}

/** Is this hue close enough to Ultron's red that the orb should keep its own red ramp? */
export function isRedHue(hex: string): boolean {
  const rgb = parseHex(hex);
  if (!rgb) return true;
  const [, C, H] = rgbToOklch(rgb);
  return C > 0.06 && (H < 40 || H > 340);
}
