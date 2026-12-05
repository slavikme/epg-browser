# EPG Browser

A mobile-first TV guide (EPG) for **thousands of IPTV channels** from any number of XMLTV sources.

- Every channel gets its own **independently scrollable** horizontal timeline. A red line marks *now*, and the programme on now shows **time elapsed / time left**. One **Now** button resets every lane.
- **Instant search** over channel names, current titles and descriptions, in any language. Results are fetched page by page as you scroll, matches are highlighted, and lanes auto-scroll to the matched programme ("Upcoming" mode).
- **Multiple EPG sources** with automatic **merging** of the same channel in the same country. The best source is chosen automatically, and the alternatives are one tap away on the channel page (⇄).
- **Channel brands:** the same channel in different countries (CNN in 27 countries) is one row; tap the flags to expand a lane per country. Your country's lane comes first.
- **Filters** (badge shows how many are on): country, category, group, has guide data, has logo, plus filters on the programme *on now*: about to end / just started (± N min), length, has description, genre, type (movie, series, sports, news…), year. Search and filters also trim the country lanes inside a brand.
- **Sort** by relevance/default, name, category or group (network, e.g. BBC, Sky).
- **Admin** (`/admin`): search any channel, tick brands → *Merge*, *Split out* a country, *Move* a source channel, rename, set category / group, one-tap *Suggestions* for likely matches, and undo any fix. Fixes are stored as overrides and survive every re-import.
- **Logos** (`/admin/logo`): search iptv-org, Wikipedia and Wikimedia Commons (plus Google / Brave with API keys), paste a URL, or upload. Every logo is normalised to a 256×256 WebP in object storage and served from `/img/…`; the browser never loads third-party images.
- All heavy work (download → parse → load → merge → index) runs in a **separate worker container** as tasks with live progress (SSE), cancel and dedupe.

```
┌────────────┐   SSE (task progress)   ┌───────────┐
│  web       │◀──── Redis pub/sub ─────│  worker   │  download · stream-parse XMLTV · COPY
│  Next.js   │                         │  (tasks)  │  merge channels · build search index
└─────┬──────┘                         └─────┬─────┘
      │ guide / channels / sources           │
      ▼                                      ▼
┌────────────┐                         ┌───────────┐
│ PostgreSQL │  structure + guide      │Meilisearch│  programme docs (−3h…+24h),
│            │  (partition per source) │           │  distinct per channel, highlights
└────────────┘                         └───────────┘
```

## Run it

```bash
docker compose up -d --build
open http://localhost:3000
```

On first start the worker seeds **every iptv-epg.org country** (~67 sources, ~26k channels, ~3M programmes; about 15 minutes, then logos are mirrored in the background). Set `SEED_COUNTRIES=il,gb` for a small start. Manage sources under **Settings** (gear icon), or paste any XMLTV URL (plain or `.gz`). Channel categories and networks come from [iptv-org](https://github.com/iptv-org/database), refreshed weekly.

| Service | Port | Purpose |
| --- | --- | --- |
| web | 3000 | Next.js app + API routes |
| worker | – | task runner (the `tasks` table is the queue) |
| postgres | 5432 | sources, channels, variants, programmes, tasks |
| meilisearch | 7700 | multilingual full-text search |
| redis | 6379 | live progress fan-out |
| storage | 9000 | S3-compatible object storage ([RustFS](https://rustfs.com)) for logos; swap for S3/R2 via `S3_*` env |

Optional `.env` (see `.env.example`):
- `ADMIN_TOKEN` protects source and task management.
- `MEILI_MASTER_KEY`.
- `IMG_PROXY_SECRET` signs logo-search thumbnail URLs (random per boot if unset).
- `GOOGLE_CSE_KEY` + `GOOGLE_CSE_CX`, `BRAVE_API_KEY` enable those logo search providers.
- `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_REGION`, `S3_FORCE_PATH_STYLE`.

Worker tuning:
- `RETAIN_PAST_H` / `RETAIN_FUTURE_H` (guide kept, default 24h / 8d)
- `INDEX_PAST_H` / `INDEX_FUTURE_H` (search window, default 3h / 24h)
- `SEED_COUNTRIES`

### Dev

```bash
docker compose up -d postgres meilisearch redis
(cd worker && npm i && npm run dev)
(cd web && npm i && npm run dev)
```

## How it stays fast

**Ingest:**
- The XMLTV file is streamed: gunzip → SAX → batched `COPY` into an unlogged staging table, with backpressure.
- A new per-source partition is built and indexed, then swapped in with `DETACH/ATTACH`.
- Readers never see a half-loaded source.
- The US file (55 MB gz, 517 MB XML, 1M programmes, 12.6k channels) ingests in about 15 s.

**Search:**
- Meilisearch holds one document per programme in a sliding window.
- *On now* is a query-time filter (`start <= now < stop`), and `distinct: cid` collapses results to one hit per channel. Nothing needs re-indexing as the clock moves; the index is rebuilt every 6 h and atomically swapped.
- Measured: 10–70 ms over ~900k events with filters (all 67 countries).

**UI:**
- Rows are virtualised (`@tanstack/react-virtual`), and pages of 50 are fetched only when scrolled near.
- Each lane renders only the programmes within ±(half the viewport + 3h).
- Guide data is fetched in 6 h *time tiles*, coalesced per animation frame into one request per tile.
- Lane scroll positions live in a store outside React, so they survive row recycling.
- Highlights use sentinel characters, never HTML, so EPG text is always rendered as text.

**Merging:**
- Each channel gets a key: `country | normalised name`. Normalisation strips the country prefix ("US - "), diacritics and quality tags (HD/FHD/4K).
- Timeshift (`+1`) and `+` channels are kept distinct.
- The primary variant is the one with the most programmes in the next 24 h, then one with an icon, then source priority.
- Keys are recomputed on every merge, so changing a source's country needs no re-download.
- Channels are grouped into **brands** across countries only when the name is distinctive (has a non-generic word of 3+ letters), so "News 24" in two countries is *not* auto-merged; those show up as admin *Suggestions* instead.
- Admin fixes (`variant_moves`, `channel_edits`, `brand_edits`) are keyed on stable ids and re-applied on every merge. An edit triggers a diff merge that re-indexes only the changed channels (seconds, not minutes).

## Database migrations

Schema changes live in `worker/src/migrations/NNNN_name.sql`. The worker applies pending ones on start, in order, each in a transaction, and records them in `schema_migrations` with a checksum.
- Never edit an applied migration; add the next number instead. The worker refuses to start on a checksum mismatch.
- Data fixes go in migrations too, not in hand-run SQL against a live database.
- `npx tsx src/migrate-cli.ts [--status]` (in `worker/`, with `DATABASE_URL`) runs migrations or shows their status.
- `scripts/test-migrations.sh` verifies them locally against an empty database, a copy of production's schema, and the dev database.

## Deploying to production (NAS)

```bash
scripts/deploy-nas.sh
```

This deploys the committed, pushed `HEAD`. If production has pending migrations, it first runs `scripts/test-migrations.sh` and backs up the production database to `backups/` on the NAS (the last 5 are kept). Then it ships the code with `git archive`, rebuilds, restarts, and checks that the migrations applied and the web UI responds. Production uses `docker-compose.nas.yml` (no internal host ports, `WEB_PORT=8098`, secrets in the NAS's `.env`).

## Deploying the web tier to Vercel

`web/` is a standard Next.js app and is stateless. On Vercel, point `DATABASE_URL`, `MEILI_URL`/`MEILI_MASTER_KEY` and `REDIS_URL` at managed services (e.g. Neon, Meilisearch Cloud, Upstash). The worker is a long-running process, so run it on a container host (Fly.io, Railway, a VM), not on Vercel.

## License

MIT
