import type { ReactNode } from "react";

export const hhmm = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

export function dur(ms: number) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

export function dayLabel(ms: number) {
  const d = new Date(ms);
  const today = new Date();
  const diff = Math.round((new Date(d.toDateString()).getTime() - new Date(today.toDateString()).getTime()) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "short" });
}

export function flag(country: string | null | undefined) {
  if (!country || country.length !== 2 || country === "xx") return "";
  const cc = country === "uk" ? "GB" : country.toUpperCase();
  return String.fromCodePoint(...[...cc].map((c) => 0x1f1a5 + c.charCodeAt(0)));
}

/**
 * Renders Meilisearch-highlighted text. Highlights arrive wrapped in \u0001…\u0002 sentinels
 * (never HTML), so untrusted EPG text is always rendered as text nodes.
 */
export function Hl({ text, fallback }: { text?: string | null; fallback?: string | null }): ReactNode {
  const s = text ?? fallback ?? "";
  if (!s.includes("\u0001")) return s;
  const out: ReactNode[] = [];
  let i = 0;
  for (const part of s.split("\u0001")) {
    if (i++ === 0) {
      out.push(part);
      continue;
    }
    const [m, rest = ""] = part.split("\u0002");
    out.push(<mark key={i}>{m}</mark>, rest);
  }
  return out;
}

export const hasMark = (s?: string | null) => !!s && s.includes("\u0001");

/** Drop a redundant leading country code ("US - ESPN" → "ESPN"); works on highlighted strings too. */
export function cleanName<T extends string | undefined | null>(name: T, country: string | null | undefined): T {
  if (!name) return name;
  const cc = (country ?? "").toUpperCase();
  if (cc.length !== 2) return name;
  const alt = cc === "GB" ? "UK" : cc;
  return (name as string).replace(new RegExp(`^[\u0001\u0002]*(${cc}|${alt})[\u0001\u0002]*\\s*[-:|]\\s*`, "i"), "")
    .replace(new RegExp(`\\.(${cc}|${alt})$`, "i"), "") as T; // "Eurosport.il" → "Eurosport"
}
