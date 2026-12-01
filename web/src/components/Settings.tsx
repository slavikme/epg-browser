"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useTasks } from "@/lib/client/useTasks";
import { adminToken, api } from "@/lib/client/stores";
import { flag } from "@/lib/client/format";
import type { Source, Task } from "@/lib/types";

// Countries published by iptv-epg.org as https://iptv-epg.org/files/epg-<cc>.xml.gz
const CATALOG =
  "al am ar at au ba be bg bo br bs by ca ch cr cz de dk do es fi fr gb ge gr gt hk hn hr hu id il in is it jm lt lu lv me mk mt mx my ni nl no nz pa pl pt py ro rs ru se sg sv th tr tt tw us ve za".split(
    " ",
  );
const catalogUrl = (cc: string) => `https://iptv-epg.org/files/epg-${cc}.xml.gz`;

const LABEL: Record<string, string> = {
  ingest: "Refresh source",
  merge: "Merge channels",
  reindex: "Build search index",
  prune: "Cleanup",
  "delete-source": "Delete source",
};

export function Settings() {
  const [sources, setSources] = useState<Source[]>([]);
  const [authRequired, setAuthRequired] = useState(false);
  const [token, setToken] = useState(() => adminToken.get());
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState({ url: "", name: "", country: "" });
  const { list, live } = useTasks();

  const load = useCallback(async () => {
    setSources(await api<Source[]>("/api/sources"));
  }, []);

  useEffect(() => {
    void api<{ authRequired: boolean }>("/api/config").then((c) => setAuthRequired(c.authRequired));
  }, []);

  // (Re)load sources initially and whenever a task finishes.
  const lastDone = list.find((t) => t.finished_at)?.id;
  useEffect(() => {
    void api<Source[]>("/api/sources").then(setSources);
  }, [lastDone]);

  const run = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const bySource = new Map<number, Task>();
  for (const t of list) if (t.source_id && !bySource.has(t.source_id)) bySource.set(t.source_id, t);
  const have = new Set(sources.map((s) => s.url));

  return (
    <div className="app settings">
      <header className="chhead flat">
        <Link href="/" className="back" aria-label="Back">
          ‹
        </Link>
        <h1>Sources & tasks</h1>
        <span className={`live ${live ? "on" : ""}`}>{live ? "live" : "polling"}</span>
      </header>
      <div className="settings-body">
        {err && <div className="error">{err}</div>}
        <section className="card">
          <h2>Manage</h2>
          <div className="arow">
            <Link className="btn" href="/admin">Fix channels (merge / split / rename / logos)</Link>
          </div>
          <label className="arow">
            <span>My country (shown first in grouped channels)</span>
            <select
              defaultValue={typeof localStorage !== "undefined" ? (localStorage.getItem("epg-country") ?? "") : ""}
              onChange={(e) => (e.target.value ? localStorage.setItem("epg-country", e.target.value) : localStorage.removeItem("epg-country"))}
            >
              <option value="">Auto (browser region)</option>
              {CATALOG.map((cc) => (
                <option key={cc} value={cc}>
                  {flag(cc)} {cc.toUpperCase()}
                </option>
              ))}
            </select>
          </label>
        </section>
        {authRequired && (
          <section className="card">
            <h3>Admin token</h3>
            <p className="muted small">This server requires a token to manage sources.</p>
            <input
              type="password"
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
                adminToken.set(e.target.value);
              }}
              placeholder="ADMIN_TOKEN"
            />
          </section>
        )}

        <section className="card">
          <h3>EPG sources ({sources.length})</h3>
          {sources.map((s) => {
            const t = bySource.get(s.id);
            const busy = t && (t.status === "running" || t.status === "queued");
            return (
              <div key={s.id} className="source">
                <div className="source-top">
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={s.enabled}
                      onChange={(e) =>
                        run(() => api(`/api/sources/${s.id}`, { method: "PATCH", body: JSON.stringify({ enabled: e.target.checked }) }))
                      }
                    />
                    <span />
                  </label>
                  <div className="source-main">
                    <b>
                      {flag(s.country)} {s.name}
                    </b>
                    <span className="muted small ellipsis">{s.url}</span>
                    <span className="muted small">
                      {s.channel_count.toLocaleString()} channels · {s.programme_count.toLocaleString()} programmes
                      {s.last_ingested_at && ` · updated ${new Date(s.last_ingested_at).toLocaleString()}`}
                    </span>
                    {s.last_error && <span className="error small">{s.last_error}</span>}
                  </div>
                </div>
                {busy && t && <TaskBar t={t} />}
                <div className="source-actions">
                  <label className="small muted">
                    country
                    <input
                      className="mini"
                      defaultValue={s.country ?? ""}
                      maxLength={2}
                      onBlur={(e) =>
                        e.target.value !== (s.country ?? "") &&
                        run(() => api(`/api/sources/${s.id}`, { method: "PATCH", body: JSON.stringify({ country: e.target.value.toLowerCase() || null }) }))
                      }
                    />
                  </label>
                  <label className="small muted">
                    priority
                    <input
                      className="mini"
                      type="number"
                      defaultValue={s.priority}
                      onBlur={(e) =>
                        Number(e.target.value) !== s.priority &&
                        run(() => api(`/api/sources/${s.id}`, { method: "PATCH", body: JSON.stringify({ priority: Number(e.target.value) }) }))
                      }
                    />
                  </label>
                  <span className="grow" />
                  <button disabled={!!busy} onClick={() => run(() => api(`/api/sources/${s.id}/refresh`, { method: "POST" }))}>
                    Refresh
                  </button>
                  <button
                    className="danger"
                    onClick={() => confirm(`Delete "${s.name}" and its guide data?`) && run(() => api(`/api/sources/${s.id}`, { method: "DELETE" }))}
                  >
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
        </section>

        <section className="card">
          <h3>Add source</h3>
          <p className="muted small">Any XMLTV URL (plain or .gz). The country is used to merge identical channels across sources.</p>
          <form
            className="addform"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await api("/api/sources", { method: "POST", body: JSON.stringify(form) });
                setForm({ url: "", name: "", country: "" });
              });
            }}
          >
            <input required placeholder="https://…/guide.xml.gz" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
            <div className="row2">
              <input placeholder="Name (optional)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <input placeholder="cc" maxLength={2} className="mini" value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} />
              <button type="submit">Add</button>
            </div>
          </form>
          <h4>iptv-epg.org countries</h4>
          <div className="chips">
            {CATALOG.map((cc) => {
              const added = have.has(catalogUrl(cc));
              return (
                <button
                  key={cc}
                  className={`chip${added ? " on" : ""}`}
                  disabled={added}
                  onClick={() =>
                    run(() =>
                      api("/api/sources", {
                        method: "POST",
                        body: JSON.stringify({ url: catalogUrl(cc), name: `IPTV-EPG.org ${cc.toUpperCase()}`, country: cc }),
                      }),
                    )
                  }
                >
                  {flag(cc)} {cc.toUpperCase()}
                </button>
              );
            })}
          </div>
        </section>

        <section className="card" id="tasks">
          <div className="card-head">
            <h3>Tasks</h3>
            <span className="grow" />
            {(["merge", "reindex", "prune"] as const).map((type) => (
              <button key={type} className="small-btn" onClick={() => run(() => api("/api/tasks", { method: "POST", body: JSON.stringify({ type }) }))}>
                {LABEL[type]}
              </button>
            ))}
          </div>
          {list.length === 0 && <p className="muted small">No recent tasks.</p>}
          {list.map((t) => (
            <div key={t.id} className={`task task-${t.status}`}>
              <div className="task-top">
                <b>{LABEL[t.type] ?? t.type}</b>
                {t.source_id && (
                  <span className="muted small">{sources.find((s) => s.id === t.source_id)?.name ?? `#${t.source_id}`}</span>
                )}
                <span className="grow" />
                <span className={`status ${t.status}`}>{t.status}</span>
                {(t.status === "running" || t.status === "queued") && (
                  <button className="small-btn" onClick={() => run(() => api(`/api/tasks/${t.id}/cancel`, { method: "POST" }))}>
                    Cancel
                  </button>
                )}
              </div>
              {t.status === "running" ? <TaskBar t={t} /> : <div className="muted small">{t.message}</div>}
              {t.error && (
                <details className="small">
                  <summary>error</summary>
                  <pre>{t.error}</pre>
                </details>
              )}
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}

function TaskBar({ t }: { t: Task }) {
  return (
    <div className="taskbar">
      <div className="progress">
        <span style={{ width: `${Math.round(t.progress * 100)}%` }} />
      </div>
      <div className="muted small">
        {t.stage && <b>{t.stage}</b>} {t.message} · {Math.round(t.progress * 100)}%
      </div>
    </div>
  );
}
