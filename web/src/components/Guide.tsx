"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Lane } from "./Lane";
import { ChannelIcon } from "./ChannelIcon";
import { TaskPill } from "./TaskPill";
import { useTasks } from "@/lib/client/useTasks";
import { getNow, laneOffsets, useAnyOffset, useNow } from "@/lib/client/stores";
import { Hl, cleanName, flag, hasMark, hhmm } from "@/lib/client/format";
import type { ChannelRow, Page } from "@/lib/types";

const PAGE = 50;
const LEFT_W = 92;

/**
 * A lazily-paged result set. Pages are fetched only when the virtual list scrolls near
 * them, so a search is evaluated window-by-window ("filter while rendering") instead of
 * filtering thousands of channels up front.
 */
class Dataset {
  total = -1;
  ms = 0;
  pages = new Map<number, ChannelRow[]>();
  pending = new Set<number>();
  ac = new AbortController();
  constructor(
    public q: string,
    public mode: "now" | "all",
    private onChange: (d: Dataset, page: number, rows: ChannelRow[]) => void,
  ) {}
  row(i: number) {
    return this.pages.get(Math.floor(i / PAGE))?.[i % PAGE];
  }
  async load(page: number) {
    if (this.pages.has(page) || this.pending.has(page) || this.ac.signal.aborted) return;
    if (this.total >= 0 && page * PAGE >= this.total) return;
    this.pending.add(page);
    const qs = new URLSearchParams({ offset: String(page * PAGE), limit: String(PAGE) });
    const url = this.q ? (qs.set("q", this.q), qs.set("mode", this.mode), `/api/search?${qs}`) : `/api/channels?${qs}`;
    try {
      const res = await fetch(url, { signal: this.ac.signal });
      const data = (await res.json()) as Page<ChannelRow>;
      const items = data.items ?? [];
      this.pages.set(page, items);
      if (page === 0 || this.total < 0) this.total = data.total ?? 0;
      // Search totals are estimates: a short page marks the real end of the list.
      if (items.length < PAGE) this.total = Math.min(this.total, page * PAGE + items.length);
      this.ms = data.ms ?? 0;
      this.onChange(this, page, data.items ?? []);
    } catch {
      /* aborted or network — retried on next scroll */
    } finally {
      this.pending.delete(page);
    }
  }
}

export function Guide() {
  const [q, setQ] = useState("");
  const [mode, setMode] = useState<"now" | "all">("now");
  const [, setVersion] = useState(0);
  const dsRef = useRef<Dataset | null>(null);
  const keyRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [laneW, setLaneW] = useState(0);
  const anyOffset = useAnyOffset();
  const now = useNow();
  const searching = q.trim().length > 0;
  const rowH = searching ? 96 : 76;

  const onPage = useCallback((d: Dataset, _page: number, rows: ChannelRow[]) => {
    if (dsRef.current !== d) return;
    // Auto-scroll matched lanes to the matched programme (future matches) or "now".
    if (d.q) {
      const t = getNow();
      laneOffsets.setMany(rows.map((r) => [r.id, r.ev && r.ev.start > t ? r.ev.start - t + 10 * 60_000 : null]));
    }
    setVersion((v) => v + 1);
  }, []);

  // Reload the list when channel data changes underneath us (a merge or reindex finished).
  const { list: tasks } = useTasks();
  const dataEpoch = tasks.find((t) => (t.type === "merge" || t.type === "reindex") && t.status === "done")?.id ?? 0;

  // New dataset per (query, mode, data epoch); the previous one's requests are aborted.
  // Re-running with the same key (e.g. this hidden route being shown again on Back) is a no-op.
  useEffect(() => {
    const query = q.trim();
    const key = `${query}\u0000${mode}\u0000${dataEpoch}`;
    if (keyRef.current === key) return;
    const sameView = keyRef.current?.startsWith(`${query}\u0000${mode}\u0000`);
    const t = setTimeout(
      () => {
        keyRef.current = key;
        dsRef.current?.ac.abort();
        const d = new Dataset(query, mode, onPage);
        dsRef.current = d;
        if (!sameView) {
          if (!query) laneOffsets.resetAll();
          scrollRef.current?.scrollTo({ top: 0 });
        }
        void d.load(0);
        setVersion((v) => v + 1);
      },
      query ? 90 : 0,
    );
    return () => clearTimeout(t);
  }, [q, mode, onPage, dataEpoch]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setLaneW(el.clientWidth - LEFT_W));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const ds = dsRef.current;
  const count = Math.max(0, ds?.total ?? 0);
  const virt = useVirtualizer({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowH,
    overscan: 6,
  });
  useEffect(() => virt.measure(), [rowH, virt]);

  const items = virt.getVirtualItems();
  // Fetch the pages covering the visible window (+1 page ahead).
  useEffect(() => {
    if (!ds || !items.length) return;
    const first = Math.floor(items[0].index / PAGE);
    const last = Math.floor((items[items.length - 1].index + PAGE / 2) / PAGE);
    for (let p = first; p <= last; p++) void ds.load(p);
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
        <TaskPill />
        <Link href="/settings" className="iconbtn" aria-label="Sources & settings">
          <svg viewBox="0 0 24 24">
            <path d="M19.4 13a7.5 7.5 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3h-4l-.4 2.9a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.5L6.6 11a7.5 7.5 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1a7.4 7.4 0 0 0 1.7 1L11 21h4l.4-2.9a7.4 7.4 0 0 0 1.7-1l2.5 1 2-3.5ZM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Z" />
          </svg>
        </Link>
      </header>
      <div className="subbar">
        {searching ? (
          <>
            <div className="seg">
              <button className={mode === "now" ? "on" : ""} onClick={() => setMode("now")}>
                On now
              </button>
              <button className={mode === "all" ? "on" : ""} onClick={() => setMode("all")}>
                Upcoming
              </button>
            </div>
            <span className="muted">
              {ds && ds.total >= 0 ? `${ds.total.toLocaleString()} channels · ${ds.ms} ms` : "Searching…"}
            </span>
          </>
        ) : (
          <span className="muted">
            {ds && ds.total >= 0 ? `${ds.total.toLocaleString()} channels` : "Loading…"} · now {hhmm(now)}
          </span>
        )}
      </div>

      <div className="listwrap">
      <div ref={scrollRef} className="list">
        <div style={{ height: virt.getTotalSize(), position: "relative" }}>
          {items.map((vi) => {
            const row = ds?.row(vi.index);
            return (
              <div key={vi.key} className="row" style={{ height: rowH, transform: `translateY(${vi.start}px)` }}>
                {row ? (
                  <>
                    <Link prefetch={false} href={`/channel/${encodeURIComponent(row.id)}`} className="chan" style={{ width: LEFT_W }}>
                      <ChannelIcon src={row.icon} name={cleanName(row.name, row.country)} size={34} />
                      <span className="chan-name" dir="auto">
                        <Hl text={cleanName(row.hl?.ch, row.country)} fallback={cleanName(row.name, row.country)} />
                      </span>
                      <span className="chan-meta">
                        {flag(row.country)}
                        {row.variants > 1 && <span className="alt-badge">⇄{row.variants}</span>}
                      </span>
                    </Link>
                    <div className="lane-wrap">
                      {laneW > 0 && <Lane key={`${row.id}`} row={row} laneW={laneW} />}
                      {searching && hasMark(row.hl?.desc) && (
                        <div className="snippet">
                          <Hl text={row.hl?.desc} />
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="row-skel" />
                )}
              </div>
            );
          })}
        </div>
        {ds && ds.total === 0 && (
          <div className="empty">
            {searching ? (
              <>Nothing {mode === "now" ? "on right now" : "upcoming"} matches “{q}”.</>
            ) : (
              <>
                {tasks.some((t) => t.status === "running" || t.status === "queued") ? (
                  <>
                    Importing guides… <TaskPill /> — channels appear as soon as the first source is merged.
                  </>
                ) : (
                  <>
                    No channels yet. Add EPG sources in <Link href="/settings">Settings</Link>.
                  </>
                )}
              </>
            )}
          </div>
        )}
      </div>
      {laneW > 0 && (
        <div className="nowline" style={{ left: LEFT_W + laneW / 2 }}>
          <span>{hhmm(now)}</span>
        </div>
      )}
      </div>
      <button
        className={`fab${anyOffset ? " fab-on" : ""}`}
        onClick={() => laneOffsets.resetAll()}
        aria-label="Reset all guides to now"
      >
        <svg viewBox="0 0 24 24">
          <path d="M12 5V2L8 6l4 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7Z" />
        </svg>
        Now
      </button>
    </div>
  );
}
