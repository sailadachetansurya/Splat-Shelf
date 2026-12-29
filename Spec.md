# SplatShelf — Technical Specification (v1)

> **Principle:** *Make it exist, then make it better.* Favor zero-native-dependency tooling, clean module boundaries, and graceful fallbacks over premature abstraction.

## 1. System Architecture

```
+-------------------------------------------------------------------+
|                      Browser (Vite + React 19 + TS)               |
|                                                                   |
|  +-----------------------+    +--------------------------------+  |
|  |   Three.js WebGL2     |    |      HUD / Drawers / Dialogs   |  |
|  |   SplatScene.ts       |    |  - Hero Black Hole Intro       |  |
|  |  - Gaussian splats    |<-->|  - Search & Warp bar           |  |
|  |  - Two-pass stardust  |    |  - Layout & K-neighbor controls|  |
|  |  - Proximity mesh     |    |  - Book Inspector drawer       |  |
|  |  - ignition/          |    |  - Author Checklist drawer     |  |
|  |    IgnitionSystem.ts  |    |  - JSON Import/Export dialog   |  |
|  |    blackHoleShaders.ts|    |  - Multi-instance Shelf modal  |  |
|  |    IgnitionPostPass.ts|    |  - Bulk Stack editor           |  |
|  +-----------------------+    +--------------------------------+  |
+-----------------------------|-------------------------------------+
                              | REST JSON + SSE + /covers/*
+-----------------------------v-------------------------------------+
|                 Local Backend (Node 24 + node:sqlite)             |
|                                                                   |
|  - server/index.js      HTTP router (static dist + /api + /covers)|
|  - server/db.js         Multi-instance SQLite (AsyncLocalStorage) |
|  - server/seed.js       Idempotent 103-book + 4-stack seed data   |
|  - server/metadata.js   Open Library (+ optional Google Books)    |
|                         proxy, cover downloader, SSE & cache      |
|  - data/splatshelf.db   Default SQLite database file              |
|  - data/instances/      Cloned/isolated shelf instances           |
|  - data/covers/         Cached JPEG/PNG/WebP/uploaded covers      |
+-------------------------------------------------------------------+
```

### Tech Stack Choices
- **Runtime:** Node.js `v24+` (uses built-in `node:sqlite` `DatabaseSync` + built-in `fetch` — zero native C++ addon compilation on Windows).
- **Frontend:** Vite + React 19 + TypeScript + `three` (vanilla Three.js scene controller mounted inside a React wrapper for clean animation loop, shader control, and zero fiber mismatch).
- **Icons & Fonts:** `lucide-react` for crisp minimal icons; `Fraunces` (display serif), `DM Sans` (body sans), and `JetBrains Mono` (tabular mono) via Google Fonts with system fallbacks.
- **Dev Workflow:** `npm run dev` runs Vite dev server (with `/api` and `/covers` proxied to Node server) alongside `node server/index.js`. `npm run build && npm start` serves the production bundle directly from Node on a single port (`http://localhost:4173`).

---

## 2. Data Model (SQLite — `data/splatshelf.db`)

### `books` Table
Stores individual works (read, unread ghost slots, reading, wishlist, or parked mystery clues).

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `TEXT PRIMARY KEY` | Stable slug or UUID (e.g., `pj-01-lightning-thief`) |
| `title` | `TEXT NOT NULL` | Work title |
| `author` | `TEXT NOT NULL` | Primary author name |
| `series` | `TEXT` | Series name (nullable for standalones) |
| `series_index` | `REAL` | Position in series (e.g., `1`, `2`, `6.5`) |
| `series_total` | `INTEGER` | Known total books in series (helps compute ghost progress) |
| `status` | `TEXT NOT NULL` | `'read' \| 'unread' \| 'reading' \| 'mystery'` |
| `year` | `INTEGER` | First publication year (nullable) |
| `isbn` | `TEXT` | Optional ISBN-10/13 for cover lookup |
| `olid` | `TEXT` | Optional Open Library Work/Edition ID |
| `cover_id` | `INTEGER` | Optional Open Library cover ID |
| `cover_path` | `TEXT` | Relative URL under `/covers/...` when cached or uploaded |
| `palette_json` | `TEXT NOT NULL` | JSON array of 4–5 hex colors (dominant saturation-weighted palette) |
| `tags_json` | `TEXT NOT NULL` | JSON array of short tags (pantheon, genre, universe, e.g., `["greek", "mythology"]`) |
| `memory_note` | `TEXT` | Freeform "tip-of-my-tongue" plot fragment or personal note |
| `source` | `TEXT` | `'seed' \| 'author-import' \| 'json-import' \| 'manual'` |
| `created_at` | `TEXT NOT NULL` | ISO timestamp |
| `updated_at` | `TEXT NOT NULL` | ISO timestamp |

### `bulk_stacks` Table
Represents approximate childhood/footnote reading collections without inflating individual book rows.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `TEXT PRIMARY KEY` | Stable slug (e.g., `stack-geronimo`) |
| `name` | `TEXT NOT NULL` | Series / imprint name |
| `author` | `TEXT` | Author or creator |
| `approx_min` | `INTEGER NOT NULL` | Lower estimate |
| `approx_max` | `INTEGER NOT NULL` | Upper estimate |
| `palette_json` | `TEXT NOT NULL` | JSON array of 4–5 hex colors for the swirling splat knot |
| `note` | `TEXT` | Context note |
| `created_at` | `TEXT NOT NULL` | ISO timestamp |

### Indexes
- `idx_books_author` on `books(author)`
- `idx_books_series` on `books(series)`
- `idx_books_status` on `books(status)`

---

## 3. REST API Contract

All JSON endpoints live under `/api/*`. Static cached/uploaded images are served at `/covers/:filename`.

| Method & Path | Purpose |
| --- | --- |
| `GET /api/health` | Health check & counts |
| `GET /api/library` | Returns `{ books, bulkStacks, stats }` (stats: `readCount`, `unreadCount`, `mysteryCount`, `stackMin`, `stackMax`, `withCovers`) |
| `POST /api/books` | Create a single book (auto-generates ID & fallback palette if omitted) |
| `POST /api/books/batch` | Batch create/upsert multiple books (used by Author Checklist drawer) |
| `PATCH /api/books/:id` | Update status, notes, series, tags, palette, cover, etc. |
| `DELETE /api/books/:id` | Delete a book |
| `POST /api/books/:id/cover` | Upload custom cover image (base64 data URL JSON payload, validated mime & <= 6 MB) saved to `data/covers/` |
| `POST /api/books/:id/fetch-cover` | Fetch cover via Open Library → Google Books fallback chain, cache locally, update `cover_path` |
| `POST /api/covers/fetch-missing` | Batch-fetch up to `limit` (default 15) missing covers respectfully with rate throttling; returns summary |
| `POST /api/stacks` / `PATCH /api/stacks/:id` / `DELETE /api/stacks/:id` | Manage bulk footnote stacks |
| `GET /api/authors/search?q=<name>` | Queries Open Library author works (and optionally Google Books if `GOOGLE_BOOKS_API_KEY` env var is set) and returns deduplicated candidate books with `alreadyInLibrary` flags |
| `GET /api/export` | Returns portable JSON snapshot `{ schemaVersion: 1, exportedAt, books, bulkStacks }` |
| `POST /api/import` | Accepts `{ mode: 'merge' \| 'replace', books, bulkStacks }`, validates records, upserts or replaces atomically in SQLite transaction, returns counts |

### Cover & Metadata Fallback Chain
1. Use local `cover_path` if cached on disk under `data/covers/`.
2. For lookup:
   - If `cover_id` exists → `https://covers.openlibrary.org/b/id/{cover_id}-L.jpg?default=false`
   - Else if `isbn` exists → `https://covers.openlibrary.org/b/isbn/{isbn}-L.jpg?default=false`
   - Else search `https://openlibrary.org/search.json?title=...&author=...&limit=3` with proper `User-Agent` header → take `cover_i` or `isbn` → fetch JPEG.
   - Optional fallback: if `process.env.GOOGLE_BOOKS_API_KEY` is configured, query Google Books `volumes` API for `imageLinks.thumbnail`.
3. Save bytes locally to `data/covers/{safe-id}.{ext}` and record `cover_path`.
4. Client extracts a **saturation-weighted 4-color palette** from loaded cover images (via offscreen `<canvas>` downsampled to `48×72` with quantized hue buckets weighted by saturation & luminance), updating both the live splats and persisting via `PATCH /api/books/:id` when a newly fetched cover differs from the seeded palette.
5. If a book has no external cover yet (or network is offline), generate a **crisp procedural Canvas cover texture** (editorial serif title, author, subtle brass rule, series badge, seeded gradient from its palette) so **zero** covers appear broken or blank.

---

## 4. 3D Procedural Gaussian Splat Cloud (`src/scene/SplatScene.ts`)

### Visual Elements
1. **Micro-Cluster Gaussian Splats (per book)**
   - Each individual book spawns **4 anisotropic Gaussian splat billboards** arranged in a tight deterministic micro-cluster (radius ~`0.45–0.9` world units) around its anchor position `p_i`.
   - Each splat takes one color from the book's 4-color palette, its own random elongation ratio (1.1–1.9), rotation angle, and soft falloff `exp(-r^2 / (2 * sigma^2))` computed in a custom GLSL `ShaderMaterial`.
   - Additive/premultiplied blending at controlled low opacity gives dense painterly color clouds without clipping into harsh white.
   - **Bulk footnote stacks** spawn **26 swirling micro-splats** in a dense orbital knot with a warm brass-tinted outer halo.
   - **Unread ghost slots** render as cooler, desaturated faint splats from afar and switch to **dashed/hollow wireframe cover silhouettes** when inside the focus radius.

2. **Proximity Wireframe Mesh (`LineSegments`)**
   - For every anchor node `p_i`, compute its **`k = 3` nearest neighbors** (capped to a max edge length to prevent cross-cloud spikes).
   - Deduplicate undirected edges and build a `BufferGeometry` `LineSegments` mesh with custom per-vertex alpha/color shader:
     - Faint archival slate (`#42506A`, low alpha) in the outer cloud.
     - Gently warms toward the focus anchor's brass/dominant hue inside the outer focus zone (`R_outer`).
     - Smoothly lerps endpoints when the user switches layout modes.

3. **Three Focus-Radius States**
   Let `d = distance(p_i, p_focus)` when a node is anchored (if unfocused, all nodes show as splats + mesh):
   - **Inner zone (`d <= R_inner`)**: micro-cluster splats dissolve (`smoothstep`) into a crisp, camera-facing **billboarded 3D cover card** (aspect `2:3`) with subtle thin-frame edge/shadow. If the book is `unread`, render a translucent **ghosted monochrome silhouette** with a clear `UNREAD` badge on the procedural texture.
   - **Transition band (`R_inner < d < R_outer`)**: smooth cross-fade where splats contract and cover scales up smoothly without popping.
   - **Outer zone (`d >= R_outer`)**: covers hide; books appear as soft micro-cluster splats + distant mesh dots + hairline proximity edges.

4. **Three Swappable Layout Modes**
   Generated deterministically via seeded PRNG so the cloud stays stable between reloads:
   - **`chaos` (Organic Chaos):** 3D spherical distribution with minimum-spacing repulsion passes so clusters never completely overlap.
   - **`clustered` (Soft-Clustered Chaos):** Author + series centroid attractors with organic random jitter—still reads haphazard from afar, but clicking a Percy Jackson book reveals Riordanverse siblings nearby.
   - **`chromatic` (Chromatic Nebula):** Hue angle mapped to azimuth, luminance to elevation, saturation to radial distance, plus soft organic jitter.
   - Switching modes smoothly **interpolates (`lerp`)** node positions, micro-clusters, covers, and wireframe endpoints over ~0.9 seconds.

- **Post-Processing Stack:** `EffectComposer` on an HDR multisampled `HalfFloatType` render target (`samples: 4`): `RenderPass` → `UnrealBloomPass` (`strength = 0.27`, `radius = 0.62`, `threshold = 1.04` to keep cluster hues rich and avoid clipping white) → `IgnitionPostPass` (hero gravitational lensing, faint noise-broken shock refraction, short chromatic aberration burst, single soft flash lift) → `GRAIN_VIGNETTE_SHADER` (animated 35mm monochrome grain + vignette) → `OutputPass` (`ACESFilmicToneMapping`).
- **Two-Pass GPU Stardust Assembly & Swarm:** Pixel-sampled cover point clouds (`14×20 = 280` particles/node via `DataTexture`) animate at `morphSpeed = 1.45` with delayed cover fade-in (`smoothstep(0.58, 0.90, morphProgress)`), delayed hero rectangular border swarm (`smoothstep(0.72, 0.98, morphRaw)`), and delayed neighbor fade-out (`1.0 - smoothstep(0.70, 0.96, morphRaw)`). Shared `BufferGeometry` renders in two isolated passes via `uOnlyHero`: background/neighbors at `renderOrder = 12` (zero bleed-through onto covers) and the active hero at `renderOrder = 305` (`depthTest = false`).
- **Materials & Lighting:** PBR (`map`, Sobel `normalMap`, `roughnessMap`, `aoMap`, low-intensity `PMREMGenerator` space env map, dynamic core `PointLight`) strictly on drifting asteroids and solid explosion debris shards. Gas particles and Gaussian splats remain strictly emissive. Book covers currently retain matte paper `MeshStandardMaterial` (pending optional A/B comparison with `MeshBasicMaterial`).
- **Relativistic Black Hole Hero & Volumetric GPGPU Ignition (`src/scene/ignition/`):**
  - Centered black hole with domain-warped fBM Doppler-beamed accretion disk, thin camera-facing photon ring, and screen-space gravitational lensing.
  - Three clickable/hoverable concentric HUD rings (`Chaos`, `Clustered`, `Chromatic`) synced with keyboard-accessible `aria-pressed` buttons; `"SplatShelf"` bottom-left and `"Ignite galaxy"` centered under the black hole.
  - Single-clock `2.40 s` transition: Implosion (`0.00–0.45 s`), Hold (`0.45–0.55 s`), Detonation (`0.55–0.75 s`), Expansion (`0.75–1.60 s`), Condensation (`1.60–2.40 s`).
  - Auto-scaled GPGPU ping-pong FBOs (`102.4k` Float32 → `50.2k` HalfFloat → `20.7k` fallback), 16 uneven jets, heavy-tailed speed distribution, curl-noise turbulence, exponential drag, 3 layers (velocity-stretched sparks, noise-eroded soft gas, 180 instanced PBR rock shards), and 72 fractured tumbling ring shards. Zero expanding rings, circles, or concentric wavefronts.
  - Trauma-based camera shake + brief FOV punch; any key/click skips immediately to settled state; `prefers-reduced-motion` runs a short crossfade with zero flash/shake/refraction.
- **Post-Ignition Readability:** Softened proximity wireframe mesh opacity (`0.19` idle / `0.085` focused) and dynamic Inspector-width camera target offset so the focused book centers in the unobstructed left viewport area.
- **Living-Motion Roadmap:** Tracked separately in `ambient-life.md` (see `handoff.md`).

### Interaction & UX Guardrails
- **Click-to-anchor, not hover-to-explode:**
  - Hovering displays a subtle floating cursor tooltip (title, author, series progress or stack estimate) and gently pulses the hovered cluster.
  - Clicking an unfocused node **anchors focus** onto it, glides camera smoothly to frame the radius, and unfolds covers inside `R_inner`.
  - Clicking an **unfolded cover card** opens the **Book Inspector Drawer** (or Stack Editor for a bulk stack).
  - Double-click empty space or press `Esc` / `Reset View` to pull back out to the full nebula.
- **Padded screen-space picking:** Pointer raycasting tests screen-space distance to projected anchor coordinates (plus direct mesh hit testing for visible cover cards) so picking tiny distant dots never requires pixel-hunting.
- **Adjustable focus radius slider:** Live slider controlling `R_inner` (with `R_outer = R_inner * 1.45`).
- **Search & Warp:** Matches query across title, author, series, tags, and `memory_note` using forgiving token matching. Non-matching nodes dim to ~10% opacity; pressing Enter or clicking a result glides the camera directly to the top match and anchors it.
- **Reduced motion support:** Respects `prefers-reduced-motion` (faster/direct transitions, disables gentle idle orbital drift).

---

## 5. JSON Import/Export Schema (`schemaVersion: 1`)

```json
{
  "schemaVersion": 1,
  "exportedAt": "2026-12-28T06:00:00.000Z",
  "books": [
    {
      "id": "pj-01-lightning-thief",
      "title": "The Lightning Thief",
      "author": "Rick Riordan",
      "series": "Percy Jackson & the Olympians",
      "seriesIndex": 1,
      "seriesTotal": 7,
      "status": "read",
      "year": 2005,
      "isbn": "9780786838653",
      "tags": ["greek", "mythology", "ya"],
      "memoryNote": "",
      "palette": ["#1E4E79", "#3B9AB2", "#D9A441", "#0F2537"]
    }
  ],
  "bulkStacks": [
    {
      "id": "stack-geronimo",
      "name": "Geronimo Stilton",
      "author": "Elisabetta Dami",
      "approxMin": 20,
      "approxMax": 35,
      "note": "Childhood stack",
      "palette": ["#E69F00", "#D55E00", "#56B4E9", "#F0E442"]
    }
  ]
}
```

Import accepts either a full snapshot object (`{ books, bulkStacks }`) or a bare array of book objects, validates required `title` and `author` fields, previews counts before committing, and lets the user choose **Merge** (upsert by `id` or normalized `title + author`) or **Replace** (clear and restore).

---

## 6. Verification Checklist (v1 Done Criteria)

1. `npm run build` succeeds cleanly with zero TypeScript or Vite errors.
2. Fresh start auto-initializes `data/splatshelf.db` and seeds **103 read books**, unread ghost slots, **1 mystery clue**, and **4 bulk stacks**.
3. API smoke checks pass for `/api/health`, `/api/library`, `/api/export`, `/api/books` CRUD, `/api/import` merge, and `/api/authors/search`.
4. Live browser inspection confirms:
   - Full-bleed 3D Gaussian micro-cluster cloud renders cleanly on midnight background with proximity wireframe mesh.
   - Clicking a node smoothly anchors focus and unfolds crisp covers (including ghosted unread siblings).
   - Switching between **Chaos**, **Clustered**, and **Chromatic** animates smoothly.
   - Search & Warp finds memory clues (e.g., `"chopper"`) and highlights/focuses the match.
   - Author Checklist drawer opens and imports a selection; JSON modal exports and previews imports cleanly.
   - No console errors, legible typography, clean HUD spacing on desktop and narrow viewports.
