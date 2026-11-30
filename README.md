# EPG Browser

A mobile-first TV guide (EPG) for **thousands of IPTV channels** from any number of XMLTV sources.

- Every channel gets its own **independently scrollable** horizontal timeline. A red line marks *now*, and the programme on now shows **time elapsed / time left**. One **Now** button resets every lane.
- **Instant search** over channel names, current titles and descriptions, in any language. Results are fetched page by page as you scroll, matches are highlighted, and lanes auto-scroll to the matched programme ("Upcoming" mode).
- **Multiple EPG sources** with automatic **merging** of the same channel in the same country. The best source is chosen automatically, and the alternatives are one tap away on the channel page (⇄).
- All heavy work (download → parse → load → merge → index) runs in a **separate worker container** as tasks with live progress (SSE), cancel and dedupe.

```
┌────────────┐   SSE (task progress)   ┌───────────┐
│  web       │◀──── Redis pub/sub ─────│  worker   │  download · stream-parse XMLTV · COPY
│  Next.js   │                         │  (tasks)  │  merge channels · build search index
└─────┬──────┘                         └─────┬─────┘
      │ guide / channels / sources           │
      ▼                                      ▼
┌────────────┐                         ┌───────────┐
│ PostgreSQL │  structure + guide      │Meilisearch│  programme docs (−6h…+36h),
│            │  (partition per source) │           │  distinct per channel, highlights
└────────────┘                         └───────────┘
```

## Run it

```bash
docker compose up -d --build
open http://localhost:3000
```

On first start the worker seeds two small sources (iptv-epg.org IL and GB) and ingests them. Add more under **Settings** (gear icon). That screen has one-tap chips for all ~65 iptv-epg.org countries, or you can paste any XMLTV URL (plain or `.gz`).

| Service | Port | Purpose |
| --- | --- | --- |
| web | 3000 | Next.js app + API routes |
| worker | – | task runner (the `tasks` table is the queue) |
| postgres | 5432 | sources, channels, variants, programmes, tasks |
| meilisearch | 7700 | multilingual full-text search |
| redis | 6379 | live progress fan-out |

Optional `.env` (see `.env.example`):
- `ADMIN_TOKEN` protects source and task management.
- `MEILI_MASTER_KEY`.

Worker tuning:
- `RETAIN_PAST_H` / `RETAIN_FUTURE_H` (guide kept, default 24h / 8d)
- `INDEX_PAST_H` / `INDEX_FUTURE_H` (search window, default 6h / 36h)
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
- Measured: 2–12 ms over ~290k events.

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

## Deploying the web tier to Vercel

`web/` is a standard Next.js app and is stateless. On Vercel, point `DATABASE_URL`, `MEILI_URL`/`MEILI_MASTER_KEY` and `REDIS_URL` at managed services (e.g. Neon, Meilisearch Cloud, Upstash). The worker is a long-running process, so run it on a container host (Fly.io, Railway, a VM), not on Vercel.

## License

MIT
