"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Lane, PX_PER_MIN, type Pick } from "./Lane";
import { ChannelIcon, ChanTile } from "./ChannelIcon";
import { BULK_ACTIONS, BulkModal, type BulkAction } from "./BulkModal";
import { TaskPill } from "./TaskPill";
import { FilterSheet } from "./FilterSheet";
import { useTasks } from "@/lib/client/useTasks";
import { getNow, laneOffsets, useAnyOffset, useNow, useRulerT } from "@/lib/client/stores";
import { Hl, cleanName, countryName, dayLabel, dur, flag, hasMark, hhmm, label, preferredCountry } from "@/lib/client/format";
import {
  DEFAULT_FILTERS, eventFilterCount, filterCount,
  type BrandRow, type ChannelRow, type Filters, type Page, type Prog, type SortKey,
} from "@/lib/types";

const PAGE = 50;
const DETAIL_H = 176;
type Sel = { lane: ChannelRow; brand: BrandRow; p: Prog; caret: number };

type Query = { q: string; mode: "now" | "all"; sort: SortKey; f: Filters };
const enc = (f: Filters) =>
  filterCount(f) ? btoa(unescape(encodeURIComponent(JSON.stringify(f)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : "";

/**
 * A lazily-paged result set. Pages are fetched only when the virtual list scrolls near
 * them, so a search is evaluated window-by-window instead of filtering everything up front.
 */
class Dataset {
  total = -1;
  ms = 0;
  pages = new Map<number, BrandRow[]>();
  pending = new Set<number>();
  ac = new AbortController();
  constructor(
    public query: Query,
    private onChange: (d: Dataset, rows: BrandRow[]) => void,
  ) {}
  row(i: number) {
    return this.pages.get(Math.floor(i / PAGE))?.[i % PAGE];
  }
  async load(page: number) {
    if (this.pages.has(page) || this.pending.has(page) || this.ac.signal.aborted) return;
    if (this.total >= 0 && page * PAGE >= this.total) return;
    this.pending.add(page);
    const { q, mode, sort, f } = this.query;
    const qs = new URLSearchParams({ offset: String(page * PAGE), limit: String(PAGE), mode, sort });
    if (q) qs.set("q", q);
    const fe = enc(f);
    if (fe) qs.set("f", fe);
    try {
      const res = await fetch(`/api/list?${qs}`, { signal: this.ac.signal });
      const data = (await res.json()) as Page<BrandRow>;
      const items = data.items ?? [];
      this.pages.set(page, items);
      if (page === 0 || this.total < 0) this.total = data.total ?? 0;
      // Search totals are estimates: a short page marks the real end of the list.
      if (items.length < PAGE) this.total = Math.min(this.total, page * PAGE + items.length);
      this.ms = data.ms ?? 0;
      this.onChange(this, items);
    } catch {
      /* aborted or network — retried on next scroll */
    } finally {
      this.pending.delete(page);
    }
  }
}

const load = <T,>(k: string, d: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v ? { ...d, ...JSON.parse(v) } : d;
  } catch {
    return d;
  }
};

/** Short labels telling a row's lanes apart: each lane's name minus the words every lane shares
 *  ("10 Peach Perth", "10 Peach Sydney" → "Perth", "Sydney"). Empty when there's one lane or nothing differs. */
function variantLabels(names: string[]): string[] {
  if (names.length < 2) return names.map(() => "");
  const words = names.map((n) => n.split(/\s+/).filter(Boolean));
  const shared = new Set(words[0].map((w) => w.toLowerCase()).filter((w) => words.every((ws) => ws.some((x) => x.toLowerCase() === w))));
  return words.map((ws) => {
    const rest = ws.filter((w) => !shared.has(w.toLowerCase())).join(" ");
    return rest.length > 18 ? rest.slice(0, 17) + "…" : rest;
  });
}

export function Guide() {
  const [q, setQ] = useState("");
  const [mode, setMode] = useState<"now" | "all">("now");
  const [filters, setFilters] = useState<Filters>(() => load("epg-filters", DEFAULT_FILTERS));
  const [sort, setSort] = useState<SortKey>(() => (localStorage.getItem("epg-sort") as SortKey) || "default");
  const [sheet, setSheet] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [version, setVersion] = useState(0);
  const dsRef = useRef<Dataset | null>(null);
  const keyRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [laneW, setLaneW] = useState(0);
  const [leftW, setLeftW] = useState(92);
  const [sel, setSel] = useState<Sel | null>(null);
  const anyOffset = useAnyOffset();
  const now = useNow();
  const pref = useMemo(() => preferredCountry(), []);
  const searching = q.trim().length > 0;
  const nFilters = filterCount(filters);
  const evFilters = eventFilterCount(filters) > 0;
  const laneH = searching ? 96 : 76;
  const TILE = 52;
  // Bulk edit: selection survives search/filter/sort changes until Cancel.
  const [selMode, setSelMode] = useState(false);
  const [picked, setPicked] = useState<Map<string, BrandRow>>(new Map());
  const [bulk, setBulk] = useState<BulkAction | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const pick = useCallback((b: BrandRow, on?: boolean) =>
    setPicked((m) => {
      const n = new Map(m);
      if (on ?? !n.has(b.id)) n.set(b.id, b);
      else n.delete(b.id);
      return n;
    }), []);
  const exitSel = () => { setSelMode(false); setPicked(new Map()); setBulk(null); };
  // Long-press on a channel tile enters select mode with that channel ticked.
  const press = useRef<{ t: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const swallowClick = useRef(false);
  const pressHandlers = (b: BrandRow) => ({
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      swallowClick.current = false;
      const { clientX: x, clientY: y } = e;
      press.current = { x, y, t: setTimeout(() => {
        press.current = null;
        swallowClick.current = true; // eat the click that follows this press, if the browser sends one
        setTimeout(() => (swallowClick.current = false), 800);
        setSelMode(true);
        pick(b, true);
        navigator.vibrate?.(15);
      }, 480) };
    },
    onPointerMove: (e: React.PointerEvent) => {
      const p = press.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) { clearTimeout(p.t); press.current = null; }
    },
    onPointerUp: () => { if (press.current) { clearTimeout(press.current.t); press.current = null; } },
    onPointerCancel: () => { if (press.current) { clearTimeout(press.current.t); press.current = null; } },
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  });

  useEffect(() => localStorage.setItem("epg-filters", JSON.stringify(filters)), [filters]);
  useEffect(() => localStorage.setItem("epg-sort", sort), [sort]);

  const onPage = useCallback((d: Dataset, rows: BrandRow[]) => {
    if (dsRef.current !== d) return;
    // Auto-scroll matched lanes to the matched programme (future matches) or "now".
    if (d.query.q) {
      const t = getNow();
      laneOffsets.setMany(
        rows.flatMap((b) => b.lanes.map((r) => [r.id, r.ev && r.ev.start > t ? r.ev.start - t + 10 * 60_000 : null] as [string, number | null])),
      );
    }
    setPicked((m) => {
      if (!m.size || !rows.some((r) => m.has(r.id))) return m;
      const n = new Map(m);
      for (const r of rows) if (n.has(r.id)) n.set(r.id, r);
      return n;
    });
    setVersion((v) => v + 1);
  }, []);

  // Reload the list when channel data changes underneath us (a merge or reindex finished).
  const { list: tasks } = useTasks();
  const dataEpoch = tasks.find((t) => (t.type === "merge" || t.type === "reindex") && t.status === "done")?.id ?? 0;

  // New dataset per (query, mode, sort, filters, data epoch); the previous one's requests are aborted.
  // Re-running with the same key (e.g. this hidden route being shown again on Back) is a no-op.
  const fKey = JSON.stringify(filters);
  // Pull-to-refresh: pulling down while the list is at the top reloads it (bumps `reloadN`).
  const [reloadN, setReloadN] = useState(0);
  const [pull, setPull] = useState(0);
  const [reloading, setReloading] = useState(false);
  const PULL_AT = 64;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let y0: number | null = null;
    let d = 0;
    const start = (e: TouchEvent) => {
      y0 = el.scrollTop <= 0 && e.touches.length === 1 ? e.touches[0].clientY : null;
      d = 0;
    };
    const move = (e: TouchEvent) => {
      if (y0 == null) return;
      const dy = e.touches[0].clientY - y0;
      if (dy <= 0 || el.scrollTop > 0) { if (d) setPull((d = 0)); return; }
      d = Math.min(110, dy * 0.5);
      setPull(d);
    };
    const end = () => {
      if (y0 != null && d >= PULL_AT) { setReloading(true); setReloadN((n) => n + 1); }
      y0 = null;
      d = 0;
      setPull(0);
    };
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: true });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
    return () => {
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", end);
    };
  }, []);
  useEffect(() => {
    const query = q.trim();
    const view = [query, mode, sort, fKey].join("\u0000");
    const key = `${view}\u0000${dataEpoch}\u0000${reloadN}`;
    if (keyRef.current === key) return;
    const sameView = keyRef.current?.startsWith(view + "\u0000");
    const t = setTimeout(
      () => {
        keyRef.current = key;
        dsRef.current?.ac.abort();
        const d = new Dataset({ q: query, mode, sort, f: JSON.parse(fKey) }, onPage);
        dsRef.current = d;
        setSel(null);
        if (!sameView) {
          if (!query) laneOffsets.resetAll();
          scrollRef.current?.scrollTo({ top: 0 });
        }
        void Promise.resolve(d.load(0)).finally(() => setReloading(false));
        setVersion((v) => v + 1);
      },
      query ? 90 : 0,
    );
    return () => clearTimeout(t);
  }, [q, mode, sort, fKey, onPage, dataEpoch, reloadN]);

  const selModeRef = useRef(selMode);
  useLayoutEffect(() => {
    selModeRef.current = selMode;
    const el = scrollRef.current;
    if (!el) return;
    const lw = (el.clientWidth >= 900 ? 84 : 72) + (selMode ? 30 : 0);
    setLeftW(lw);
    setLaneW(el.clientWidth - lw);
  }, [selMode]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const lw = (el.clientWidth >= 900 ? 84 : 72) + (selModeRef.current ? 30 : 0);
      setLeftW(lw);
      setLaneW(el.clientWidth - lw);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Lanes in display order: the user's country first, then the rest as returned.
  const lanesOf = useCallback(
    (b: BrandRow) => {
      const l = [...b.lanes];
      const i = l.findIndex((x) => x.country === pref);
      if (i > 0) l.unshift(...l.splice(i, 1));
      return expanded.has(b.id) ? l : l.slice(0, 1);
    },
    [expanded, pref],
  );

  const ds = dsRef.current;
  const count = Math.max(0, ds?.total ?? 0);
  // A vendor's rows come back contiguous; the first of each run carries the vendor label.
  const VHEAD_H = 26;
  const vhead = (i: number) => {
    const b = ds?.row(i);
    return !!b?.vendor && ds?.row(i - 1)?.vendor !== b.vendor;
  };
  const virt = useVirtualizer({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => {
      const b = ds?.row(i);
      if (!b) return laneH;
      return Math.max(1, lanesOf(b).length) * laneH + (sel && sel.brand.id === b.id ? DETAIL_H : 0) + (vhead(i) ? VHEAD_H : 0);
    },
    overscan: 4,
  });
  useEffect(() => virt.measure(), [laneH, sel, expanded, virt, version]);

  // Tapping a programme opens its details under the lane; tapping it again closes them.
  const pickFor = useCallback(
    (brand: BrandRow): Pick =>
      (lane, p, rect) => {
        const listX = scrollRef.current?.getBoundingClientRect().left ?? 0;
        const w = scrollRef.current?.clientWidth ?? 0;
        const caret = Math.min(Math.max(rect.left + rect.width / 2, listX + 120), listX + w - 20) - listX;
        setSel((cur) => (cur && cur.lane.id === lane.id && cur.p.s === p.s ? null : { lane, brand, p, caret }));
      },
    [],
  );
  const picks = useRef(new Map<string, Pick>());
  const pickOf = (b: BrandRow) => {
    let f = picks.current.get(b.id);
    if (!f) picks.current.set(b.id, (f = pickFor(b)));
    return f;
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && setSel(null);

    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  const items = virt.getVirtualItems();
  // Fetch the pages covering the visible window (+ half a page ahead).
  useEffect(() => {
    if (!ds || !items.length) return;
    const first = Math.floor(items[0].index / PAGE);
    const last = Math.floor((items[items.length - 1].index + PAGE / 2) / PAGE);
    for (let p = first; p <= last; p++) void ds.load(p);
  });

  const toggle = (id: string) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">▦</span> EPG
        </div>
        <div className="search">
          <svg viewBox="0 0 24 24" className="search-ico" aria-hidden>
            <path d="M10 2a8 8 0 1 0 4.9 14.3l4.4 4.4 1.4-1.4-4.4-4.4A8 8 0 0 0 10 2Zm0 2a6 6 0 1 1 0 12 6 6 0 0 1 0-12Z" />
          </svg>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search channels, shows, descriptions…"
            enterKeyHint="search"
            autoCorrect="off"
            spellCheck={false}
          />
          {q && (
            <button className="clear" onClick={() => setQ("")} aria-label="Clear">
              ×
            </button>
          )}
        </div>
        <button className={`iconbtn filterbtn${nFilters ? " on" : ""}`} onClick={() => setSheet(true)} aria-label="Filters">
          <svg viewBox="0 0 24 24">
            <path d="M3 5h18l-7 8.5V19l-4 2v-7.5L3 5Z" />
          </svg>
          {nFilters > 0 && <span className="badge">{nFilters}</span>}
        </button>
        <button className={`iconbtn desk-only${selMode ? " on" : ""}`} onClick={() => (selMode ? exitSel() : setSelMode(true))}
          title="Select Channels" aria-label="Select Channels" aria-pressed={selMode}>
          <svg viewBox="0 0 24 24"><path d="M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Zm-9 14-5-5 1.4-1.4 3.6 3.6 7.6-7.6L19 8l-9 9Z" /></svg>
        </button>
        <TaskPill />
        <Link href="/settings" className="iconbtn" aria-label="Sources & settings">
          <svg viewBox="0 0 24 24">
            <path d="M19.4 13a7.5 7.5 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3h-4l-.4 2.9a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.5L6.6 11a7.5 7.5 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1a7.4 7.4 0 0 0 1.7 1L11 21h4l.4-2.9a7.4 7.4 0 0 0 1.7-1l2.5 1 2-3.5ZM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Z" />
          </svg>
        </Link>
      </header>
      {selMode && (
        <div className="bulkbar">
          <b>{picked.size} selected</b>
          <select value="" disabled={!picked.size} onChange={(e) => e.target.value && setBulk(e.target.value as BulkAction)} aria-label="Bulk action">
            <option value="">Action…</option>
            {BULK_ACTIONS.map((a) => (
              <option key={a.id} value={a.id} disabled={(a.min ?? 1) > picked.size}>{a.label}</option>
            ))}
          </select>
          <span className="grow" />
          {picked.size > 0 && <button className="linkbtn small" onClick={() => setPicked(new Map())}>Clear</button>}
          <button className="btn small" onClick={exitSel}>Cancel</button>
        </div>
      )}
      <div className="subbar">
        {searching && (
          <div className="seg">
            <button className={mode === "now" || evFilters ? "on" : ""} onClick={() => setMode("now")}>
              On now
            </button>
            <button className={mode === "all" && !evFilters ? "on" : ""} disabled={evFilters} onClick={() => setMode("all")}
              title={evFilters ? "Programme filters apply to what's on now" : undefined}>
              Upcoming
            </button>
          </div>
        )}
        <span className="muted grow ellipsis">
          {ds && ds.total >= 0 ? `${ds.total.toLocaleString()} channels` : searching ? "Searching…" : "Loading…"}
          {searching && ds && ds.total >= 0 ? ` · ${ds.ms} ms` : ` · now ${hhmm(now)}`}
        </span>
        <label className="sortsel">
          <svg viewBox="0 0 24 24" aria-hidden>
            <path d="M7 4 3 8h3v12h2V8h3L7 4Zm10 16 4-4h-3V4h-2v12h-3l4 4Z" />
          </svg>
          <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Sort">
            <option value="default">{searching ? "Relevance" : "Default"}</option>
            <option value="name">Name</option>
            <option value="category">Category</option>
            <option value="group">Vendor</option>
          </select>
        </label>
      </div>

      {laneW > 0 && <Ruler leftW={leftW} laneW={laneW} />}
      <div className="listwrap">
        {(pull > 0 || reloading) && (
          <div className="ptr" style={{ height: reloading ? 44 : pull }}>
            {reloading ? <span className="spin" /> : <span className={`ptr-arrow${pull >= PULL_AT ? " ready" : ""}`}>↓</span>}
          </div>
        )}
        <div ref={scrollRef} className="list">
          <div style={{ height: virt.getTotalSize(), position: "relative" }}>
            {(() => {
              // Each vendor block gets a rail spanning its rows; the label inside is CSS-sticky, so the
              // browser pins it while the block scrolls and the next block pushes it out.
              const m = virt.measurementsCache;
              const rails: { first: number; last: number; v: string }[] = [];
              for (const vi of items) {
                const v = ds?.row(vi.index)?.vendor;
                if (!v || rails.some((r) => vi.index >= r.first && vi.index <= r.last)) continue;
                let first = vi.index, last = vi.index;
                while (first > 0 && ds?.row(first - 1)?.vendor === v) first--;
                while (last + 1 < count && ds?.row(last + 1)?.vendor === v) last++;
                rails.push({ first, last, v });
              }
              return rails.map((r) =>
                m[r.first] && m[r.last] ? (
                  <div key={`rail-${r.first}`} className="vrail" style={{ top: m[r.first].start, height: m[r.last].end - m[r.first].start }}>
                    <div className="vhead" style={{ height: VHEAD_H }} dir="auto">{r.v}</div>
                  </div>
                ) : null,
              );
            })()}
            {items.map((vi) => {
              const b = ds?.row(vi.index);
              if (!b)
                return (
                  <div key={vi.key} className="row" style={{ height: laneH, transform: `translateY(${vi.start}px)` }}>
                    <div className="row-skel" />
                  </div>
                );
              const lanes = lanesOf(b);
              const more = b.lanes.length - 1;
              const open = sel?.brand.id === b.id;
              const on = picked.has(b.id);
              return (
                <div key={vi.key} className={`row${open ? " row-open" : ""}${selMode ? " row-sel" : ""}${on ? " row-picked" : ""}${b.vendor ? " row-vend" : ""}`}
                  style={{ height: vi.size, transform: `translateY(${vi.start}px)`, ...(vhead(vi.index) ? { paddingTop: VHEAD_H, boxSizing: "border-box" } : {}) }}
                  onPointerDownCapture={() => (swallowClick.current = false)}
                  onClickCapture={(e) => {
                    if (swallowClick.current) { swallowClick.current = false; e.preventDefault(); e.stopPropagation(); return; }
                    if (!selMode) return;
                    e.preventDefault();
                    e.stopPropagation();
                    pick(b);
                  }}>
                  <div className="row-main">
                    <div className="chan" style={{ width: leftW }} {...pressHandlers(b)}>
                      {selMode && <input type="checkbox" className="pick" checked={on} readOnly tabIndex={-1} aria-label={`Select ${b.name}`} />}
                      <Link prefetch={false} href={`/channel/${encodeURIComponent(lanes[0]?.id ?? "")}`} className="chan-link" draggable={false} title={b.name}>
                        <ChanTile src={b.icon} name={b.name} size={TILE} />
                      </Link>
                      <span className="chan-meta">
                        {b.lanes.length === 1 && b.lanes[0].variants > 1 && <span className="alt-badge">⇄{b.lanes[0].variants}</span>}
                      </span>
                      {more > 0 && (
                        <button className={`lanes-toggle${expanded.has(b.id) ? " on" : ""}`} onClick={() => toggle(b.id)}
                          title={b.lanes.map((l) => countryName(l.country)).join(", ")}>
                          {b.lanes.slice(0, 3).map((l) => flag(l.country)).join("")}
                          {b.lanes.length > 3 ? ` +${b.lanes.length - 3}` : ""} {expanded.has(b.id) ? "▴" : "▾"}
                        </button>
                      )}
                    </div>
                    <div className="lanes">
                      {lanes.map((row) => (
                        <div key={row.id}>
                          <div className="lane-wrap" style={{ height: laneH }}>
                            <span className="lane-cc" title={`${countryName(row.country)} · ${row.name}`}>
                              {flag(row.country) || row.country}
                              {(() => { const v = variantLabels(b.lanes.map((l) => l.name))[b.lanes.findIndex((l) => l.id === row.id)]; return v ? <span className="lane-var" dir="auto">{v}</span> : null; })()}
                            </span>
                            {laneW > 0 && (
                              <Lane key={row.id} row={row} laneW={laneW} selS={open && sel.lane.id === row.id ? sel.p.s : undefined} onPick={pickOf(b)} />
                            )}
                            {searching && hasMark(row.hl?.desc) && (
                              <div className="snippet">
                                <Hl text={row.hl?.desc} />
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  {open && <Details sel={sel} leftW={leftW} now={now} onClose={() => setSel(null)} />}
                </div>
              );
            })}
          </div>
          {ds && ds.total === 0 && (
            <div className="empty">
              {searching || nFilters ? (
                <>
                  Nothing {searching ? <>matches “{q}”</> : "matches"}
                  {nFilters ? " with the current filters" : mode === "now" ? " right now" : ""}.
                  {nFilters > 0 && (
                    <>
                      {" "}
                      <button className="linkbtn" onClick={() => setFilters(DEFAULT_FILTERS)}>Reset filters</button>
                    </>
                  )}
                </>
              ) : tasks.some((t) => t.status === "running" || t.status === "queued") ? (
                <>
                  Importing guides… <TaskPill /> — channels appear as soon as the first source is merged.
                </>
              ) : (
                <>
                  No channels yet. Add EPG sources in <Link href="/settings">Settings</Link>.
                </>
              )}
            </div>
          )}
        </div>
      </div>
      <button className={`fab${anyOffset ? " fab-on" : ""}`} onClick={() => laneOffsets.resetAll()} aria-label="Reset all guides to now">
        <svg viewBox="0 0 24 24">
          <path d="M12 5V2L8 6l4 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7Z" />
        </svg>
        Now
      </button>
      {bulk && (
        <BulkModal action={bulk} rows={[...picked.values()]} onClose={() => setBulk(null)}
          onDone={(m) => { setBulk(null); setToast(m); setTimeout(() => setToast(null), 5000); }} />
      )}
      {toast && <div className="toast" onClick={() => setToast(null)}>{toast}</div>}
      {sheet && <FilterSheet value={filters} onChange={setFilters} onClose={() => setSheet(false)} />}
    </div>
  );
}

/**
 * Time scale over the lanes. Centred on "now" until the user drags a lane, then it follows
 * that lane (lanes scroll independently, so there is no single shared timeline).
 */
function Ruler({ leftW, laneW }: { leftW: number; laneW: number }) {
  const now = useNow();
  const followT = useRulerT();
  const center = followT ?? now;
  const half = (laneW / 2 / PX_PER_MIN) * 60_000;
  const step = 30 * 60_000;
  const ticks: number[] = [];
  for (let t = Math.ceil((center - half) / step) * step; t <= center + half; t += step) ticks.push(t);
  const x = (t: number) => laneW / 2 + ((t - center) / 60_000) * PX_PER_MIN;
  const nowX = x(now);
  return (
    <div className="ruler">
      <div className="ruler-day" style={{ width: leftW }}>
        {followT == null ? "Now" : dayLabel(center)}
      </div>
      <div className="ruler-scale">
        {ticks.map((t) => {
          const hour = t % 3_600_000 === 0;
          return (
            <span key={t} className={`tick${hour ? " tick-h" : ""}`} style={{ left: x(t) }}>
              {hour && hhmm(t)}
            </span>
          );
        })}
        {nowX >= 0 && nowX <= laneW && (
          <span className={`ruler-now${followT == null ? "" : " off"}`} style={{ left: nowX }}>
            <i />
            {hhmm(now)}
          </span>
        )}
      </div>
    </div>
  );
}

/** Expanded programme card shown under the selected brand row. */
function Details({ sel, leftW, now, onClose }: { sel: Sel; leftW: number; now: number; onClose: () => void }) {
  const { lane, brand, caret } = sel;
  // Tiles carry titles only; fetch the description/category for the tapped programme.
  const [more, setMore] = useState<{ d?: string | null; c?: string | null; sub?: string | null } | null>(null);
  useEffect(() => {
    setMore(null);
    const ac = new AbortController();
    fetch(`/api/guide/prog?cid=${encodeURIComponent(lane.id)}&s=${sel.p.s}`, { signal: ac.signal })
      .then((r) => r.json())
      .then(setMore)
      .catch(() => {});
    return () => ac.abort();
  }, [lane.id, sel.p.s]);
  const p = { ...sel.p, d: sel.p.d ?? more?.d, c: sel.p.c ?? more?.c };
  const live = p.s <= now && now < p.e;
  const href = `/channel/${encodeURIComponent(lane.id)}?t=${p.s}`;
  return (
    <div className="details" style={{ height: DETAIL_H }}>
      <span className="details-caret" style={{ left: caret }} />
      <div className="details-logo" style={{ width: leftW }}>
        <ChannelIcon src={lane.icon ?? brand.icon} name={brand.name} size={leftW > 100 ? 72 : 52} />
      </div>
      <div className="details-body">
        <div className="details-head">
          <h3 dir="auto">{p.t}</h3>
          {p.c && <span className="details-cat">{label(p.c)}</span>}
        </div>
        <div className="details-when">
          {flag(lane.country)} {cleanName(lane.name, lane.country)} · {dayLabel(p.s)} · {hhmm(p.s)}–{hhmm(p.e)} · {dur(p.e - p.s)}
          {live && (
            <>
              {" "}
              · <b>{dur(p.e - now)} left</b>
            </>
          )}
        </div>
        {live && (
          <div className="progress thin">
            <span style={{ width: `${((now - p.s) / (p.e - p.s)) * 100}%` }} />
          </div>
        )}
        <p className="details-desc" dir="auto">
          {more?.sub && <b dir="auto">{more.sub} · </b>}
          {p.d || <span className="muted">{more ? "No description." : "Loading…"}</span>}
        </p>
      </div>
      <div className="details-actions">
        <Link prefetch={false} href={href} className="act">
          Full guide <b>›</b>
        </Link>
        {lane.variants > 1 && (
          <Link prefetch={false} href={href} className="act">
            Sources <b>⇄{lane.variants}</b>
          </Link>
        )}
        <button className="act" onClick={onClose}>
          Close <b>×</b>
        </button>
      </div>
    </div>
  );
}
