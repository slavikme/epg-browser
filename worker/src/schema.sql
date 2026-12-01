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

-- ---------------------------------------------------------------- v2: brands, metadata, edits, logos
ALTER TABLE programmes ADD COLUMN IF NOT EXISTS genres text[];     -- canonical genres (see genres.ts)
ALTER TABLE programmes ADD COLUMN IF NOT EXISTS year int;          -- XMLTV <date> (production year)
ALTER TABLE programmes ADD COLUMN IF NOT EXISTS kind text;         -- movie|series|sports|news|other
ALTER TABLE programmes ADD COLUMN IF NOT EXISTS sub_title text;

ALTER TABLE src_channels ADD COLUMN IF NOT EXISTS top_genre text;  -- most common genre in the next 48h

ALTER TABLE channels ADD COLUMN IF NOT EXISTS brand_id text;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS category text;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS grp text;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS logo text;           -- object-storage key (served via /img/<key>)
ALTER TABLE channels ADD COLUMN IF NOT EXISTS has_epg boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS channels_brand ON channels(brand_id);

-- One row per brand: the same channel across countries ("CNN" → us, il, gb lanes).
CREATE TABLE IF NOT EXISTS brands (
  id        text PRIMARY KEY,
  name      text NOT NULL,
  category  text,
  grp       text,
  logo      text,
  countries text[] NOT NULL DEFAULT '{}',
  rank      int NOT NULL DEFAULT 0
);

-- Admin edits. Keyed on stable ids so every merge re-applies them.
CREATE TABLE IF NOT EXISTS variant_moves (       -- move one source's channel into another channel
  source_id int NOT NULL,
  xml_id    text NOT NULL,
  channel_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_id, xml_id)
);
CREATE TABLE IF NOT EXISTS channel_edits (
  channel_id text PRIMARY KEY,
  name      text,
  category  text,
  grp       text,
  logo      text,
  brand_id  text,                                -- move this channel into a brand (merge / split)
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS brand_edits (
  brand_id  text PRIMARY KEY,
  name      text,
  category  text,
  grp       text,
  logo      text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Mirrored logos: every remote icon is fetched once, normalised and stored in object storage.
CREATE TABLE IF NOT EXISTS images (
  src_url   text PRIMARY KEY,
  key       text,
  status    text NOT NULL DEFAULT 'pending',      -- pending|ok|failed
  error     text,
  tries     int NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- iptv-org channel database (categories / network), matched by xml id or country + name.
CREATE TABLE IF NOT EXISTS iptvorg (
  id        text PRIMARY KEY,
  country   text,
  name      text,
  keys      text[],
  categories text[],
  network   text,
  logo      text
);
CREATE INDEX IF NOT EXISTS iptvorg_keys ON iptvorg USING gin(keys);

-- Tasks may carry a payload (e.g. which logo to process); those are not deduped.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS payload jsonb;
DROP INDEX IF EXISTS tasks_active_unique;
CREATE UNIQUE INDEX IF NOT EXISTS tasks_active_unique2 ON tasks(type, coalesce(source_id, 0))
  WHERE status IN ('queued', 'running') AND payload IS NULL;

CREATE TABLE IF NOT EXISTS dismissed_suggestions (key text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
