"use client";
import { useEffect, useState } from "react";
import { ChanTile } from "./ChannelIcon";
import { adminToken, api } from "@/lib/client/stores";
import { label as fmt } from "@/lib/client/format";
import type { BrandRow, Facets } from "@/lib/types";

export type BulkAction = "category" | "group" | "merge" | "logo" | "reset";
export const BULK_ACTIONS: { id: BulkAction; label: string; min?: number }[] = [
  { id: "category", label: "Set category" },
  { id: "merge", label: "Group as one channel", min: 2 },
  { id: "group", label: "Set vendor" },
  { id: "logo", label: "Remove custom logo" },
  { id: "reset", label: "Undo all manual edits" },
];
const HELP: Record<BulkAction, string> = {
  category: "Sets the category of each selected channel (all its countries). Leave empty to go back to the automatic category.",
  group: "Sets the vendor (the network that owns these separate channels, e.g. AMC, 4 fun) used for the Vendor sort and filter. Pick one of the selected names, or Custom to type any name; Automatic clears it.",
  merge: "Makes the selected channels one channel: one row, with each of them as a lane (per country, city or time zone). Pick the row's name; the logo comes from the channel marked as main. Undo it per channel in Admin.",
  logo: "Removes logos set by hand; each channel falls back to its source or iptv-org logo.",
  reset: "Removes every manual fix (name, category, group, logo) stored for these channels. Merges are undone per channel in Admin.",
};

/** Explains a bulk action, lists the affected channels with their current value, and applies it in one request. */
export function BulkModal({ action, rows, onClose, onDone }: { action: BulkAction; rows: BrandRow[]; onClose: () => void; onDone: (msg: string) => void }) {
  const [value, setValue] = useState("");
  const [target, setTarget] = useState(rows[0]?.id ?? "");
  const [fc, setFc] = useState<Facets | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [needToken, setNeedToken] = useState(false);
  const [token, setToken] = useState(() => adminToken.get());
  // Group: pick one of the selected channels' names, or type a custom one.
  const names = [...new Set(rows.map((r) => r.name.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const [custom, setCustom] = useState(false);
  // Name suggestions come from /api/facets (built over every channel): fetch them only when a text box needs them.
  const wantFacets = action === "category" || (action === "group" && custom);
  useEffect(() => {
    if (wantFacets && !fc) fetch("/api/facets").then((r) => r.json()).then(setFc).catch(() => {});
  }, [wantFacets, fc]);
  const meta = BULK_ACTIONS.find((a) => a.id === action)!;
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [action, onClose]);

  const current = (b: BrandRow) =>
    action === "category" ? (b.category ? fmt(b.category) : "—") : action === "group" ? (b.grp ?? "—") : action === "merge" ? `${b.lanes.length} lane${b.lanes.length === 1 ? "" : "s"}` : null;
  const tooFew = (meta.min ?? 1) > rows.length;

  const apply = async () => {
    const v = value.trim() || null;
    const main = rows.find((r) => r.id === target);
    const ops =
      action === "merge"
        ? [{ op: "merge-brands", target, brands: rows.map((r) => r.id) }, ...(v && v !== main?.name ? [{ op: "brand", id: target, name: v }] : [])]
      : action === "reset" ? rows.map((r) => ({ op: "reset", kind: "brand", id: r.id }))
      : rows.map((r) => ({ op: "brand", id: r.id, ...(action === "category" ? { category: v } : action === "group" ? { grp: v } : { logo: null }) }));
    setBusy(true);
    setErr(null);
    try {
      await api("/api/admin/edit", { method: "POST", body: JSON.stringify({ op: "bulk", ops }) });
      onDone(`${meta.label}: ${rows.length} channel${rows.length === 1 ? "" : "s"} — applying, the list refreshes in a few seconds.`);
    } catch (e) {
      const m = (e as Error).message;
      if (/admin token/i.test(m)) setNeedToken(true);
      setErr(m);
      setBusy(false);
    }
  };

  const list = action === "category" ? fc?.categories : action === "group" ? fc?.groups : undefined;
  return (
    <div className="sheet-bg modal-bg" onClick={onClose}>
      <div className="sheet modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={meta.label}>
        <div className="sheet-head">
          <b>{meta.label}</b>
          <button className="iconbtn" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="sheet-body">
          <p className="muted">{HELP[action]}</p>
          <p>Applies to <b>{rows.length}</b> channel{rows.length === 1 ? "" : "s"}.</p>
          {(action === "group" || action === "merge") && (
            <label className="frow col">
              <span>{action === "merge" ? "Channel name" : "New vendor"}</span>
              <select className="inline wide" value={custom ? "\u0000custom" : value}
                onChange={(e) => { const v = e.target.value; if (v === "\u0000custom") { setCustom(true); setValue(""); } else { setCustom(false); setValue(v); } }}>
                <option value="">{action === "merge" ? "— Name of the main channel —" : "— Automatic (clear) —"}</option>
                {names.map((n) => <option key={n} value={n}>{n}</option>)}
                <option value={"\u0000custom"}>Custom…</option>
              </select>
              {custom && (
                <input className="inline wide" list="bulk-values" value={value} onChange={(e) => setValue(e.target.value)} placeholder={action === "merge" ? "Type the channel name, e.g. 10 Comedy Peach" : "Type a vendor, e.g. AMC"} />
              )}
              <datalist id="bulk-values">{fc?.groups?.filter((f) => f.v !== "none").map((f) => <option key={f.v} value={f.v} />)}</datalist>
            </label>
          )}
          {action === "category" && (
            <label className="frow col">
              <span>New category</span>
              <input className="inline wide" style={{ background: "var(--bg)", borderColor: "var(--line)" }} list="bulk-values" value={value}
                onChange={(e) => setValue(e.target.value)} placeholder={action === "category" ? "e.g. news" : "e.g. BBC"} />
              <datalist id="bulk-values">{list?.filter((f) => f.v !== "none").map((f) => <option key={f.v} value={f.v} />)}</datalist>
            </label>
          )}
          {action === "merge" && <p className="muted small">Main channel (its logo is kept):</p>}
          {tooFew && <p className="error">Select at least {meta.min} channels for this action.</p>}
          <div className="bulk-list">
            {rows.map((b) => (
              <label key={b.id} className="bulk-item">
                {action === "merge" && <input type="radio" name="keep" checked={target === b.id} onChange={() => setTarget(b.id)} />}
                <ChanTile src={b.icon} name={b.name} size={36} />
                <span className="grow ellipsis" dir="auto">{b.name}</span>
                {current(b) != null && <span className="muted small">{current(b)}</span>}
              </label>
            ))}
          </div>
          {err && <p className="error">{err}</p>}
          {needToken && (
            <label className="frow col">
              <span>Admin token (saved in this browser)</span>
              <input className="inline wide" type="password" autoComplete="current-password" value={token}
                onChange={(e) => { setToken(e.target.value); adminToken.set(e.target.value); }} placeholder="Paste the ADMIN_TOKEN" />
            </label>
          )}
        </div>
        <div className="sheet-foot">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || tooFew || (needToken && !token) || (action === "group" && custom && !value.trim())} onClick={apply}>{busy ? "Applying…" : "Apply"}</button>
        </div>
      </div>
    </div>
  );
}
