"use client";
import { useSyncExternalStore } from "react";
import type { Prog } from "../types";

// ---------------------------------------------------------------- tiny emitter
type Fn = () => void;
function emitter() {
  const subs = new Set<Fn>();
  return {
    sub(fn: Fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    emit() {
      for (const f of subs) f();
    },
  };
}

// ---------------------------------------------------------------- "now" clock (shared, 15s tick)
let nowMs = Date.now();
const nowE = emitter();
if (typeof window !== "undefined") {
  setInterval(() => {
    nowMs = Date.now();
    nowE.emit();
  }, 15_000);
}
export const getNow = () => nowMs;
export const useNow = () => useSyncExternalStore(nowE.sub, getNow, getNow);
export const onTick = nowE.sub;

// ---------------------------------------------------------------- per-lane scroll offsets
// Kept outside React: virtualised rows unmount, but each channel's lane remembers where
// it was scrolled to as an offset (ms) from "now". No entry = following "now".
const offsets = new Map<string, number>();
const offsetsE = emitter();
const applyE = emitter();
export const laneOffsets = {
  get: (id: string) => offsets.get(id),
  set(id: string, ms: number) {
    const had = offsets.size;
    if (Math.abs(ms) < 90_000) offsets.delete(id);
    else offsets.set(id, ms);
    if (had !== offsets.size) offsetsE.emit();
  },
  /** Set programmatically (search auto-scroll) and ask mounted lanes to re-apply. */
  setMany(entries: [string, number | null][]) {
    for (const [id, ms] of entries) {
      if (ms == null) offsets.delete(id);
      else offsets.set(id, ms);
    }
    offsetsE.emit();
    applyE.emit();
  },
  resetAll() {
    offsets.clear();
    ruler.set(null);
    offsetsE.emit();
    applyE.emit();
  },
  size: () => offsets.size,
  onApply: applyE.sub,
};
export const useAnyOffset = () =>
  useSyncExternalStore(offsetsE.sub, () => offsets.size > 0, () => false);

// ---------------------------------------------------------------- time ruler
// Lanes scroll independently, so the header ruler shows the time scale of the lane the
// user last dragged (null = centred on "now", like every lane after a reset).
let rulerT: number | null = null;
const rulerE = emitter();
export const ruler = {
  set(t: number | null) {
    if (t === rulerT) return;
    rulerT = t;
    rulerE.emit();
  },
};
export const useRulerT = () => useSyncExternalStore(rulerE.sub, () => rulerT, () => null);

// ---------------------------------------------------------------- guide tiles (6h)
// Rows ask for the tiles overlapping their viewport; requests made in the same frame are
// coalesced into one POST per tile containing every channel that needs it.
export const TILE = 6 * 3600_000;
const progs = new Map<string, Map<number, Prog>>(); // cid → start → prog
const sorted = new Map<string, Prog[]>();
const loaded = new Set<string>(); // `${cid}|${tile}`
const inflight = new Set<string>();
const guideE = new Map<string, Set<Fn>>();
let queue = new Map<number, Set<string>>(); // tile → cids
let scheduled = false;

function notify(cid: string) {
  sorted.delete(cid);
  guideE.get(cid)?.forEach((f) => f());
}

async function flush() {
  scheduled = false;
  const q = queue;
  queue = new Map();
  await Promise.all(
    [...q].map(async ([tile, cids]) => {
      const ids = [...cids];
      for (let i = 0; i < ids.length; i += 150) {
        const chunk = ids.slice(i, i + 150);
        try {
          const res = await fetch("/api/guide", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ids: chunk, from: tile * TILE, to: (tile + 1) * TILE }),
          });
          const data = (await res.json()) as Record<string, Prog[]>;
          for (const cid of chunk) {
            const m = progs.get(cid) ?? new Map();
            for (const p of data[cid] ?? []) m.set(p.s, p);
            progs.set(cid, m);
            loaded.add(`${cid}|${tile}`);
            notify(cid);
          }
        } catch {
          /* leave unloaded; a later scroll retries */
        } finally {
          for (const cid of chunk) inflight.delete(`${cid}|${tile}`);
        }
      }
    }),
  );
}

export function requestTiles(cid: string, from: number, to: number) {
  for (let t = Math.floor(from / TILE); t <= Math.floor(to / TILE); t++) {
    const k = `${cid}|${t}`;
    if (loaded.has(k) || inflight.has(k)) continue;
    inflight.add(k);
    let s = queue.get(t);
    if (!s) queue.set(t, (s = new Set()));
    s.add(cid);
  }
  if (!scheduled && queue.size) {
    scheduled = true;
    requestAnimationFrame(() => void flush());
  }
}

export const hasGuide = (cid: string) => progs.has(cid);
const EMPTY: Prog[] = [];
export function getGuide(cid: string): Prog[] {
  let s = sorted.get(cid);
  if (!s) {
    const m = progs.get(cid);
    if (!m) return EMPTY;
    s = [...m.values()].sort((a, b) => a.s - b.s);
    sorted.set(cid, s);
  }
  return s;
}
export function useGuide(cid: string): Prog[] {
  return useSyncExternalStore(
    (fn) => {
      let s = guideE.get(cid);
      if (!s) guideE.set(cid, (s = new Set()));
      s.add(fn);
      return () => void s!.delete(fn);
    },
    () => getGuide(cid),
    () => EMPTY,
  );
}

// ---------------------------------------------------------------- admin token
export const adminToken = {
  get: () => (typeof localStorage === "undefined" ? "" : (localStorage.getItem("epg-admin-token") ?? "")),
  set: (v: string) => localStorage.setItem("epg-admin-token", v),
};
export async function api<T = unknown>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "content-type": "application/json", "x-admin-token": adminToken.get(), ...(init.headers ?? {}) },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
  return body as T;
}
