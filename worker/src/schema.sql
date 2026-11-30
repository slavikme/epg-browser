-- Idempotent schema. Structure lives in Postgres; full-text search lives in Meilisearch.
CREATE TABLE IF NOT EXISTS sources (
  id              serial PRIMARY KEY,
  name            text NOT NULL,
  url             text NOT NULL UNIQUE,
  country         text,                       -- ISO 3166-1 alpha-2, lower case; null = unknown
  priority        int  NOT NULL DEFAULT 100,  -- lower wins on merge ties
  enabled         boolean NOT NULL DEFAULT true,
  refresh_hours   int  NOT NULL DEFAULT 12,
  etag            text,
  last_modified   text,
  last_ingested_at timestamptz,
  last_error      text,
  channel_count   int NOT NULL DEFAULT 0,
  programme_count int NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- One row per <channel> per source (a "variant").
CREATE TABLE IF NOT EXISTS src_channels (
  id         bigserial PRIMARY KEY,
  source_id  int  NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  xml_id     text NOT NULL,
  name       text NOT NULL,
  icon       text,
  country    text,
  norm_key   text NOT NULL,
  canonical_id text,
  coverage   int NOT NULL DEFAULT 0,          -- programmes in the next 24h, used to pick the primary
  UNIQUE (source_id, xml_id)
);
CREATE INDEX IF NOT EXISTS src_channels_canon ON src_channels(canonical_id);

-- Merged channels shown in the UI.
CREATE TABLE IF NOT EXISTS channels (
  id          text PRIMARY KEY,                -- country|normkey
  name        text NOT NULL,
  icon        text,
  country     text,
  primary_variant bigint,
  variant_count int NOT NULL DEFAULT 1,
  rank        int NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS channels_rank ON channels(rank, name, id);

-- Programmes, partitioned by source so a re-ingest can swap a whole partition atomically.
CREATE TABLE IF NOT EXISTS programmes (
  source_id   int NOT NULL,
  variant_id  bigint NOT NULL,
  start_at    timestamptz NOT NULL,
  stop_at     timestamptz NOT NULL,
  title       text NOT NULL,
  descr       text,
  category    text
) PARTITION BY LIST (source_id);

CREATE TABLE IF NOT EXISTS tasks (
  id          bigserial PRIMARY KEY,
  type        text NOT NULL,
  source_id   int,
  status      text NOT NULL DEFAULT 'queued',  -- queued|running|done|failed|cancelled
  stage       text,
  progress    real NOT NULL DEFAULT 0,          -- 0..1
  message     text,
  error       text,
  cancel_requested boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  started_at  timestamptz,
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS tasks_recent ON tasks(created_at DESC);
-- At most one queued/running task per (type, source).
CREATE UNIQUE INDEX IF NOT EXISTS tasks_active_unique ON tasks(type, coalesce(source_id, 0))
  WHERE status IN ('queued', 'running');
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS force boolean NOT NULL DEFAULT false;
