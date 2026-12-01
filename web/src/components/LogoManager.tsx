"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ChannelIcon } from "./ChannelIcon";
import { TaskPill } from "./TaskPill";
import { adminToken, api } from "@/lib/client/stores";

type Result = { url: string; thumb: string; title: string; w?: number; h?: number; provider: string };
type Prov = { id: string; label: string; enabled: boolean };

/**
 * Pick a logo for a brand or country channel: search several image sources, paste a URL, or upload.
 * The worker downloads it server-side, normalises it to a 256×256 WebP and stores it in object storage;
 * the browser only ever loads same-origin images (search thumbnails go through a signed proxy).
 */
export function LogoManager() {
  const sp = useSearchParams();
  const kind = sp.get("kind") === "channel" ? "channel" : "brand";
  const id = sp.get("id") ?? "";
  const name = sp.get("name") ?? id;
  const icon = sp.get("icon");
  const [q, setQ] = useState(name);
  const [prov, setProv] = useState("all");
  const [provs, setProvs] = useState<Prov[]>([]);
  const [res, setRes] = useState<Result[]>([]);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [url, setUrl] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const target = { kind, id };

  const search = async () => {
    setLoading(true);
    try {
      const d = await api<{ providers: Prov[]; results: Result[]; errors?: Record<string, string> }>(
        `/api/admin/logo/search?q=${encodeURIComponent(q)}&provider=${prov}`,
      );
      setProvs(d.providers);
      setRes(d.results);
      setErrs(d.errors ?? {});
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    if (q) void search();
  }, [prov]); // eslint-disable-line react-hooks/exhaustive-deps

  const use = async (u: string) => {
    try {
      await api("/api/admin/logo", { method: "POST", body: JSON.stringify({ url: u, target }) });
      setMsg("Logo queued — it will appear once processed.");
    } catch (e) {
      setMsg(`Failed: ${(e as Error).message}`);
    }
  };
  const upload = async (f: File) => {
    const fd = new FormData();
    fd.set("file", f);
    fd.set("kind", kind);
    fd.set("id", id);
    const r = await fetch("/api/admin/logo/upload", { method: "POST", body: fd, headers: { "x-admin-token": adminToken.get() } });
    const b = await r.json().catch(() => ({}));
    setMsg(r.ok ? "Uploaded — processing…" : `Failed: ${b.error ?? r.status}`);
  };
  const remove = async () => {
    await api("/api/admin/edit", { method: "POST", body: JSON.stringify({ op: kind, id, logo: null }) });
    setMsg("Custom logo removed.");
  };

  return (
    <div className="app admin">
      <header className="topbar">
        <Link href="/admin" className="iconbtn" aria-label="Back">‹</Link>
        <ChannelIcon src={icon} name={name} size={32} />
        <div className="brand ellipsis">Logo · {name}</div>
        <div className="grow" />
        <TaskPill />
      </header>
      {msg && <div className="toast" onClick={() => setMsg(null)}>{msg}</div>}
      <div className="admin-body">
        <div className="logo-tools">
          <form className="search admin-search" onSubmit={(e) => { e.preventDefault(); void search(); }}>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search images…" />
            <button className="btn primary" disabled={loading}>{loading ? "…" : "Search"}</button>
          </form>
          <div className="seg wrap">
            <button className={prov === "all" ? "on" : ""} onClick={() => setProv("all")}>All</button>
            {provs.map((p) => (
              <button key={p.id} className={prov === p.id ? "on" : ""} disabled={!p.enabled} onClick={() => setProv(p.id)}
                title={p.enabled ? undefined : "Needs an API key (see README)"}>{p.label}</button>
            ))}
          </div>
          <form className="arow" onSubmit={(e) => { e.preventDefault(); if (url) void use(url); }}>
            <input className="inline wide" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="…or paste an image URL" />
            <button className="btn" disabled={!url}>Use URL</button>
          </form>
          <div className="arow">
            <label className="btn">
              Upload file
              <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            </label>
            {icon && <button className="btn" onClick={remove}>Remove custom logo</button>}
          </div>
        </div>
        {Object.entries(errs).map(([p, e]) => <p key={p} className="muted small">{p}: {e}</p>)}
        <div className="logo-grid">
          {res.map((r, i) => (
            <button key={i} className="logo-cell" onClick={() => use(r.url)} title={`${r.title} · ${r.provider}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={r.thumb} alt="" loading="lazy" />
              <span className="ellipsis">{r.title}</span>
              <i>{r.provider}{r.w ? ` · ${r.w}×${r.h}` : ""}</i>
            </button>
          ))}
          {!loading && !res.length && <p className="muted">No results yet.</p>}
        </div>
      </div>
    </div>
  );
}
