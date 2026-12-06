export type ChannelRow = {
  id: string;
  name: string;
  icon: string | null;
  country: string | null;
  variants: number;
  /** Present for search hits. Strings contain \u0001…\u0002 highlight sentinels. */
  hl?: { ch?: string; title?: string; desc?: string };
  /** Present for search hits: the matched programme (epoch ms). */
  ev?: { start: number; stop: number; title: string };
};

export type Page<T> = { items: T[]; total: number; ms?: number };

/** Programme, times as epoch ms. */
export type Prog = { s: number; e: number; t: string; d?: string | null; c?: string | null };

export type Variant = {
  id: number;
  name: string;
  icon: string | null;
  source: string;
  sourceId: number;
  coverage: number;
  primary: boolean;
};

export type ChannelDetail = {
  id: string;
  name: string;
  icon: string | null;
  country: string | null;
  variants: Variant[];
};

export type Source = {
  id: number;
  name: string;
  url: string;
  country: string | null;
  priority: number;
  enabled: boolean;
  refresh_hours: number;
  last_ingested_at: string | null;
  last_error: string | null;
  channel_count: number;
  programme_count: number;
};

export type Task = {
  id: number;
  type: string;
  source_id: number | null;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  stage: string | null;
  progress: number;
  message: string | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

// ---------------------------------------------------------------- brands + filters
/** A brand row in the guide: one channel across countries; `lanes` are the matching countries. */
export type BrandRow = {
  /** Vendor set by hand (brand_edits.grp): rows of one vendor are listed together under a label. */
  vendor?: string | null;
  id: string;
  name: string;
  icon: string | null;
  category: string | null;
  grp: string | null;
  countries: string[];
  lanes: ChannelRow[];
};

export type Tri = "any" | "yes" | "no";
export type Filters = {
  countries: string[];
  categories: string[];
  groups: string[];
  hasEpg: Tri;
  hasLogo: Tri;
  // Event filters: they apply to the programme on now.
  position: "any" | "ending" | "started";
  posMin: number;
  dur: { op: "any" | "lt" | "gt" | "between"; a: number; b: number };
  hasDesc: Tri;
  genres: string[];
  kinds: string[];
  year: { from: number | null; to: number | null };
};
export type SortKey = "default" | "name" | "category" | "group";

export const DEFAULT_FILTERS: Filters = {
  countries: [], categories: [], groups: [], hasEpg: "any", hasLogo: "any",
  position: "any", posMin: 5, dur: { op: "any", a: 30, b: 120 }, hasDesc: "any", genres: [], kinds: [],
  year: { from: null, to: null },
};

export const eventFilterCount = (f: Filters) =>
  +(f.position !== "any") + +(f.dur.op !== "any") + +(f.hasDesc !== "any") + +!!f.genres.length + +!!f.kinds.length +
  +(f.year.from != null || f.year.to != null);
export const filterCount = (f: Filters) =>
  +!!f.countries.length + +!!f.categories.length + +!!f.groups.length + +(f.hasEpg !== "any") + +(f.hasLogo !== "any") +
  eventFilterCount(f);

export type Facet = { v: string; n: number };
export type Facets = {
  countries: Facet[]; categories: Facet[]; groups: Facet[]; genres: Facet[]; kinds: Facet[];
  years: { min: number; max: number } | null;
};
