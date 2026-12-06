"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChannelIcon } from "./ChannelIcon";
import { TaskPill } from "./TaskPill";
import { useTasks } from "@/lib/client/useTasks";
import { api } from "@/lib/client/stores";
import { countryName, flag } from "@/lib/client/format";

type Variant = { id: string; sourceId: number; xmlId: string; name: string; source: string; coverage: number; icon: string | null; moved: boolean };
type Chan = { id: string; name: string; country: string; category: string | null; grp: string | null; icon: string | null; hasEpg: boolean; edited: unknown; variants: Variant[] };
type Brand = { id: string; name: string; category: string | null; grp: string | null; icon: string | null; countries: string[]; edited: unknown; channels: Chan[] };
type Sugg = { key: string; items: { brand: string; channel: string; name: string; country: string; logo: string | null }[] };
type Edit = { kind: "brand" | "channel" | "variant"; id: string; sourceId: number | null; xmlId: string | null; at: string; what: string };

const CATS = ["general", "news", "sports", "movies", "series", "kids", "documentary", "music", "entertainment", "lifestyle", "religious", "education", "business", "culture", "travel", "shop", "weather", "legislative", "outdoor", "cooking", "comedy", "auto", "animation", "classic", "family", "science", "relax", "public"];

/**
 * Channel fixer. Everything is one tap: tick brands → Merge; Split a country out of a brand;
 * Move a source channel to another channel. Every fix is stored as an override and survives re-imports.
 */
export function Admin() {
  const [tab, setTab] = useState<"channels" | "suggest" | "edits">("channels");
  const [q, setQ] = useState("");
  const [items, setItems] = useState<Brand[]>([]);
  const [total, setTotal] = useState(0);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [mover, setMover] = useState<null | { label: string; run: (target: Brand, chan?: Chan) => Promise<unknown>; wantChannel?: boolean }>(null);
  const { list } = useTasks();
  const epoch = list.find((t) => t.type === "merge" && t.status === "done")?.id ?? 0;

  const load = useCallback(async () => {
    const d = await api<{ items: Brand[]; total: number }>(`/api/admin/brands?q=${encodeURIComponent(q.trim())}`);
    setItems(d.items);
    setTotal(d.total);
  }, [q]);
  useEffect(() => {
    const t = setTimeout(() => load().catch((e) => setMsg(String(e.message))), 200);
    return () => clearTimeout(t);
  }, [load, epoch]);

  const run = async (body: object, note: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await api("/api/admin/edit", { method: "POST", body: JSON.stringify(body) });
      setMsg(`${note} — applying… (the list refreshes when the merge finishes)`);
    } catch (e) {
      setMsg(`Failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const togglePick = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const merge = async (target: string) => {
    await run({ op: "merge-brands", target, brands: picked.filter((x) => x !== target) }, `Merged ${picked.length} into one`);
    setPicked([]);
  };

  return (
    <div className="app admin">
      <header className="topbar">
        <Link href="/" className="iconbtn" aria-label="Back">‹</Link>
        <div className="brand">Channel admin</div>
        <div className="grow" />
        <TaskPill />
        <Link href="/settings" className="iconbtn" aria-label="Settings">⚙</Link>
      </header>
      <div className="subbar">
        <div className="seg">
          <button className={tab === "channels" ? "on" : ""} onClick={() => setTab("channels")}>Channels</button>
          <button className={tab === "suggest" ? "on" : ""} onClick={() => setTab("suggest")}>Suggestions</button>
          <button className={tab === "edits" ? "on" : ""} onClick={() => setTab("edits")}>Recent fixes</button>
        </div>
      </div>
      {msg && <div className="toast" onClick={() => setMsg(null)}>{msg}</div>}

      <div className="admin-body">
        {tab === "channels" && (
          <>
            <div className="search admin-search">
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a channel by any name, id or source name…" />
            </div>
            <p className="muted small">{total.toLocaleString()} brands · tick two or more to merge them · tap a name to rename</p>
            {items.map((b) => (
              <BrandCard key={b.id} b={b} picked={picked.includes(b.id)} onPick={() => togglePick(b.id)} busy={busy} run={run}
                onMoveChannel={(c) => setMover({ label: `Move ${flag(c.country)} ${c.name} into…`, run: (t) => run({ op: "move-channel", channel: c.id, brand: t.id }, `Moved ${c.name}`) })}
                onMoveVariant={(v) => setMover({ label: `Move source channel “${v.name}” into…`, wantChannel: true,
                  run: (_t, ch) => run({ op: "move-variant", sourceId: v.sourceId, xmlId: v.xmlId, channel: ch!.id }, `Moved ${v.name}`) })} />
            ))}
          </>
        )}
        {tab === "suggest" && <Suggestions run={run} epoch={epoch} />}
        {tab === "edits" && <Edits run={run} epoch={epoch} />}
      </div>

      {picked.length > 0 && (
        <div className="mergebar">
          <span>{picked.length} selected</span>
          {picked.length > 1 ? (
            <>
              <span className="muted">Keep name of:</span>
              {picked.map((id) => (
                <button key={id} className="btn primary" disabled={busy} onClick={() => merge(id)}>
                  {items.find((b) => b.id === id)?.name ?? id}
                </button>
              ))}
            </>
          ) : (
            <span className="muted">select another brand to merge (search keeps your selection)</span>
          )}
          <button className="btn" onClick={() => setPicked([])}>Clear</button>
        </div>
      )}
      {mover && <Picker label={mover.label} wantChannel={mover.wantChannel} onClose={() => setMover(null)} onPick={async (b, c) => { setMover(null); await mover.run(b, c); }} />}
    </div>
  );
}

function Inline({ value, placeholder, onSave, list }: { value: string | null; placeholder: string; onSave: (v: string | null) => void; list?: string }) {
  const [v, setV] = useState(value ?? "");
  useEffect(() => setV(value ?? ""), [value]);
  const commit = () => (v.trim() || null) !== (value ?? null) && onSave(v.trim() || null);
  return (
    <input className="inline" value={v} placeholder={placeholder} list={list} dir="auto"
      onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
  );
}

function BrandCard({ b, picked, onPick, busy, run, onMoveChannel, onMoveVariant }: {
  b: Brand; picked: boolean; onPick: () => void; busy: boolean; run: (body: object, note: string) => Promise<void>;
  onMoveChannel: (c: Chan) => void; onMoveVariant: (v: Variant) => void;
}) {
  const [open, setOpen] = useState(false);
  const logoHref = (kind: string, id: string, name: string, icon: string | null) =>
    `/admin/logo?kind=${kind}&id=${encodeURIComponent(id)}&name=${encodeURIComponent(name)}${icon ? `&icon=${encodeURIComponent(icon)}` : ""}`;
  return (
    <div className={`acard${picked ? " picked" : ""}`}>
      <div className="acard-head">
        <input type="checkbox" checked={picked} onChange={onPick} aria-label="Select for merge" />
        <Link href={logoHref("brand", b.id, b.name, b.icon)} title="Change logo"><ChannelIcon src={b.icon} name={b.name} size={40} /></Link>
        <div className="grow">
          <Inline value={b.name} placeholder="Name" onSave={(name) => run({ op: "brand", id: b.id, name }, "Renamed")} />
          <div className="arow">
            <Inline value={b.category} placeholder="category" list="cats" onSave={(category) => run({ op: "brand", id: b.id, category }, "Category set")} />
            <Inline value={b.grp} placeholder="vendor (e.g. AMC)" onSave={(grp) => run({ op: "brand", id: b.id, grp }, "Vendor set")} />
          </div>
        </div>
        <button className="btn small" onClick={() => setOpen((o) => !o)}>
          {b.channels.map((c) => flag(c.country)).slice(0, 4).join("")}{b.channels.length > 4 ? ` +${b.channels.length - 4}` : ""} {open ? "▴" : "▾"}
        </button>
      </div>
      {!!b.edited && <button className="linkbtn small" disabled={busy} onClick={() => run({ op: "reset", kind: "brand", id: b.id }, "Reset")}>undo brand edits</button>}
      {open && b.channels.map((c) => (
        <div key={c.id} className="achan">
          <div className="achan-head">
            <span title={countryName(c.country)}>{flag(c.country)} {c.country.toUpperCase()}</span>
            <Link href={logoHref("channel", c.id, c.name, c.icon)} title="Change logo"><ChannelIcon src={c.icon} name={c.name} size={28} /></Link>
            <Inline value={c.name} placeholder="Name" onSave={(name) => run({ op: "channel", id: c.id, name }, "Renamed")} />
            <Inline value={c.category} placeholder="category" list="cats" onSave={(category) => run({ op: "channel", id: c.id, category }, "Category set")} />
            {!c.hasEpg && <span className="tag">no EPG</span>}
          </div>
          <div className="achan-actions">
            {b.channels.length > 1 && <button className="btn small" disabled={busy} onClick={() => run({ op: "split-channel", channel: c.id }, `Split ${c.name} out`)}>Split out</button>}
            <button className="btn small" disabled={busy} onClick={() => onMoveChannel(c)}>Move to…</button>
            {!!c.edited && <button className="linkbtn small" disabled={busy} onClick={() => run({ op: "reset", kind: "channel", id: c.id }, "Reset")}>undo</button>}
          </div>
          {c.variants.map((v) => (
            <div key={v.id} className="avar">
              <ChannelIcon src={v.icon} name={v.name} size={20} />
              <span className="grow ellipsis" title={v.xmlId}>{v.name} <span className="muted">· {v.source} · {v.coverage}h</span></span>
              {c.variants.length > 1 && <button className="btn tiny" disabled={busy} onClick={() => run({ op: "move-variant", sourceId: v.sourceId, xmlId: v.xmlId, channel: null }, `Split ${v.name}`)}>Split</button>}
              <button className="btn tiny" disabled={busy} onClick={() => onMoveVariant(v)}>Move</button>
              {v.moved && <button className="linkbtn tiny" disabled={busy} onClick={() => run({ op: "reset", kind: "variant", id: c.id, sourceId: v.sourceId, xmlId: v.xmlId }, "Reset")}>undo</button>}
            </div>
          ))}
        </div>
      ))}
      <datalist id="cats">{CATS.map((c) => <option key={c} value={c} />)}</datalist>
    </div>
  );
}

/** Search-and-tap target chooser (a brand, or a country channel inside it). */
function Picker({ label, wantChannel, onPick, onClose }: { label: string; wantChannel?: boolean; onPick: (b: Brand, c?: Chan) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<Brand[]>([]);
  const seq = useRef(0);
  useEffect(() => {
    if (!q.trim()) return setRes([]);
    const n = ++seq.current;
    const t = setTimeout(async () => {
      const d = await api<{ items: Brand[] }>(`/api/admin/brands?q=${encodeURIComponent(q.trim())}`);
      if (n === seq.current) setRes(d.items);
    }, 200);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="sheet-bg" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head"><b>{label}</b><button className="iconbtn" onClick={onClose}>×</button></div>
        <div className="sheet-body">
          <input autoFocus className="inline wide" placeholder="Search target channel…" value={q} onChange={(e) => setQ(e.target.value)} />
          {res.map((b) => (
            <div key={b.id} className="pick-item">
              <ChannelIcon src={b.icon} name={b.name} size={28} />
              <span className="grow">{b.name} <span className="muted">{b.channels.map((c) => flag(c.country)).join("")}</span></span>
              {wantChannel
                ? b.channels.map((c) => <button key={c.id} className="btn small" onClick={() => onPick(b, c)}>{flag(c.country)} {c.country.toUpperCase()}</button>)
                : <button className="btn small primary" onClick={() => onPick(b)}>Here</button>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Suggestions({ run, epoch }: { run: (body: object, note: string) => Promise<void>; epoch: number }) {
  const [rows, setRows] = useState<Sugg[] | null>(null);
  const [gone, setGone] = useState<Set<string>>(new Set());
  useEffect(() => void api<Sugg[]>("/api/admin/suggestions").then(setRows), [epoch]);
  if (!rows) return <p className="muted">Loading…</p>;
  const left = rows.filter((r) => !gone.has(r.key));
  if (!left.length) return <p className="muted">No suggestions — every same-named channel is already grouped.</p>;
  const hide = (k: string) => setGone((s) => new Set(s).add(k));
  return (
    <>
      <p className="muted small">Same name in several countries but not grouped (the automatic match is strict on generic names).</p>
      {left.map((r) => {
        const brands = [...new Set(r.items.map((i) => i.brand))];
        return (
          <div key={r.key} className="acard sugg">
            <div className="grow">
              <b>{r.items[0].name}</b>
              <div className="chips">
                {r.items.map((i) => <span key={i.channel} className="chip">{flag(i.country)} {i.name}</span>)}
              </div>
            </div>
            <button className="btn primary" onClick={() => { hide(r.key); void run({ op: "merge-brands", target: brands[0], brands: brands.slice(1) }, `Grouped ${r.items[0].name}`); }}>Group</button>
            <button className="btn" onClick={() => { hide(r.key); void api("/api/admin/suggestions", { method: "POST", body: JSON.stringify({ dismiss: r.key }) }); }}>Not the same</button>
          </div>
        );
      })}
    </>
  );
}

function Edits({ run, epoch }: { run: (body: object, note: string) => Promise<void>; epoch: number }) {
  const [rows, setRows] = useState<Edit[] | null>(null);
  useEffect(() => void api<Edit[]>("/api/admin/edits").then(setRows), [epoch]);
  if (!rows) return <p className="muted">Loading…</p>;
  if (!rows.length) return <p className="muted">No manual fixes yet.</p>;
  return (
    <>
      {rows.map((e, i) => (
        <div key={i} className="avar">
          <span className="tag">{e.kind}</span>
          <span className="grow ellipsis"><b>{e.id}</b> <span className="muted">{e.what}</span></span>
          <span className="muted small">{new Date(e.at).toLocaleString()}</span>
          <button className="btn tiny" onClick={() => run({ op: "reset", kind: e.kind, id: e.id, sourceId: e.sourceId ?? undefined, xmlId: e.xmlId ?? undefined }, "Undone")}>Undo</button>
        </div>
      ))}
    </>
  );
}
