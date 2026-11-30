"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { ChannelIcon } from "./ChannelIcon";
import { useNow } from "@/lib/client/stores";
import { cleanName, dayLabel, dur, flag, hhmm } from "@/lib/client/format";
import type { ChannelDetail, Prog } from "@/lib/types";

export function ChannelView() {
  const { id } = useParams<{ id: string }>();
  const cid = decodeURIComponent(id);
  const focusT = Number(useSearchParams().get("t")) || null;
  const [ch, setCh] = useState<ChannelDetail | null>(null);
  const [variant, setVariant] = useState<number | null>(null);
  const guideKey = `${cid}|${variant ?? ""}`;
  const [guideState, setGuideState] = useState<{ key: string; data: Prog[] } | null>(null);
  const guide = guideState?.key === guideKey ? guideState.data : null;
  const [sheet, setSheet] = useState(false);
  const [open, setOpen] = useState<number | null>(focusT);
  const now = useNow();
  const listRef = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);

  useEffect(() => {
    let off = false;
    fetch(`/api/channels/${encodeURIComponent(cid)}`)
      .then((r) => r.json())
      .then((d) => !off && setCh(d));
    return () => {
      off = true;
    };
  }, [cid]);

  useEffect(() => {
    const ac = new AbortController();
    scrolled.current = false;
    const qs = variant ? `?variant=${variant}` : "";
    fetch(`/api/channels/${encodeURIComponent(cid)}/guide${qs}`, { signal: ac.signal })
      .then((r) => r.json())
      .then((data: Prog[]) => setGuideState({ key: guideKey, data }))
      .catch(() => {});
    return () => ac.abort();
  }, [cid, variant, guideKey]);

  // Scroll to the requested programme (?t=) or the one on now.
  useEffect(() => {
    if (!guide || scrolled.current) return;
    const target = focusT ?? Date.now();
    const p = guide.find((g) => g.s <= target && target < g.e) ?? guide.find((g) => g.s >= target);
    if (!p) return;
    scrolled.current = true;
    requestAnimationFrame(() =>
      listRef.current?.querySelector(`[data-s="${p.s}"]`)?.scrollIntoView({ block: "center" }),
    );
  }, [guide, focusT]);

  const groups = useMemo(() => {
    const out: { day: string; items: Prog[] }[] = [];
    for (const p of guide ?? []) {
      const day = dayLabel(p.s);
      if (out.at(-1)?.day !== day) out.push({ day, items: [] });
      out.at(-1)!.items.push(p);
    }
    return out;
  }, [guide]);

  const current = guide?.find((p) => p.s <= now && now < p.e);
  const active = ch?.variants.find((v) => (variant ? v.id === variant : v.primary));
  const alts = ch?.variants.length ?? 0;

  return (
    <div className="app">
      <header className="chhead">
        <Link href="/" className="back" aria-label="Back">
          ‹
        </Link>
        <div className="chhero">
          <ChannelIcon src={active?.icon ?? ch?.icon ?? null} name={ch?.name ?? cid} size={64} />
          <div className="chinfo">
            <h1 dir="auto">{cleanName(active?.name ?? ch?.name ?? "…", ch?.country)}</h1>
            <div className="muted">
              {flag(ch?.country)} {ch?.country?.toUpperCase()} · {active?.source ?? ""}
            </div>
            {current && (
              <div className="nowcard">
                <div className="nowcard-title">▶ {current.t}</div>
                <div className="progress">
                  <span style={{ width: `${((now - current.s) / (current.e - current.s)) * 100}%` }} />
                </div>
                <div className="muted small">
                  {dur(now - current.s)} elapsed · {dur(current.e - now)} left · ends {hhmm(current.e)}
                </div>
              </div>
            )}
          </div>
          {alts > 1 && (
            <button className="altbtn" onClick={() => setSheet(true)} title="Alternative sources">
              ⇄ {alts}
            </button>
          )}
        </div>
      </header>

      <div ref={listRef} className="plist">
        {!guide && <div className="empty">Loading guide…</div>}
        {guide?.length === 0 && <div className="empty">No programme data for this source.</div>}
        {groups.map((g) => (
          <section key={g.day}>
            <h2 className="dayhdr">{g.day}</h2>
            {g.items.map((p) => {
              const isNow = p.s <= now && now < p.e;
              const past = p.e <= now;
              return (
                <button
                  key={p.s}
                  data-s={p.s}
                  className={`pitem${isNow ? " pitem-now" : ""}${past ? " pitem-past" : ""}${focusT === p.s ? " pitem-focus" : ""}`}
                  onClick={() => setOpen(open === p.s ? null : p.s)}
                >
                  <span className="ptime">
                    {hhmm(p.s)}
                    <small>{dur(p.e - p.s)}</small>
                  </span>
                  <span className="pbody">
                    <span className="ptitle" dir="auto">{p.t}</span>
                    {p.c && <span className="pcat">{p.c}</span>}
                    {isNow && (
                      <span className="progress thin">
                        <span style={{ width: `${((now - p.s) / (p.e - p.s)) * 100}%` }} />
                      </span>
                    )}
                    {p.d && <span dir="auto" className={`pdesc${open === p.s ? " open" : ""}`}>{p.d}</span>}
                  </span>
                </button>
              );
            })}
          </section>
        ))}
      </div>

      {sheet && ch && (
        <div className="sheet-backdrop" onClick={() => setSheet(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grip" />
            <h3>Sources for this channel</h3>
            <p className="muted small">
              Matched across sources by country + normalised name. The best one (most guide coverage in the
              next 24h) is shown by default.
            </p>
            {ch.variants.map((v) => (
              <button
                key={v.id}
                className={`variant${(variant ? v.id === variant : v.primary) ? " on" : ""}`}
                onClick={() => {
                  setVariant(v.primary ? null : v.id);
                  setSheet(false);
                }}
              >
                <ChannelIcon src={v.icon} name={v.name} size={32} />
                <span>
                  <b>{v.name}</b>
                  <span className="muted small">
                    {v.source} · {v.coverage} programmes / 24h {v.primary && "· best match"}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
