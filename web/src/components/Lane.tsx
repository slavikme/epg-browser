"use client";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getNow, hasGuide, laneOffsets, onTick, requestTiles, ruler, useGuide, useNow } from "@/lib/client/stores";
import { Hl, dur, hhmm } from "@/lib/client/format";
import type { ChannelRow, Prog } from "@/lib/types";

export type Pick = (row: ChannelRow, p: Prog, rect: DOMRect) => void;

export const PX_PER_MIN = 4;
const MIN = 60_000;
// The scrollable timeline spans [T0, T1]; lanes only render programmes near their viewport.
export const T0 = Math.floor((Date.now() - 26 * 3600_000) / 3600_000) * 3600_000;
export const T1 = Date.now() + 8 * 24 * 3600_000;
const WIDTH = ((T1 - T0) / MIN) * PX_PER_MIN;
const xOf = (t: number) => ((t - T0) / MIN) * PX_PER_MIN;
const tOf = (x: number) => T0 + (x / PX_PER_MIN) * MIN;
const QUANT = 30 * MIN;

/**
 * One channel's horizontal guide. Scrolls independently; its position is stored as an
 * offset from "now" in a store outside React so it survives row virtualisation.
 * Horizontal virtualisation: only programmes within ±(half viewport + 3h) are rendered.
 */
export const Lane = memo(function Lane({ row, laneW, selS, onPick }: { row: ChannelRow; laneW: number; selS?: number; onPick: Pick }) {
  const id = row.id;
  const ref = useRef<HTMLDivElement>(null);
  const programmaticUntil = useRef(0);
  const raf = useRef(0);
  const now = useNow();
  const guide = useGuide(id);
  const [view, setView] = useState(() => Math.round((getNow() + (laneOffsets.get(id) ?? 0)) / QUANT) * QUANT);

  const apply = useCallback(
    (smooth: boolean) => {
      const el = ref.current;
      if (!el || !laneW) return;
      programmaticUntil.current = Date.now() + (smooth ? 700 : 80);
      const t = getNow() + (laneOffsets.get(id) ?? 0);
      el.scrollTo({ left: xOf(t) - laneW / 2, behavior: smooth ? "smooth" : "instant" });
      setView(Math.round(t / QUANT) * QUANT);
    },
    [id, laneW],
  );

  useLayoutEffect(() => apply(false), [apply]);
  useEffect(() => laneOffsets.onApply(() => apply(true)), [apply]);
  // Lanes that follow "now" drift with the clock.
  useEffect(() => onTick(() => laneOffsets.get(id) == null && apply(false)), [apply, id]);

  const span = (laneW / 2 / PX_PER_MIN) * MIN + 3 * 3600_000;
  useEffect(() => requestTiles(id, view - span, view + span), [id, view, span]);

  const onScroll = () => {
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      const el = ref.current;
      if (!el) return;
      const t = tOf(el.scrollLeft + laneW / 2);
      if (Date.now() > programmaticUntil.current) {
        laneOffsets.set(id, t - getNow());
        ruler.set(t); // the time ruler follows the lane being dragged
      }
      const q = Math.round(t / QUANT) * QUANT;
      setView((v) => (v === q ? v : q));
    });
  };

  const from = view - span;
  const to = view + span;
  const matchStart = row.ev?.start;

  return (
    <div ref={ref} onScroll={onScroll} className="lane no-scrollbar">
      <div style={{ width: WIDTH, height: "100%", position: "relative" }}>
        {guide.map((p) => {
          if (p.e <= from || p.s >= to) return null;
          const left = xOf(p.s);
          const width = Math.max(3, ((p.e - p.s) / MIN) * PX_PER_MIN - 2);
          const current = p.s <= now && now < p.e;
          const matched = matchStart === p.s;
          const past = p.e <= now;
          return (
            <button
              key={p.s}
              type="button"
              onClick={(e) => onPick(row, p, e.currentTarget.getBoundingClientRect())}
              className={`ev${current ? " ev-now" : ""}${past ? " ev-past" : ""}${matched ? " ev-match" : ""}${selS === p.s ? " ev-sel" : ""}`}
              style={{ left, width }}
              title={`${hhmm(p.s)}–${hhmm(p.e)} ${p.t}`}
            >
              <span className="ev-sticky">
                <span className="ev-title" dir="auto">{matched ? <Hl text={row.hl?.title} fallback={p.t} /> : p.t}</span>
                <span className="ev-meta">
                  {current ? (
                    <>
                      <b>{dur(now - p.s)}</b> elapsed · <b>{dur(p.e - now)}</b> left
                    </>
                  ) : (
                    `${hhmm(p.s)} · ${dur(p.e - p.s)}`
                  )}
                </span>
              </span>
              {current && <span className="ev-bar" style={{ width: `${((now - p.s) / (p.e - p.s)) * 100}%` }} />}
            </button>
          );
        })}
        {guide.length === 0 && (
          <div className="lane-empty" style={{ left: xOf(view) - laneW / 2, width: laneW }}>
            {hasGuide(id) ? "No programme data" : "Loading guide…"}
          </div>
        )}
      </div>
    </div>
  );
});
