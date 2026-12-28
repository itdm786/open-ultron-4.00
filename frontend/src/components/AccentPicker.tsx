import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, SyntheticEvent } from 'react';
import { HexColorPicker } from 'react-colorful';
import { accentPalette, parseHex, toHex } from '../lib/accent';

/**
 * Accent colour picker for the Settings drawer.
 *
 * Tab order: preset swatches (one stop, arrows move) -> colour area -> hue -> Hex -> R -> G -> B -> Reset
 * -> recent colours. `onChange` always gets the colour the user picked; the preview shows what
 * accentPalette() turns it into on Ultron's black HUD.
 */

export type AccentPreset = { id: string; label: string; hex: string };

type Field = 'hex' | 'r' | 'g' | 'b';

const CHANNELS = [
  { key: 'r', short: 'R', name: 'Red' },
  { key: 'g', short: 'G', name: 'Green' },
  { key: 'b', short: 'B', name: 'Blue' },
] as const;

/** At most ~20 calls a second to the parent while the area or hue is dragged. */
const DRAG_INTERVAL_MS = 50;
/** How long a custom colour has to stay put before it joins "Recent". */
const RECENT_SETTLE_MS = 1200;
const RECENT_KEY = 'ultron.recentAccents';
const RECENT_MAX = 6;

export const HEX_ERROR = 'Use 6 hex digits, like e8243d';
export const CHANNEL_ERROR = 'Use a whole number from 0 to 255';

/** '#rrggbb' in lower case, or null. Accepts 3 or 6 digits, with or without '#'. */
export function readHex(text: string): string | null {
  const rgb = parseHex(text);
  return rgb ? toHex(rgb) : null;
}

/** A colour channel typed by the user, or null when it isn't a whole number from 0 to 255. */
export function readChannel(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,3}$/.test(t)) return null;
  const n = Number(t);
  return n <= 255 ? n : null;
}

const norm = (hex: string) => readHex(hex) ?? '#000000';

function loadRecent(): string[] {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(RECENT_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list)
      ? list.map((h) => (typeof h === 'string' ? readHex(h) : null)).filter((h): h is string => !!h).slice(0, RECENT_MAX)
      : [];
  } catch {
    return [];
  }
}

export function AccentPicker({
  value,
  onChange,
  presets,
}: {
  value: string;
  onChange: (hex: string) => void;
  presets: AccentPreset[];
}) {
  const uid = useId();
  const [local, setLocal] = useState(() => norm(value));
  const [drafts, setDrafts] = useState<Partial<Record<Field, string>>>({});
  const [error, setError] = useState<{ field: Field; msg: string } | null>(null);
  const [recent, setRecent] = useState<string[]>(loadRecent);

  const sent = useRef(norm(value));
  const touched = useRef(false);
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const swatchRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const cb = useRef(onChange);
  cb.current = onChange;

  // A new value from the parent (not the echo of one we sent) replaces whatever is on screen.
  useEffect(() => {
    const v = norm(value);
    if (v === sent.current) return;
    sent.current = v;
    setLocal(v);
    setDrafts({});
    setError(null);
  }, [value]);

  // Flush the last dragged colour if the drawer closes mid-drag.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      if (pending.current && pending.current !== sent.current) cb.current(pending.current);
    },
    [],
  );

  const isPreset = (hex: string) => presets.some((p) => norm(p.hex) === hex);

  // Remember custom colours once they have settled.
  useEffect(() => {
    if (!touched.current || isPreset(local)) return;
    const t = setTimeout(() => {
      setRecent((list) => {
        const next = [local, ...list.filter((h) => h !== local)].slice(0, RECENT_MAX);
        try {
          localStorage.setItem(RECENT_KEY, JSON.stringify(next));
        } catch {
          /* private mode or full storage: recent colours just don't persist */
        }
        return next;
      });
    }, RECENT_SETTLE_MS);
    return () => clearTimeout(t);
  }, [local]);

  const emit = (hex: string) => {
    touched.current = true;
    sent.current = hex;
    cb.current(hex);
  };

  /** Set the colour right away (presets, typed values, reset): no throttle. */
  const commit = (hex: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
    setLocal(hex);
    setDrafts({});
    setError(null);
    if (hex !== sent.current) emit(hex);
  };

  /** Dragging the area or hue: the screen follows every frame, the parent at most every 50 ms. */
  const drag = (raw: string) => {
    const hex = norm(raw);
    setLocal(hex);
    setDrafts({});
    setError(null);
    pending.current = hex;
    if (timer.current) return;
    emit(hex);
    pending.current = null;
    const tick = () => {
      if (pending.current && pending.current !== sent.current) {
        emit(pending.current);
        pending.current = null;
        timer.current = setTimeout(tick, DRAG_INTERVAL_MS);
      } else {
        timer.current = null;
      }
    };
    timer.current = setTimeout(tick, DRAG_INTERVAL_MS);
  };

  const rgb = parseHex(local) ?? ([0, 0, 0] as const);
  const palette = accentPalette(local);

  const fieldValue = (f: Field) =>
    drafts[f] ?? (f === 'hex' ? local.slice(1) : String(rgb[f === 'r' ? 0 : f === 'g' ? 1 : 2]));

  const tryCommit = (f: Field, text: string) => {
    if (f === 'hex') {
      const hex = readHex(text);
      if (!hex) return setError({ field: f, msg: HEX_ERROR });
      return commit(hex);
    }
    const n = readChannel(text);
    if (n === null) return setError({ field: f, msg: CHANNEL_ERROR });
    const next = [...rgb] as [number, number, number];
    next[f === 'r' ? 0 : f === 'g' ? 1 : 2] = n;
    commit(toHex(next));
  };

  const fieldProps = (f: Field) => ({
    'data-ap-field': f,
    id: `${uid}-${f}`,
    className: 'ap-input',
    value: fieldValue(f),
    autoComplete: 'off',
    spellCheck: false,
    'aria-invalid': error?.field === f ? true : undefined,
    'aria-describedby': error?.field === f ? `${uid}-err` : undefined,
    onChange: (e: SyntheticEvent<HTMLInputElement>) => {
      const text = e.currentTarget.value;
      setDrafts((d) => ({ ...d, [f]: text }));
      if (error?.field === f) setError(null);
    },
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        tryCommit(f, e.currentTarget.value);
      } else if (e.key === 'Escape' && (drafts[f] !== undefined || error)) {
        // Escape throws the typing away; it only reaches the drawer when there is nothing to undo.
        e.stopPropagation();
        setDrafts((d) => ({ ...d, [f]: undefined }));
        setError(null);
      }
    },
    onBlur: (e: SyntheticEvent<HTMLInputElement>) => {
      if (drafts[f] !== undefined || e.currentTarget.value !== fieldValue(f)) tryCommit(f, e.currentTarget.value);
    },
  });

  // Radio group: one tab stop, arrows move and select (APG radio group).
  const selected = presets.findIndex((p) => norm(p.hex) === local);
  const tabStop = selected >= 0 ? selected : 0;
  const onSwatchKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const n = presets.length;
    let j = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = (i + 1) % n;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i - 1 + n) % n;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = n - 1;
    if (j < 0) return;
    e.preventDefault();
    commit(norm(presets[j].hex));
    swatchRefs.current[j]?.focus();
  };

  const ratio = palette.onBlack.toFixed(1).replace(/\.0$/, '');

  return (
    <div className="ap">
      <style>{CSS}</style>

      <div className="ap-sec">
        <div className="ap-head" id={`${uid}-presets`}>
          Presets
        </div>
        <div className="ap-swatches" role="radiogroup" aria-labelledby={`${uid}-presets`}>
          {presets.map((p, i) => (
            <button
              key={p.id}
              ref={(el) => {
                swatchRefs.current[i] = el;
              }}
              type="button"
              role="radio"
              data-ap-preset={p.id}
              className="ap-swatch"
              aria-checked={i === selected}
              aria-label={p.label}
              title={p.label}
              tabIndex={i === tabStop ? 0 : -1}
              onClick={() => commit(norm(p.hex))}
              onKeyDown={(e) => onSwatchKey(e, i)}
            >
              <span className="ap-dot" style={{ background: norm(p.hex) }} aria-hidden="true" />
            </button>
          ))}
        </div>
      </div>

      <div className="ap-sec">
        <div className="ap-head">Custom colour</div>
        <div className="ap-area">
          <HexColorPicker color={local} onChange={drag} />
        </div>

        <div className="ap-fields">
          <div className="ap-field ap-field-hex">
            <label className="ap-label" htmlFor={`${uid}-hex`}>
              Hex
            </label>
            <div className="ap-hexwrap">
              <span className="ap-hash" aria-hidden="true">
                #
              </span>
              <input {...fieldProps('hex')} type="text" inputMode="text" autoCapitalize="off" maxLength={7} />
            </div>
          </div>
          {CHANNELS.map((c) => (
            <div className="ap-field" key={c.key}>
              <label className="ap-label" htmlFor={`${uid}-${c.key}`}>
                {c.short}
              </label>
              <input {...fieldProps(c.key)} aria-label={c.name} type="number" inputMode="numeric" min={0} max={255} step={1} />
            </div>
          ))}
        </div>
        <p className="ap-error" id={`${uid}-err`} aria-live="polite">
          {error?.msg ?? ''}
        </p>
      </div>

      <div className="ap-sec">
        <div className="ap-headrow">
          <div className="ap-head">On screen</div>
          <button
            type="button"
            className="ap-reset"
            data-ap-reset=""
            disabled={presets.length === 0}
            onClick={() => presets[0] && commit(norm(presets[0].hex))}
          >
            Reset
          </button>
        </div>
        <div className="ap-preview">
          <span className="ap-chip" style={{ background: palette.hex, color: palette.onAccent }}>
            Ultron
          </span>
          <div className="ap-meta">
            <span className="ap-metaline">
              <span className="ap-code">{palette.hex}</span>
              <span className="ap-sep" aria-hidden="true">
                ·
              </span>
              <span data-ap-ratio="">{ratio}:1 on black</span>
            </span>
            <span className="ap-note" role="status" data-ap-note="">
              {palette.adjusted ? 'Adjusted to stay readable on black' : ''}
            </span>
          </div>
        </div>
      </div>

      {recent.length > 0 && (
        <div className="ap-sec">
          <div className="ap-head" id={`${uid}-recent`}>
            Recent
          </div>
          <div className="ap-swatches" role="group" aria-labelledby={`${uid}-recent`}>
            {recent.map((h) => (
              <button
                key={h}
                type="button"
                className="ap-swatch"
                aria-label={`Use ${h}`}
                aria-pressed={h === local}
                title={h}
                onClick={() => commit(h)}
              >
                <span className="ap-dot" style={{ background: h }} aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const CSS = `
.ap{display:flex;flex-direction:column;gap:20px;width:100%;max-width:332px;color:var(--text,#f5f5f5);
  font-size:14px;line-height:1.4;-webkit-font-smoothing:antialiased}
.ap *{box-sizing:border-box}
.ap :focus-visible{outline:2px solid var(--text,#f5f5f5);outline-offset:2px}
.ap-sec{display:flex;flex-direction:column;gap:8px;min-width:0}
.ap-head,.ap-label{font-size:12px;font-weight:500;line-height:16px;color:var(--muted,#a6a6a6)}
.ap-headrow{display:flex;align-items:center;justify-content:space-between;min-height:16px}

.ap-swatches{display:flex;flex-wrap:wrap;gap:6px;margin:0 -2px}
.ap-swatch{position:relative;width:36px;height:36px;padding:0;border:2px solid transparent;border-radius:50%;
  background:none;cursor:pointer;transition:border-color .15s ease,transform .1s ease}
.ap-swatch::after{content:"";position:absolute;inset:-3px;border-radius:50%}
.ap-dot{position:absolute;inset:3px;border-radius:50%;box-shadow:inset 0 0 0 1px rgb(255 255 255/.14)}
@media (hover:hover) and (pointer:fine){.ap-swatch:hover{border-color:var(--hair-2,rgb(255 255 255/.18))}}
.ap-swatch:active{transform:scale(.96)}
.ap-swatch[aria-checked="true"],.ap-swatch[aria-pressed="true"]{border-color:#fff}

.ap-area .react-colorful{width:100%;height:auto;gap:12px;cursor:crosshair}
.ap-area .react-colorful__saturation{height:168px;flex:none;border:0;border-radius:10px;
  box-shadow:inset 0 0 0 1px var(--hair,rgb(255 255 255/.10))}
.ap-area .react-colorful__hue{height:24px;flex:none;border-radius:12px}
.ap-area .react-colorful__last-control{border-radius:12px}
.ap-area .react-colorful__interactive{border-radius:inherit}
.ap-area .react-colorful__interactive:focus-visible{outline:2px solid var(--text,#f5f5f5);outline-offset:2px}
.ap-area .react-colorful__pointer{width:20px;height:20px;border:2px solid #fff;
  box-shadow:0 0 0 1px #000,inset 0 0 0 1px #000;background:transparent}
.ap-area .react-colorful__hue-pointer{width:20px;height:20px}
.ap-area .react-colorful__interactive:focus .react-colorful__pointer{transform:translate(-50%,-50%)}
.ap-area .react-colorful__interactive:focus-visible .react-colorful__pointer{width:24px;height:24px}

.ap-fields{display:grid;grid-template-columns:minmax(0,1.55fr) repeat(3,minmax(0,1fr));gap:6px;margin-top:8px}
.ap-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.ap-input{width:100%;height:44px;padding:0 10px;border:1px solid var(--hair-2,rgb(255 255 255/.18));border-radius:10px;
  background:var(--surface,#0f0f0f);color:var(--text,#f5f5f5);font:inherit;font-size:16px;
  font-variant-numeric:tabular-nums;transition:border-color .15s ease;-moz-appearance:textfield;appearance:textfield}
.ap-input::-webkit-outer-spin-button,.ap-input::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}
@media (hover:hover) and (pointer:fine){.ap-input:hover{border-color:rgb(255 255 255/.32)}}
.ap-input:focus{border-color:rgb(255 255 255/.32)}
.ap-input[aria-invalid="true"]{border-color:rgb(255 255 255/.6)}
.ap-hexwrap{position:relative}
.ap-hash{position:absolute;left:11px;top:50%;transform:translateY(-50%);color:var(--faint,#7c7c7c);font-size:16px;pointer-events:none}
.ap-hexwrap .ap-input{padding-left:23px;text-transform:lowercase}
.ap-error{margin:-2px 0 -8px;min-height:16px;font-size:12px;line-height:16px;color:var(--text,#f5f5f5)}

.ap-reset{position:relative;margin:-14px -10px -14px 0;padding:14px 10px;border:0;border-radius:10px;background:none;
  color:var(--muted,#a6a6a6);font:inherit;font-size:13px;line-height:16px;cursor:pointer;transition:color .15s ease}
@media (hover:hover) and (pointer:fine){.ap-reset:hover{color:var(--text,#f5f5f5)}}
.ap-reset:active{transform:scale(.96)}
.ap-reset:disabled{opacity:.4;cursor:default}

.ap-preview{display:flex;align-items:center;gap:12px;padding:4px;border:1px solid var(--hair,rgb(255 255 255/.10));
  border-radius:14px;background:#000}
.ap-chip{flex:none;display:inline-flex;align-items:center;height:44px;padding:0 18px;border-radius:10px;
  font-size:14px;font-weight:600;line-height:1.4}
.ap-meta{display:flex;flex-direction:column;min-width:0;padding-right:8px}
.ap-metaline{font-size:13px;line-height:18px;color:var(--text,#f5f5f5);font-variant-numeric:tabular-nums;white-space:nowrap}
.ap-sep{margin:0 6px;color:var(--faint,#7c7c7c)}
.ap-code{color:var(--muted,#a6a6a6)}
.ap-note{font-size:12px;line-height:16px;color:var(--muted,#a6a6a6)}
.ap-note:not(:empty){margin-top:2px}
@media (prefers-reduced-motion:reduce){.ap-swatch,.ap-reset{transition:none}.ap-swatch:active,.ap-reset:active{transform:none}}
@media (forced-colors:active){.ap-swatch[aria-checked="true"],.ap-swatch[aria-pressed="true"]{border-color:Highlight}}
`;
