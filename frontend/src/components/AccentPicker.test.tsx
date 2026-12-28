import { isValidElement } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { accentPalette } from '../lib/accent';
import { AccentPicker, CHANNEL_ERROR, HEX_ERROR, readChannel, readHex } from './AccentPicker';

// The frontend has no DOM test environment (no jsdom or @testing-library), so these tests render the
// picker once on the server and then call the real event handlers from the rendered element tree with
// minimal fake events. onChange is called synchronously by every commit path, which is what is checked.

const PRESETS = [
  { id: 'crimson', label: 'Crimson', hex: '#e8243d' },
  { id: 'teal', label: 'Teal', hex: '#2dd4bf' },
  { id: 'sky', label: 'Sky', hex: '#38bdf8' },
];

type Props = Record<string, unknown> & { children?: ReactNode };

/** Render the picker and return its element tree, with hooks running inside a real render. */
function mount(value: string) {
  const onChange = vi.fn();
  let tree: ReactElement | null = null;
  function Harness() {
    tree = AccentPicker({ value, onChange, presets: PRESETS }) as ReactElement;
    return tree;
  }
  const html = renderToStaticMarkup(<Harness />);
  const find = (match: (p: Props) => boolean): Props => {
    const walk = (node: ReactNode): Props | null => {
      if (Array.isArray(node)) {
        for (const n of node) {
          const hit = walk(n);
          if (hit) return hit;
        }
        return null;
      }
      if (!isValidElement(node)) return null;
      const p = node.props as Props;
      if (match(p)) return p;
      return walk(p.children);
    };
    const hit = walk(tree);
    if (!hit) throw new Error('element not found');
    return hit;
  };
  return { html, onChange, find };
}

const input = (value: string) => ({ currentTarget: { value } });
const enter = (value: string) => ({ key: 'Enter', preventDefault: vi.fn(), stopPropagation: vi.fn(), currentTarget: { value } });

describe('AccentPicker', () => {
  it('commits a typed hex on Enter, with or without #', () => {
    const { find, onChange } = mount('#e8243d');
    const hex = find((p) => p['data-ap-field'] === 'hex') as unknown as { onKeyDown: (e: unknown) => void };
    hex.onKeyDown(enter('00ff88'));
    expect(onChange).toHaveBeenCalledWith('#00ff88');
    hex.onKeyDown(enter('#ABC'));
    expect(onChange).toHaveBeenLastCalledWith('#aabbcc');
  });

  it('commits a typed hex on blur', () => {
    const { find, onChange } = mount('#e8243d');
    const hex = find((p) => p['data-ap-field'] === 'hex') as unknown as { onBlur: (e: unknown) => void };
    hex.onBlur(input('123456'));
    expect(onChange).toHaveBeenCalledWith('#123456');
  });

  it('commits R, G and B channels on Enter and blur', () => {
    const { find, onChange } = mount('#e8243d'); // 232, 36, 61
    const field = (f: string) => find((p) => p['data-ap-field'] === f) as unknown as {
      onKeyDown: (e: unknown) => void;
      onBlur: (e: unknown) => void;
    };
    field('r').onKeyDown(enter('0'));
    expect(onChange).toHaveBeenLastCalledWith('#00243d');
    field('g').onBlur(input('255'));
    expect(onChange).toHaveBeenLastCalledWith('#e8ff3d');
    field('b').onKeyDown(enter('16'));
    expect(onChange).toHaveBeenLastCalledWith('#e82410');
  });

  it('rejects invalid input without changing the colour', () => {
    const { find, onChange } = mount('#e8243d');
    const field = (f: string) => find((p) => p['data-ap-field'] === f) as unknown as {
      onKeyDown: (e: unknown) => void;
      onBlur: (e: unknown) => void;
    };
    field('hex').onKeyDown(enter('zz12'));
    field('hex').onBlur(input('#12345'));
    field('r').onKeyDown(enter('256'));
    field('g').onBlur(input('-1'));
    field('b').onKeyDown(enter('1.5'));
    field('b').onKeyDown(enter(''));
    expect(onChange).not.toHaveBeenCalled();

    expect(readHex('zz12')).toBeNull();
    expect(readHex('#E8243D')).toBe('#e8243d');
    expect(readChannel('256')).toBeNull();
    expect(readChannel(' 7 ')).toBe(7);
    expect(HEX_ERROR).toMatch(/hex/i);
    expect(CHANNEL_ERROR).toMatch(/0 to 255/);
  });

  it('labels the fields and reserves a polite error line', () => {
    const { html } = mount('#e8243d');
    expect(html).toMatch(/<label[^>]*for="([^"]+)-hex"[^>]*>Hex<\/label>/);
    expect(html).toContain('aria-label="Red"');
    expect(html).toContain('aria-label="Green"');
    expect(html).toContain('aria-label="Blue"');
    expect(html).toMatch(/type="number"[^>]*min="0"[^>]*max="255"/);
    expect(html).toMatch(/class="ap-error"[^>]*aria-live="polite"/);
  });

  it('calls onChange with the preset hex when a swatch is clicked', () => {
    const { find, onChange, html } = mount('#e8243d');
    const teal = find((p) => p['data-ap-preset'] === 'teal') as unknown as { onClick: () => void };
    teal.onClick();
    expect(onChange).toHaveBeenCalledWith('#2dd4bf');
    // radio semantics: the current colour's swatch is checked and is the only tab stop
    expect(html).toContain('role="radiogroup"');
    expect(html).toMatch(/aria-checked="true"[^>]*aria-label="Crimson"[^>]*tabindex="0"/);
    expect(html).toMatch(/aria-checked="false"[^>]*aria-label="Teal"[^>]*tabindex="-1"/);
  });

  it('moves and selects with arrow keys in the swatch row', () => {
    const { find, onChange } = mount('#e8243d');
    const crimson = find((p) => p['data-ap-preset'] === 'crimson') as unknown as { onKeyDown: (e: unknown) => void };
    crimson.onKeyDown({ key: 'ArrowLeft', preventDefault: vi.fn() });
    expect(onChange).toHaveBeenLastCalledWith('#38bdf8');
    crimson.onKeyDown({ key: 'ArrowRight', preventDefault: vi.fn() });
    expect(onChange).toHaveBeenLastCalledWith('#2dd4bf');
  });

  it('shows the adjusted note for a colour too dark for black', () => {
    const dark = mount('#101010');
    expect(accentPalette('#101010').adjusted).toBe(true);
    expect(dark.html).toMatch(/role="status"[^>]*>Adjusted to stay readable on black</);
    expect(dark.html).toContain(`${accentPalette('#101010').onBlack.toFixed(1)}:1 on black`);
    expect(dark.html).toContain(accentPalette('#101010').hex);

    const fine = mount('#2dd4bf');
    expect(accentPalette('#2dd4bf').adjusted).toBe(false);
    expect(fine.html).not.toContain('Adjusted to stay readable');
    expect(fine.html).toMatch(/role="status"[^>]*><\/span>/); // the live region is there before it has text
  });

  it('resets to the first preset', () => {
    const { find, onChange } = mount('#123456');
    const reset = find((p) => 'data-ap-reset' in p) as unknown as { onClick: () => void };
    reset.onClick();
    expect(onChange).toHaveBeenCalledWith('#e8243d');
  });
});
