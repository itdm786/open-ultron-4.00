/**
 * The HUD's sidebars: which panels exist, where each one sits (left, right, top,
 * bottom or off), the panels that fetch their own data, the wordmark, and the
 * Settings section that arranges them.
 */
import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import { ArrowUp, ChevronDown } from 'lucide-react';
import { authHeaders } from '../lib/api';
import { hub } from '../lib/phone';

export type DockSide = 'left' | 'right' | 'top' | 'bottom' | 'off';
export type WidgetId =
  | 'transcript' | 'system' | 'now' | 'test' | 'bounty'
  | 'project' | 'machine' | 'clock' | 'reminders' | 'calendar' | 'weather' | 'apps' | 'notes' | 'scratch';

/** Every panel the sidebars can hold, in the order Settings lists them. */
export const WIDGETS: ReadonlyArray<{ id: WidgetId; label: string; hint: string }> = [
  { id: 'transcript', label: 'Transcript', hint: 'What you and Ultron said' },
  { id: 'system', label: 'System', hint: 'CPU, RAM, GPU, which AI answers and how fast' },
  { id: 'now', label: 'Now', hint: 'Standby, listening or thinking, and the tools Ultron just used' },
  { id: 'project', label: 'Project folder', hint: 'The folder you have open in VS Code or File Explorer: newest files and git changes' },
  { id: 'machine', label: 'Machine', hint: 'The apps using the most memory, free disk, battery and network speed' },
  { id: 'clock', label: 'Clock', hint: 'A large clock and the date' },
  { id: 'reminders', label: 'Reminders', hint: 'Reminders you asked Ultron for' },
  { id: 'calendar', label: 'Today', hint: "Today's events from Google Calendar" },
  { id: 'weather', label: 'Weather', hint: 'Now and later today, for your city' },
  { id: 'apps', label: 'Screen time', hint: 'Which apps you used most today' },
  { id: 'notes', label: 'Memory', hint: 'What you asked Ultron to remember' },
  { id: 'scratch', label: 'Scratchpad', hint: 'Quick notes that stay on this PC' },
  { id: 'test', label: 'Self test', hint: 'Shown while a self test runs' },
  { id: 'bounty', label: 'Bug bounty', hint: 'Shown while a bug-bounty hunt is active' },
];

/** Today's layout: transcript on the left, system and activity on the right. */
export const DEFAULT_DOCK: Record<WidgetId, DockSide> = {
  transcript: 'left', system: 'right', now: 'right', test: 'right', bounty: 'right',
  project: 'off', machine: 'off', clock: 'off', reminders: 'off', calendar: 'off', weather: 'off', apps: 'off', notes: 'off', scratch: 'off',
};
export const DEFAULT_ORDER: WidgetId[] = WIDGETS.map((w) => w.id);

/** The saved layout, with any panel added since filled in from the defaults. */
export function dockOf(saved: Partial<Record<string, DockSide>> | undefined): Record<WidgetId, DockSide> {
  const out = { ...DEFAULT_DOCK };
  for (const w of WIDGETS) {
    const v = saved?.[w.id];
    if (v && ['left', 'right', 'top', 'bottom', 'off'].includes(v)) out[w.id] = v;
  }
  return out;
}
export function orderOf(saved: readonly string[] | undefined): WidgetId[] {
  const known = (saved ?? []).filter((id): id is WidgetId => WIDGETS.some((w) => w.id === id));
  return [...new Set([...known, ...DEFAULT_ORDER])];
}

/** One HUD panel: a fold button with a title and a one-line summary, then the body. */
export function WidgetPanel({ id, title, summary, folded, onFold, className = '', children }: {
  id: string; title: string; summary?: React.ReactNode; folded: boolean; onFold: (id: string) => void; className?: string; children: React.ReactNode;
}) {
  return (
    <aside className={`jv-panel jv-w-${id} ${className} ${folded ? 'jv-folded' : ''}`} aria-label={title}>
      <button className="jv-fold" onClick={() => onFold(id)} aria-expanded={!folded}>
        <h2>{title}</h2>
        {summary != null && <span className="jv-sum">{summary}</span>}
        <ChevronDown className="jv-chev" size={16} aria-hidden />
      </button>
      <div className="jv-body" inert={folded}>
        <div className="jv-wbody">{children}</div>
      </div>
    </aside>
  );
}

/** Poll one /v1/ultron/widget/<name> while the panel is shown and open. */
function useWidget<T>(name: string, query: Record<string, string>, everyMs: number, on: boolean): T | null {
  const [data, setData] = useState<T | null>(null);
  const q = new URLSearchParams(query).toString();
  useEffect(() => {
    if (!on) return;
    let live = true;
    const load = () =>
      fetch(`${hub()}/v1/ultron/widget/${name}${q ? `?${q}` : ''}`, { headers: authHeaders() })
        .then((r) => (r.ok ? r.json() : { error: r.status === 404 ? 'Restart Ultron to load this panel: the server running now is older than this window.' : `The server answered ${r.status}` }))
        .then((d) => live && setData(d))
        .catch(() => live && setData({ error: 'The Ultron server is not answering' } as T));
    void load();
    const id = setInterval(() => !document.hidden && void load(), everyMs);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [name, q, everyMs, on]);
  return data;
}

const Err = ({ text }: { text: string }) => <p className="jv-hint">{text}</p>;
const since = (ts: number) => {
  const s = Math.max(0, Date.now() / 1000 - ts);
  return s < 3600 ? `${Math.max(1, Math.round(s / 60))}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
};

type Project = { error?: string; path: string; name: string; source: string; folders: number; files: number; recent: { name: string; dir: boolean; ts: number }[]; git: { branch?: string; changed?: number; changes?: string[] } | null };
export function ProjectWidget({ path, folded, onFold }: { path: string; folded: boolean; onFold: (id: string) => void }) {
  const d = useWidget<Project>('project', { path }, 8000, !folded);
  return (
    <WidgetPanel id="project" title="Project" folded={folded} onFold={onFold}
      summary={d && !d.error ? `${d.name}${d.git?.branch ? ` (${d.git.branch})` : ''}` : undefined}>
      {!d ? <Err text="Looking for your folder…" /> : d.error ? <Err text={d.error} /> : (
        <>
          <p className="jv-wpath" title={d.path}>{d.path}</p>
          <p className="jv-hint">{d.folders} folders, {d.files} files{d.source && d.source !== 'Settings' ? `, from ${d.source}` : ''}</p>
          {d.git && (
            <p className="jv-wline"><b>{d.git.branch}</b> {d.git.changed ? `${d.git.changed} changed` : 'no changes'}</p>
          )}
          <ul className="jv-wlist">
            {(d.git?.changed ? d.git.changes ?? [] : []).map((c) => <li key={`c${c}`}><span className="jv-wmark" aria-label="changed">±</span>{c}</li>)}
            {d.recent.map((e) => (
              <li key={e.name}><span>{e.dir ? `${e.name}/` : e.name}</span><time>{since(e.ts)}</time></li>
            ))}
          </ul>
        </>
      )}
    </WidgetPanel>
  );
}

type Machine = { error?: string; top: { name: string; gb: number }[]; disk: { free_gb: number; total_gb: number; pct: number }; battery: { pct: number; plugged: boolean } | null; net_kbs: { up: number; down: number } | null };
export function MachineWidget({ folded, onFold }: { folded: boolean; onFold: (id: string) => void }) {
  const d = useWidget<Machine>('machine', {}, 5000, !folded);
  const kb = (n: number) => (n >= 1024 ? `${(n / 1024).toFixed(1)} MB/s` : `${n} KB/s`);
  return (
    <WidgetPanel id="machine" title="Machine" folded={folded} onFold={onFold}
      summary={d && !d.error ? `${d.disk.free_gb} GB free${d.battery ? `, battery ${d.battery.pct}%` : ''}` : undefined}>
      {!d ? <Err text="Reading…" /> : d.error ? <Err text={d.error} /> : (
        <>
          <dl className="jv-wdl">
            <dt>Disk</dt><dd>{d.disk.free_gb} of {d.disk.total_gb} GB free</dd>
            {d.battery && <><dt>Battery</dt><dd>{d.battery.pct}%{d.battery.plugged ? ', charging' : ''}</dd></>}
            {d.net_kbs && <><dt>Network</dt><dd>{kb(d.net_kbs.down)} down, {kb(d.net_kbs.up)} up</dd></>}
          </dl>
          <ul className="jv-wlist">
            {d.top.map((p) => <li key={p.name}><span>{p.name}</span><time>{p.gb.toFixed(1)} GB</time></li>)}
          </ul>
        </>
      )}
    </WidgetPanel>
  );
}

export function ClockWidget({ folded, onFold }: { folded: boolean; onFold: (id: string) => void }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (folded) return;
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, [folded]);
  return (
    <WidgetPanel id="clock" title="Clock" folded={folded} onFold={onFold} summary={now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}>
      <time className="jv-wclock" dateTime={now.toISOString()}>
        <b>{now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</b>
        <span>{now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}</span>
      </time>
    </WidgetPanel>
  );
}

type Reminders = { error?: string; reminders: { id: number; when: string; text: string }[] };
export function RemindersWidget({ folded, onFold }: { folded: boolean; onFold: (id: string) => void }) {
  const d = useWidget<Reminders>('reminders', {}, 30000, !folded);
  const list = d?.reminders ?? [];
  return (
    <WidgetPanel id="reminders" title="Reminders" folded={folded} onFold={onFold} summary={d ? (list.length ? list[0].text : 'None') : undefined}>
      {!d ? <Err text="Reading…" /> : !list.length ? <Err text={'None yet. Say "remind me to… at 5".'} /> : (
        <ul className="jv-wlist">{list.slice(0, 8).map((r) => <li key={r.id}><span>{r.text}</span><time>{r.when}</time></li>)}</ul>
      )}
    </WidgetPanel>
  );
}

type Calendar = { error?: string; events: { start?: string; when?: string; title?: string; summary?: string }[] };
export function CalendarWidget({ folded, onFold }: { folded: boolean; onFold: (id: string) => void }) {
  const d = useWidget<Calendar>('calendar', {}, 300000, !folded);
  const list = d?.events ?? [];
  return (
    <WidgetPanel id="calendar" title="Today" folded={folded} onFold={onFold} summary={d ? `${list.length} event${list.length === 1 ? '' : 's'}` : undefined}>
      {!d ? <Err text="Reading…" /> : d.error && !list.length ? <Err text={d.error} /> : !list.length ? <Err text="Nothing on the calendar today." /> : (
        <ul className="jv-wlist">{list.map((e, i) => <li key={i}><span>{e.title ?? e.summary ?? 'Event'}</span><time>{e.when ?? e.start ?? ''}</time></li>)}</ul>
      )}
    </WidgetPanel>
  );
}

type Weather = { error?: string; place?: string; now?: { temp_c?: number; sky?: string; feels_like_c?: number }; today?: { max_c?: number; min_c?: number; rain_chance_pct?: number; sky?: string } };
export function WeatherWidget({ place, folded, onFold }: { place: string; folded: boolean; onFold: (id: string) => void }) {
  const d = useWidget<Weather>('weather', { place }, 600000, !folded);
  const t = (c?: number) => (c == null ? '?' : `${Math.round(c)}°`);
  return (
    <WidgetPanel id="weather" title="Weather" folded={folded} onFold={onFold} summary={d?.now ? `${t(d.now.temp_c)} ${d.now.sky ?? ''}` : undefined}>
      {!d ? <Err text="Reading…" /> : d.error ? <Err text={d.error} /> : (
        <>
          <p className="jv-wbig">{t(d.now?.temp_c)} <span>{d.now?.sky}</span></p>
          {d.today && <p className="jv-hint">Today {t(d.today.min_c)} to {t(d.today.max_c)}{d.today.rain_chance_pct != null ? `, ${d.today.rain_chance_pct}% chance of rain` : ''}</p>}
          {d.place && <p className="jv-hint">{d.place}</p>}
        </>
      )}
    </WidgetPanel>
  );
}

type Apps = { error?: string; total_minutes: number; apps: { app: string; minutes: number }[]; current_app: string | null };
export function AppsWidget({ folded, onFold }: { folded: boolean; onFold: (id: string) => void }) {
  const [d, setD] = useState<Apps | null>(null);
  useEffect(() => {
    if (folded) return;
    const load = () => fetch(`${hub()}/v1/ultron/apps?day=today`, { headers: authHeaders() }).then((r) => (r.ok ? r.json() : null)).then((x) => x && setD(x)).catch(() => undefined);
    void load();
    const id = setInterval(load, 60000);
    return () => clearInterval(id);
  }, [folded]);
  const h = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}h ${Math.round(m % 60)}m` : `${Math.round(m)}m`);
  return (
    <WidgetPanel id="apps" title="Screen time" folded={folded} onFold={onFold} summary={d ? `${h(d.total_minutes)} today` : undefined}>
      {!d ? <Err text="Reading…" /> : !d.apps.length ? <Err text="Nothing tracked yet today." /> : (
        <ul className="jv-wlist">{d.apps.slice(0, 6).map((a) => <li key={a.app}><span>{a.app}</span><time>{h(a.minutes)}</time></li>)}</ul>
      )}
    </WidgetPanel>
  );
}

export function NotesWidget({ folded, onFold }: { folded: boolean; onFold: (id: string) => void }) {
  const d = useWidget<{ error?: string; notes: string[] }>('notes', {}, 60000, !folded);
  const list = d?.notes ?? [];
  return (
    <WidgetPanel id="notes" title="Memory" folded={folded} onFold={onFold} summary={d ? `${list.length} remembered` : undefined}>
      {!d ? <Err text="Reading…" /> : !list.length ? <Err text={'Nothing yet. Say "remember that…".'} /> : (
        <ul className="jv-wlist">{list.map((n, i) => <li key={i}><span className="jv-wwrap">{n}</span></li>)}</ul>
      )}
    </WidgetPanel>
  );
}

const SCRATCH_KEY = 'ultron.scratch';
export function ScratchWidget({ folded, onFold }: { folded: boolean; onFold: (id: string) => void }) {
  const [text, setText] = useState(() => localStorage.getItem(SCRATCH_KEY) ?? '');
  const save = useRef(0);
  const change = (v: string) => {
    setText(v);
    clearTimeout(save.current);
    save.current = window.setTimeout(() => localStorage.setItem(SCRATCH_KEY, v), 300);
  };
  return (
    <WidgetPanel id="scratch" title="Scratchpad" folded={folded} onFold={onFold} summary={text.split('\n')[0] || 'Empty'}>
      <label className="sr-only" htmlFor="jv-scratch">Scratchpad</label>
      <textarea id="jv-scratch" className="jv-scratch" value={text} onChange={(e) => change(e.target.value)} placeholder="Notes for yourself. They stay on this PC." rows={5} />
    </WidgetPanel>
  );
}

// ---------------------------------------------------------------- wordmark

export type Wordmark = 'auto' | 'live' | 'clean' | 'capsule' | 'wide' | 'dotted' | 'hidden';
/** 'auto' spells a short name the original way, U·L·T·R·O·N; longer names would run too wide. */
export const DOTTED_MAX = 8;
export const WORDMARKS: ReadonlyArray<{ id: Wordmark; label: string }> = [
  { id: 'auto', label: `Spaced capitals with dots when the name is ${DOTTED_MAX} letters or fewer, otherwise a live dot` },
  { id: 'live', label: 'Name with a live dot (grey at rest, crimson while busy)' },
  { id: 'clean', label: 'Name only' },
  { id: 'capsule', label: 'Monogram in a glass capsule' },
  { id: 'wide', label: 'Wide capitals with a crimson bar' },
  { id: 'dotted', label: 'Spaced capitals with dots (the original)' },
  { id: 'hidden', label: 'Hidden' },
];

/** The name in the top-left corner, in the style picked in Settings -> Style. */
export function Brand({ name, style: picked, busy, big = false }: { name: string; style: Wordmark; busy: boolean; big?: boolean }) {
  const style: Exclude<Wordmark, 'auto'> = picked === 'auto' ? ([...name.trim()].length <= DOTTED_MAX ? 'dotted' : 'live') : picked;
  const cls = `jv-brand jv-brand-${style}${big ? ' jv-brand-big' : ''}`;
  if (style === 'hidden') return big ? <div className={cls.replace('hidden', 'live')}>{name}</div> : <h1 className="sr-only">{name}</h1>;
  if (style === 'dotted')
    return (
      <div className={cls} role="img" aria-label={name} data-busy={busy || undefined}>
        {[...name.trim().toUpperCase()].map((ch, i) => (
          <span key={i}>{i > 0 && <i className="jv-brand-sep" aria-hidden>·</i>}{ch === ' ' ? ' ' : ch}</span>
        ))}
      </div>
    );
  if (style === 'wide') return <div className={cls}>{name.toUpperCase()}</div>;
  if (style === 'capsule')
    return (
      <div className={cls}>
        <span className="jv-mono" aria-hidden>{[...name][0]?.toUpperCase()}</span>
        {name}
      </div>
    );
  return (
    <div className={cls} data-busy={busy || undefined}>
      {style === 'live' && <span className="jv-brand-dot" aria-hidden />}
      {name}
    </div>
  );
}

// ---------------------------------------------------------------- settings

const SIDES: ReadonlyArray<[DockSide, string]> = [['left', 'Left'], ['right', 'Right'], ['top', 'Top'], ['bottom', 'Bottom'], ['off', 'Off']];

/** Settings -> Sidebars: on or off, and where each panel sits, in what order. */
export function DockSettings({ show, dock, order, projectPath, weatherPlace, onChange }: {
  show: boolean; dock: Record<WidgetId, DockSide>; order: WidgetId[]; projectPath: string; weatherPlace: string;
  onChange: (p: { sidebars?: boolean; dock?: Record<WidgetId, DockSide>; dockOrder?: WidgetId[]; projectPath?: string; weatherPlace?: string }) => void;
}) {
  const up = (id: WidgetId) => {
    const i = order.indexOf(id);
    if (i <= 0) return;
    const next = [...order];
    [next[i - 1], next[i]] = [next[i], next[i - 1]];
    onChange({ dockOrder: next });
  };
  const byId = Object.fromEntries(WIDGETS.map((w) => [w.id, w]));
  return (
    <fieldset className="jv-dockset">
      <legend>Sidebars</legend>
      <label className="jv-check">
        <input type="checkbox" checked={show} onChange={(e) => onChange({ sidebars: e.target.checked })} />
        Show sidebars
      </label>
      {show && (
        <>
          <p className="jv-hint">Put each panel on the left, right, top or bottom, or turn it off. The arrow moves a panel up its side.</p>
          <ul>
            {order.map((id) => (
              <li key={id}>
                <span title={byId[id].hint}>{byId[id].label}<small>{byId[id].hint}</small></span>
                <select aria-label={`${byId[id].label} position`} value={dock[id]} onChange={(e) => onChange({ dock: { ...dock, [id]: e.target.value as DockSide } })}>
                  {SIDES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
                <button type="button" className="jv-icon jv-up" onClick={() => up(id)} disabled={order.indexOf(id) === 0} aria-label={`Move ${byId[id].label} up`}>
                  <ArrowUp size={16} />
                </button>
              </li>
            ))}
          </ul>
          {dock.project !== 'off' && (
            <label>
              <span>Project folder</span>
              <input value={projectPath} onChange={(e) => onChange({ projectPath: e.target.value })} placeholder="Automatic: the folder open in VS Code or File Explorer" spellCheck={false} />
            </label>
          )}
          {dock.weather !== 'off' && (
            <label>
              <span>Weather city</span>
              <input value={weatherPlace} onChange={(e) => onChange({ weatherPlace: e.target.value })} placeholder="Automatic: your home city" />
            </label>
          )}
          <button type="button" className="jv-reset" onClick={() => onChange({ dock: { ...DEFAULT_DOCK }, dockOrder: [...DEFAULT_ORDER] })}>Restore the default layout</button>
        </>
      )}
    </fieldset>
  );
}

export const WIDGET_CSS = `
.jv-dock{display:flex;gap:12px;z-index:1}
.jv-dock-left,.jv-dock-right{position:absolute;top:8px;bottom:8px;flex-direction:column;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none;padding-bottom:8px}
.jv-dock-left{left:24px;width:min(340px,27vw)}
.jv-dock-right{right:24px;width:min(320px,26vw)}
.jv-dock-left>.jv-panel,.jv-dock-right>.jv-panel{flex:none}
.jv-dock>.jv-log{position:static;width:auto;max-height:none;flex:0 1 auto;min-height:12rem}
.jv-dock-left>.jv-log:only-child,.jv-dock-right>.jv-log:only-child{min-height:0;max-height:100%}
.jv-dock-top,.jv-dock-bottom{position:relative;flex:none;align-items:flex-start;overflow-x:auto;scrollbar-width:none;padding:0 24px 12px}
.jv-dock-top>.jv-panel,.jv-dock-bottom>.jv-panel{flex:0 0 min(300px,80vw);max-height:min(30vh,260px)}
.jv-dock-top>.jv-log,.jv-dock-bottom>.jv-log{flex-basis:min(440px,90vw)}
.jv-dock-top .jv-body>*,.jv-dock-bottom .jv-body>*{overflow-y:auto}
.jv-dock-top,.jv-dock-bottom{max-height:min(30vh,240px)}
.jv-dock-top .jv-scratch,.jv-dock-bottom .jv-scratch{min-height:56px}
/* Panels above or below the stage leave it less height: the core shrinks to keep the status and modes in view. */
.jv-has-tb .jv-core{width:min(36svh,40vw,420px)}
.jv-wbody{display:flex;flex-direction:column;gap:8px}
.jv-wpath{margin:0;font:12px/1.4 "Cascadia Mono",Consolas,monospace;color:var(--text);overflow-wrap:anywhere}
.jv-wline{margin:0;font-size:13px;color:var(--muted)}.jv-wline b{color:var(--text);font-weight:600;margin-right:6px}
.jv-wlist{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px;max-height:220px;overflow-y:auto;scrollbar-width:thin;scrollbar-color:var(--hair-2) transparent}
.jv-wlist li{display:flex;justify-content:space-between;gap:12px;font-size:13px;color:var(--text);min-width:0}
.jv-wlist li>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.jv-wlist li>span.jv-wwrap{white-space:normal;overflow-wrap:anywhere}
.jv-wlist time{flex:none;font:12px/1.5 "Cascadia Mono",Consolas,monospace;color:var(--muted);font-variant-numeric:tabular-nums}
.jv-wmark{flex:none!important;width:14px;color:var(--muted)}
.jv-wdl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0;font-size:13px}.jv-wdl dt{color:var(--muted)}.jv-wdl dd{margin:0;text-align:right;font-variant-numeric:tabular-nums}
.jv-wclock{display:flex;flex-direction:column;gap:2px}.jv-wclock b{font:500 32px/1.1 "Cascadia Mono",Consolas,monospace;font-variant-numeric:tabular-nums;color:var(--text)}.jv-wclock span{font-size:13px;color:var(--muted)}
.jv-wbig{margin:0;font:500 28px/1.2 inherit;color:var(--text)}.jv-wbig span{font-size:14px;color:var(--muted)}
.jv-scratch{width:100%;min-height:96px;resize:vertical;padding:8px 10px;border:1px solid var(--hair-2);border-radius:10px;background:rgb(255 255 255/.03);color:var(--text);font:13px/1.5 inherit}
.jv-dockset ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.jv-dockset li{display:grid;grid-template-columns:1fr auto auto;align-items:center;gap:8px;color:var(--text)}
.jv-dockset li small{display:block;font-size:12px;color:var(--muted);line-height:1.35}
.jv-dockset li select{height:36px!important;padding:0 8px!important;font-size:14px!important}
.jv-dockset .jv-up{width:36px;height:36px}
/* The name in the corner */
.jv-brand{color:var(--text)}
.jv-brand-live,.jv-brand-clean{display:flex;align-items:center;gap:10px;font:600 16px/1 "Segoe UI Variable","Segoe UI",system-ui,sans-serif;letter-spacing:0}
.jv-brand-dot{width:8px;height:8px;border-radius:50%;background:var(--faint);transition:background-color .2s var(--ease-out)}
.jv-brand-live[data-busy] .jv-brand-dot{background:var(--acc)}
.jv-brand-capsule{display:inline-flex;align-items:center;gap:10px;height:40px;padding:0 16px 0 6px;border-radius:20px;background:var(--lg);box-shadow:var(--lg-edge);-webkit-backdrop-filter:var(--lg-blur);backdrop-filter:var(--lg-blur);font:600 15px/1 "Segoe UI Variable","Segoe UI",system-ui,sans-serif}
.jv-mono{display:grid;place-items:center;width:28px;height:28px;border-radius:14px;background:var(--text);color:#000;font-weight:700;font-size:14px}
.jv-brand-wide{display:inline-flex;flex-direction:column;gap:6px;font:600 13px/1 "Segoe UI Variable","Segoe UI",system-ui,sans-serif;letter-spacing:.32em;color:var(--muted)}
.jv-brand-wide::after{content:"";width:24px;height:2px;background:var(--acc)}
.jv-brand-dotted{font:600 18px/1 "Cascadia Mono",Consolas,monospace;letter-spacing:.4em}
.jv-brand-big.jv-brand-live,.jv-brand-big.jv-brand-clean{font-size:34px;gap:16px}.jv-brand-big .jv-brand-dot{width:14px;height:14px}
.jv-brand-big.jv-brand-dotted{font-size:34px}.jv-brand-big.jv-brand-wide{font-size:22px}.jv-brand-big.jv-brand-capsule{height:56px;font-size:22px;border-radius:28px}
@media (max-width:1023px){
  .jv-dock-left,.jv-dock-right{position:static;width:100%;overflow:visible;padding-bottom:0;flex:none}
  .jv-dock-left{order:2}.jv-dock-right{order:3}
  .jv-dock>.jv-log{max-height:none}
}
@media (max-width:480px){.jv-brand-live,.jv-brand-clean{font-size:15px}}
@media (prefers-reduced-motion:reduce){.jv-brand-dot{transition:none}}
`;
