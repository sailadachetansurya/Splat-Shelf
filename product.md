# SplatShelf — Product Definition

> **Guiding principle:** *Make it exist, then make it better.* Ship a complete, tactile, locally runnable v1 first—seeded with your real 103-book tally—then iterate on visual polish, richer metadata, and deeper discovery.

## 1. Vision & Thesis

**SplatShelf** is a personal, cover-first digital reading library rendered as an interactive **3D procedural Gaussian splat nebula**. Instead of storing EPUBs/PDFs or presenting a flat spreadsheet of titles, it stores only **covers, metadata, reading status, and memory clues**—turning your reading history into a calm, explorable dark-gallery cosmos.

From a distance, every book exists as a **micro-cluster of 3–5 elongated Gaussian splats** colored by the dominant saturation-weighted palette of its cover, linked into a delicate **proximity wireframe mesh** of dots and hairline edges. When you click to focus a region, nearby books smoothly materialize into crisp, billboarded 3D covers while the rest of the library recedes into the mesh.

## 2. Core Problem

1. **Manual recall doesn't scale.** Trying to remember 100+ books across years of reading leads to forgotten series, half-remembered plots ("hero flies with mom in a chopper to a gated community"), and duplicates.
2. **Flat trackers feel bureaucratic.** Standard reading logs look like spreadsheets and make browsing your own taste feel flat and joyless.
3. **Series and childhood stacks don't fit rigid rows.** Real reading histories include *partial series* (*Narasimha* 2/3, *Bharat Series* 6/8), *bulk childhood stacks* (~80–120 *Geronimo Stilton / Hardy Boys / Nancy Drew / Goosebumps*), *non-ISBN works* (play scripts, audio originals, webnovels), and *companions/crossovers*.

## 3. Target User & Scope (v1)

- **User:** Single-user, local-first personal reader. Zero accounts, zero authentication, zero cloud hosting required.
- **Primary Jobs to Be Done:**
  1. Explore your entire reading history visually in 3D space without clutter.
  2. Immediately see series completeness (read covers in full color vs. **ghosted unread slots**).
  3. Represent vague childhood reading streaks as **bulk footnote stacks** rather than forcing 100 fake entries.
  4. Rapidly add books via **in-app author checklist lookup** (pulling an author's works from Open Library / Google Books so you can batch-check what you read) OR **JSON import/export** (portable backup and bulk editing).
  5. Record **tip-of-my-tongue memory clues** and fuzzy-search your library to warp straight to matching books.

## 4. Key Product Decisions (Locked)

| Decision | Choice | Why |
| --- | --- | --- |
| Splat representation | **Micro-cluster (4 elongated splats/book)** | Reads like painterly 3D Gaussian splatting from afar, sampled from each cover's palette instead of flat single dots |
| Outer space mesh | **Proximity wireframe mesh** (`k`-nearest neighbor hairlines) | Gives spatial depth and geometric constellation structure without turning into a hairball |
| Ingestion | **Both In-App Author Checklist AND JSON Import/Export** | Author sweeps solve fast onboarding; JSON gives clean backups, LLM-assisted edits, and portability |
| Entity granularity | **Works (not Editions)** | Keeps series completion accurate without paperback/hardcover duplication |
| Storage | **Local-first SQLite + local `/covers` cache** | Zero native build headaches, fast offline loads, never hammers external cover APIs |
| Aesthetic | **Midnight Observatory (`#0B0D12`) + Warm Parchment (`#E8E3D9`) + Antique Brass (`#D4A359`)** | Bookish museum-gallery restraint so the cover pigments do the visual work |

## 5. Seed Library Snapshot (v1)

Pre-seeded directly from the **Book Reading Tally** session:
- **103 confirmed read books** (Rick Riordan / Riordanverse: 31, *Eragon*: 4, *Fablehaven*: 5, *Artemis Fowl*: 10, Paulo Coelho: 3, Ashwin Sanghi: 6, Amish Tripathi: 7, Kevin Missal: 7, Chetan Bhagat: 5, Novoneel Chakraborty: 6, Dan Brown: 7, J.K. Rowling: 9, *Maze Runner*: 3 tentative).
- **Unread ghost slots** in incomplete series (e.g., *Prahlad*, *The Magicians of Mazda*, *The Ayodhya Alliance*, *The Secret of Secrets*, *The Fowl Twins #2–3*, *Maze Runner* prequels/sequels).
- **4 bulk footnote stacks** (*Geronimo Stilton*, *The Hardy Boys*, *Nancy Drew*, *Goosebumps*) totaling an estimated ~80–120 books, rendered as dense swirling splat knots.
- **1 parked memory clue** (unidentified "chopper + gated community" series) ready to resolve later.

## 6. Roadmap — Make It Exist → Make It Better

### Phase 1: Make It Exist (v1 — Built Now)
- Local SQLite database + REST API + local cover cache with Open Library lookup & fallback Google Books support.
- Built-in **103-book seed** + bulk footnote stacks + unread ghost slots + generated typographic placeholder covers so the cloud looks vivid on second 1 even offline.
- Interactive **Three.js procedural Gaussian splat cloud**:
  - 4-splat micro-cluster per book using dominant palette colors.
  - Proximity wireframe mesh connecting k-nearest neighbors.
  - Click-to-anchor focus with smooth camera glide, `smoothstep` morph from Gaussian splat → crisp billboarded cover within adjustable radius `R`, distant dot/mesh fade.
  - Three live-switchable layout modes: **Organic Chaos**, **Soft-Clustered** (author/series gravity + jitter), **Chromatic Nebula** (hue/luminance).
  - Bulk stacks rendered as dense swirling knots with approximate range badges.
  - Ghosted monochrome wireframe outlines for unread series siblings inside the focus radius.
- **Book Inspector Drawer**: metadata, status toggle (`read` / `unread` / `reading` / `wishlist`), memory-clue note editor, custom cover image upload, delete/edit.
- **In-App Author Checklist Drawer**: search an author via Open Library (with optional Google Books key via env) or add manual entries, preview titles grouped by publication/series, check multiple books, and batch-add them into the cloud with automatic cover fetching.
- **JSON Import/Export Modal**: export full library snapshot as downloadable JSON, or paste/upload JSON (with schema preview, merge vs. replace mode, and validation).
- **Search & Warp**: fuzzy search across title, author, series, tags, and memory clues—dims unrelated splats and smoothly flies the camera to matches.
- **Background Cover Fetcher**: one-click "Fetch missing covers" trigger + automatic palette extraction directly from real covers on load/upload so splat colors automatically reflect real cover artwork.

### Phase 2: Make It Better (Active & Upcoming Iterations)
- **Shipped on `feat/ignition-overhaul` (pending final scrubber review & merge):**
  - Relativistic black hole hero with Doppler-beamed accretion disk, thin photon ring, screen-space gravitational lensing, interactive `Chaos`/`Clustered`/`Chromatic` layout rings, and bottom-left branding.
  - Violent volumetric GPGPU ignition explosion (`2.40 s`, up to 100k auto-scaled particles across 16 uneven jets, velocity-stretched sparks, noise-eroded soft gas, PBR solid debris shards, fractured tumbling ring shards, trauma shake, FOV punch, chromatic aberration, noise-broken refraction, and `prefers-reduced-motion` crossfade).
  - Post-ignition readability polish (richer cluster hues with lower bloom, softer wireframes, focused book centered beside Inspector panel).
  - Two-pass GPU stardust assembly animation (`morphSpeed = 1.45`, delayed cover/swarm/neighbor transitions, zero background bleed-through).
  - Multi-instance shelf cloning/switching (`Shelf` modal) and live SSE cover fetching with edition picker.
- **Upcoming / Backlog:**
  - **Ambient-life living motion (`ambient-life.md`):** Planned backlog of subtle ambient space & UI life enhancements (created in parallel side thread).
  - **Cover material A/B test:** Compare matte paper `MeshStandardMaterial` vs crisp unlit/emissive `MeshBasicMaterial` on `coverMesh`.
  - **Hardcover GraphQL integration** for richer series numbering, trope tags, and Indian regional edition coverage.
- **Relationship / Constellation mesh toggle** (overlay author, pantheon, and crossover links like *Demigods & Magicians*).
- **3D spine thickness & hover tilt** proportional to page count + dynamic ambient rim lighting.
- **Color-accurate OKLab k-means palette extraction** saved server-side via sharp/Pillow on import.
- **MCP server endpoint** so an AI agent can query *"Did I read book 3 of Narasimha?"* or log newly finished books straight to the shelf.
- **LLM-assisted fuzzy recall** to turn freeform plot fragments into candidate book matches.
- **Reading stats & shelf timeline overlay** (completion bars per series, author density, reading streaks).
