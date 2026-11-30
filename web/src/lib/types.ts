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
