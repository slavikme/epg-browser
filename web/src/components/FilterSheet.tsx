"use client";
import { useEffect, useState } from "react";
import { countryName, flag, label } from "@/lib/client/format";
import { DEFAULT_FILTERS, filterCount, type Facet, type Facets, type Filters, type Tri } from "@/lib/types";

/** Bottom sheet (side panel on desktop) with every channel and "on now" programme filter. Changes apply live. */
export function FilterSheet({ value, onChange, onClose }: { value: Filters; onChange: (f: Filters) => void; onClose: () => void }) {
  const [fc, setFc] = useState<Facets | null>(null);
  useEffect(() => {
    fetch("/api/facets").then((r) => r.json()).then(setFc).catch(() => {});
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => onChange({ ...value, [k]: v });
  const n = filterCount(value);

  return (
    <div className="sheet-bg" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Filters">
        <div className="sheet-head">
          <b>Filters{n ? ` · ${n}` : ""}</b>
          <button className="linkbtn" disabled={!n} onClick={() => onChange(DEFAULT_FILTERS)}>Reset filters</button>
          <button className="iconbtn" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="sheet-body">
          <h4>Channel</h4>
          <Multi title="Country" facets={fc?.countries} sel={value.countries} onChange={(v) => set("countries", v)}
            fmt={(v) => `${flag(v)} ${countryName(v)}`} />
          <Multi title="Category" facets={fc?.categories} sel={value.categories} onChange={(v) => set("categories", v)} fmt={label} />
          <Multi title="Vendor" facets={fc?.groups} sel={value.groups} onChange={(v) => set("groups", v)} fmt={(v) => (v === "none" ? "No vendor" : v)} />
          <TriRow title="Has guide data" v={value.hasEpg} onChange={(v) => set("hasEpg", v)} />
          <TriRow title="Has logo" v={value.hasLogo} onChange={(v) => set("hasLogo", v)} />

          <h4>On now <span className="muted">— applies to the programme currently playing</span></h4>
          <div className="frow">
            <span>Position</span>
            <Seg v={value.position} opts={[["any", "Any"], ["started", "Just started"], ["ending", "About to end"]]} onChange={(v) => set("position", v)} />
            {value.position !== "any" && (
              <label className="num">
                ≤ <input type="number" min={1} max={120} value={value.posMin} onChange={(e) => set("posMin", Math.max(1, +e.target.value || 5))} /> min
              </label>
            )}
          </div>
          <div className="frow">
            <span>Length</span>
            <Seg v={value.dur.op} opts={[["any", "Any"], ["lt", "Below"], ["gt", "Above"], ["between", "Range"]]}
              onChange={(op) => set("dur", { ...value.dur, op })} />
            {value.dur.op !== "any" && (
              <label className="num">
                <input type="number" min={1} value={value.dur.a} onChange={(e) => set("dur", { ...value.dur, a: +e.target.value || 0 })} />
                {value.dur.op === "between" && (
                  <>
                    –<input type="number" min={1} value={value.dur.b} onChange={(e) => set("dur", { ...value.dur, b: +e.target.value || 0 })} />
                  </>
                )}{" "}
                min
              </label>
            )}
          </div>
          <TriRow title="Has description" v={value.hasDesc} onChange={(v) => set("hasDesc", v)} />
          <Multi title="Type" facets={fc?.kinds} sel={value.kinds} onChange={(v) => set("kinds", v)} fmt={label} chips />
          <Multi title="Genre" facets={fc?.genres} sel={value.genres} onChange={(v) => set("genres", v)} fmt={label} chips />
          <div className="frow">
            <span>Year</span>
            <label className="num">
              <input type="number" placeholder={String(fc?.years?.min ?? "from")} value={value.year.from ?? ""}
                onChange={(e) => set("year", { ...value.year, from: e.target.value ? +e.target.value : null })} />
              –
              <input type="number" placeholder={String(fc?.years?.max ?? "to")} value={value.year.to ?? ""}
                onChange={(e) => set("year", { ...value.year, to: e.target.value ? +e.target.value : null })} />
            </label>
          </div>
        </div>
        <div className="sheet-foot">
          <button className="btn primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}

function Seg<T extends string>({ v, opts, onChange }: { v: T; opts: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="seg">
      {opts.map(([k, l]) => (
        <button key={k} className={v === k ? "on" : ""} onClick={() => onChange(k)}>{l}</button>
      ))}
    </div>
  );
}

function TriRow({ title, v, onChange }: { title: string; v: Tri; onChange: (v: Tri) => void }) {
  return (
    <div className="frow">
      <span>{title}</span>
      <Seg v={v} opts={[["any", "Any"], ["yes", "Yes"], ["no", "No"]]} onChange={onChange} />
    </div>
  );
}

/** Multi-select: chips for short lists, a searchable checklist for long ones. Selected values always stay visible. */
function Multi({ title, facets, sel, onChange, fmt, chips }: {
  title: string; facets?: Facet[]; sel: string[]; onChange: (v: string[]) => void; fmt: (v: string) => string; chips?: boolean;
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const all = facets ?? [];
  const toggle = (v: string) => onChange(sel.includes(v) ? sel.filter((x) => x !== v) : [...sel, v]);
  const ql = q.toLowerCase();
  const shown = all.filter((f) => !ql || fmt(f.v).toLowerCase().includes(ql) || f.v.toLowerCase().includes(ql));
  if (chips || all.length <= 12)
    return (
      <div className="frow wrap">
        <span>{title}</span>
        <div className="chips">
          {all.length === 0 && <span className="muted">—</span>}
          {all.map((f) => (
            <button key={f.v} className={`chip${sel.includes(f.v) ? " on" : ""}`} onClick={() => toggle(f.v)}>
              {fmt(f.v)} <i>{f.n}</i>
            </button>
          ))}
        </div>
      </div>
    );
  return (
    <div className="frow wrap">
      <span>{title}</span>
      <div className="chips">
        {sel.map((v) => (
          <button key={v} className="chip on" onClick={() => toggle(v)}>{fmt(v)} ×</button>
        ))}
        <button className="chip add" onClick={() => setOpen((o) => !o)}>{open ? "Done" : sel.length ? "+ More" : "Choose…"}</button>
      </div>
      {open && (
        <div className="picker">
          <input autoFocus placeholder={`Search ${title.toLowerCase()}…`} value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="picker-list">
            {shown.slice(0, 300).map((f) => (
              <label key={f.v}>
                <input type="checkbox" checked={sel.includes(f.v)} onChange={() => toggle(f.v)} />
                <span>{fmt(f.v)}</span>
                <i>{f.n.toLocaleString()}</i>
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
