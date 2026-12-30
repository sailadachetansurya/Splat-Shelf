<div align="center">

# SplatShelf

**Your personal reading history, reborn as an interactive 3D Gaussian splat nebula.**

*Explore books by cover color, series gravity, and memory clues — ignited from a relativistic black hole.*

<p>
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-24%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" />
  <img alt="React" src="https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=0B101B" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.8-3178C6?style=for-the-badge&logo=typescript&logoColor=white" />
  <img alt="Three.js" src="https://img.shields.io/badge/Three.js-WebGL2%20HDR-000000?style=for-the-badge&logo=threedotjs&logoColor=white" />
  <img alt="Tauri" src="https://img.shields.io/badge/Tauri-v2%20Desktop-24C8DB?style=for-the-badge&logo=tauri&logoColor=0B101B" />
  <img alt="SQLite" src="https://img.shields.io/badge/SQLite-node%3Asqlite-0F80CC?style=for-the-badge&logo=sqlite&logoColor=white" />
  <img alt="Local-First" src="https://img.shields.io/badge/Local--First-Zero%20Cloud-D4A359?style=for-the-badge" />
</p>

<p>
  <a href="#gallery">Gallery</a> ·
  <a href="#features">Features</a> ·
  <a href="#quick-start-web">Quick Start</a> ·
  <a href="#desktop-app-tauri">Tauri Desktop</a> ·
  <a href="#self-host--make-your-own">Self-Host</a> ·
  <a href="#controls--shortcuts">Controls</a> ·
  <a href="#architecture">Architecture</a>
</p>

![SplatShelf — Relativistic Black Hole Intro](./docs/screenshots/hero-black-hole.png)

</div>

---

## What is SplatShelf?

**SplatShelf** is a local-first, cover-first digital bookshelf that replaces flat spreadsheet trackers with a **3D procedural Gaussian splat cosmos**. It stores no EPUBs or PDFs — only **covers, reading status, metadata, series structure, and tip-of-my-tongue memory clues**.

From afar, every book breathes as a **micro-cluster of elongated Gaussian splats** sampled from the dominant colors of its cover, connected into a subtle **proximity wireframe constellation**. Click a star cluster and the *K* nearest books glide forward as **pixel-sampled stardust coalesces into crisp floating covers** framed by status-colored borders.

Runs as both a **local web app** and a **Tauri v2 desktop app** using the exact same frontend and backend codebase.

> **Guiding principle:** *Make it exist, then make it better.* Zero accounts, zero cloud lock-in, zero native C++ backend dependencies.

---

## Gallery

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/screenshots/galaxy-nebula.png" alt="Full 3D Gaussian Splat Galaxy Nebula" />
      <br />
      <sub><b>Full Reading Nebula</b> — micro-clusters, soft wireframes &amp; Milky-Way depth</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/screenshots/focused-inspector.png" alt="Focused Book with Inspector Panel" />
      <br />
      <sub><b>Click-to-Focus &amp; Inspector</b> — auto-centered outside the right side panel</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="./docs/screenshots/stardust-swarm.png" alt="Stardust Perimeter Swarm on Focused Cover" width="76%" />
      <br />
      <sub><b>GPU Stardust Assembly &amp; Brass Frame</b> — cover-colored particles converge into the jacket and orbit the active hero border</sub>
    </td>
  </tr>
</table>

---

## Features

| Category | What's Inside |
| :--- | :--- |
| **Black Hole Hero & Ignition** | Centered relativistic event horizon with domain-warped fBM **Doppler-beamed accretion disk**, thin photon ring, screen-space gravitational lensing, and **3 clickable HUD rings** (`Chaos` / `Clustered` / `Chromatic`). Clicking **Ignite galaxy** triggers a 5-phase volumetric explosion (`2.40 s`) with GPGPU sparks, eroded ember gas, tumbling PBR rock debris, fractured ring shards, trauma shake, and FOV punch — zero expanding circle/ring shockwaves. |
| **3D Gaussian Splat Galaxy** | Every book renders as an anisotropic micro-cluster of elongated splats colored from its cover artwork; **bulk childhood stacks** render as dense swirling knots of 26 splats. HDR `HalfFloat` selective bloom preserves vivid hues without clipping covers to white. |
| **Two-Pass Stardust Morphing** | Pixel-sampled cover particles (`14×20 = 280` points/book) visibly coalesce into the floating jacket before fading into solid cover artwork. The active hero runs in an isolated overlay pass so background stardust **never bleeds through** covers. |
| **Ambient Life & Physics** | Zero-G bubble-drift spring/repulsion physics with seeded idle float, cursor wake, traveling synaptic edge pulses, edge tension brightness, foreground parallax dust motes, slow nebula breathing, ±3.8° hero cover parallax tilt, and muted-by-default procedural Web Audio chimes. |
| **3 Live Layout Modes** | Switch smoothly between **Chaos** (`#28E2FF`), **Clustered** (`#F2B95A`, series/author gravity), and **Chromatic** (`#4B8BFF`, hue/luminance nebula) via the bottom bar **or** the hero HUD rings. |
| **Covers & Metadata** | Built-in **Open Library** (+ optional **Google Books**) cover & author checklist lookup with live SSE progress bar, edition cover picker, custom image upload, dominant palette extraction, and crisp procedural fallback covers offline. |
| **Multi-Instance Shelves** | Create blank shelves, clone your current shelf (including cached covers), or launch the 103-book demo seed — each completely isolated in its own SQLite database under `data/instances/<id>/`. |
| **Low-End Friendly** | Toggle **Reduce particles (home galaxy)** inside **Shelves & Instances** (`localStorage` persisted) for a quieter sky and faster frame rates without touching the landing black hole. Respects `prefers-reduced-motion` and caps `devicePixelRatio` at `2`. |

### Book Status Border Palette

| Status | Visual Badge | Frame Style |
| :--- | :--- | :--- |
| **Read** | ![Read](https://img.shields.io/badge/-Read-D4A359?style=flat-square) | Antique brass solid frame with rare slow specular glint |
| **Reading** | ![Reading](https://img.shields.io/badge/-Reading-38C794?style=flat-square) | Emerald-jade frame with traveling comet pulse |
| **Unread** | ![Unread](https://img.shields.io/badge/-Unread-7490BD?style=flat-square) | Dashed cool-slate blueprint frame (ghosted slot) |
| **Planned** | ![Planned](https://img.shields.io/badge/-Planned-B394FF?style=flat-square) | Dashed glowing iris-violet frame |
| **Mystery** | ![Mystery](https://img.shields.io/badge/-Mystery-FABB47?style=flat-square) | Soft sonar-pulsing amber-gold compass frame for plot clues |

### Pre-Seeded Demo Library
On first launch with `SEED_MODE=demo` (default), `data/splatshelf.db` auto-initializes with:
- **103 confirmed read books** (Riordanverse, *Eragon*, *Fablehaven*, *Artemis Fowl*, Ashwin Sanghi, Amish Tripathi, Kevin Missal, Chetan Bhagat, Novoneel Chakraborty, Dan Brown, J.K. Rowling, Paulo Coelho, *Maze Runner*)
- **8 unread ghost slots** showing incomplete series progress
- **1 parked mystery clue** (searchable tip-of-my-tongue memory note)
- **4 bulk childhood footnote stacks** (*Geronimo Stilton*, *The Hardy Boys*, *Nancy Drew*, *Goosebumps* — ~80–120 estimated volumes)

---

## Quick Start (Web)

### Prerequisites
- **Node.js `v24+`** (uses built-in `node:sqlite` `DatabaseSync` and native `fetch` — zero native addon builds needed)

### Run in Production Mode (Single Port)

```powershell
# 1. Enter the project folder
cd splat-shelf

# 2. Install dependencies
npm install

# 3. Typecheck & build the Vite bundle
npm run build

# 4. Start the local server (serves UI, REST API & cached /covers)
npm start
```

Open **<http://127.0.0.1:4173>** in any modern WebGL2 browser.

> **Tip:** Append `?skipIntro=1` (`http://127.0.0.1:4173/?skipIntro=1`) to jump straight past the black hole intro into the galaxy.

### Run in Dev Mode (Hot Reload)

```powershell
# Terminal 1 — Backend API & cover cache (port 4173)
npm run dev:server

# Terminal 2 — Vite HMR dev server
npm run dev:client
```

---

## Desktop App (Tauri)

SplatShelf ships with a lightweight **Tauri v2** shell (`src-tauri/`) that reuses the **exact same** React/Three.js frontend (`dist/`) and Node 24 backend (`server/`). On launch, the shell spawns the local API server on `127.0.0.1:4173` (or reuses it if already running), opens a native WebView window, and cleanly shuts the server down on exit.

### Prerequisites
- **Node.js `v24+`** (must be available on `PATH`)
- **Rust / Cargo** (stable toolchain) + platform WebView (WebView2 on Windows, pre-installed on Windows 11)

### Run & Build

```powershell
# Run as a desktop app in development
npm run tauri:dev

# Package a native desktop installer (bundles dist/ and server/)
npm run tauri:build
```

Packaged desktop builds store their writable SQLite database and cover cache inside your OS app-local data directory (via `DATA_DIR`).

---

## Self-Host & Make Your Own

Anyone can spin up their own isolated **SplatShelf** in three ways:

### 1. In-App Multi-Shelf Switcher
Click **Shelf** in the bottom-right toolbar (or the top-left **SplatShelf** brand pill) to:
- **Create an empty blank shelf** for yourself or a friend
- **Clone the active shelf** (copies books, notes & cached covers)
- **Spin up the 103-book demo seed**
- **Toggle `Reduce particles (home galaxy)`** for smoother browsing on low-end GPUs

### 2. Custom Environment Variables
Copy [`.env.example`](./.env.example) to `.env` or export directly in your shell:

```powershell
$env:INSTANCE_NAME="Aanya's Reading Nebula"
$env:INSTANCE_TAGLINE="Personal Sci-Fi & Myth Vault"
$env:SEED_MODE="empty"                 # "empty" or "demo"
$env:HOST="127.0.0.1"
$env:PORT="4173"
$env:DATA_DIR="./data"
# $env:GOOGLE_BOOKS_API_KEY="optional-key-for-extra-cover-results"
npm start
```

### 3. Docker Compose

```sh
docker compose up -d
```

Edit [`docker-compose.yml`](./docker-compose.yml) to customize `INSTANCE_NAME`, `SEED_MODE` (`empty` or `demo`), or `GOOGLE_BOOKS_API_KEY`. Library data and cached covers persist in the `splatshelf_data` Docker volume.

---

## Controls & Shortcuts

| Action | Input |
| :--- | :--- |
| **Select Intro Layout Ring** | Click inner (`Chaos`), middle (`Clustered`), or outer (`Chromatic`) ring — or use keyboard-accessible buttons |
| **Ignite Galaxy** | Click **Ignite galaxy**, click the black hole core, or press `Enter` / `Space` |
| **Skip Ignition Animation** | Press **any key** or **click anywhere** during playback |
| **Orbit / Zoom / Pan** | Drag to orbit · Scroll to zoom · Right-drag to pan |
| **Focus a Cluster** | Single-click any glowing star cluster (reveals *K* nearest neighbors) |
| **Open Book Inspector** | Click a revealed book cover (edit metadata, swap/upload cover, change status, add memory clue) |
| **Quick Search & Warp** | Press `/` (fuzzy searches titles, authors, series, tags & plot clues) |
| **Ambient Audio Toggle** | Click the speaker icon in the bottom-right bar (muted by default) |
| **Reset View / Close** | Press `Esc` or double-click empty space |
| **Replay Intro** | Click the orbit icon button in the bottom-right bar |

---

## Architecture

```mermaid
flowchart LR
  subgraph Client["Shared Frontend (Web Browser or Tauri WebView)"]
    UI["HUD, Search, Modals & Inspector"]
    Scene["SplatScene.ts (Three.js WebGL2)"]
    Ambient["ambientLife.ts (Bubble Physics, Pulses & Audio)"]
    Ignition["ignition/ (GPGPU Explosion + Black Hole + Refraction)"]
    Post["EffectComposer (HalfFloat HDR Bloom + Grain + ACES)"]
    UI <--> Scene
    Scene --> Ambient
    Scene --> Ignition
    Scene --> Post
  end

  subgraph Server["Shared Local Backend (Node 24 · Zero External Deps)"]
    API["server/index.js (HTTP + SSE Router)"]
    DB["server/db.js (node:sqlite + AsyncLocalStorage)"]
    Meta["server/metadata.js (Open Library + Google Books)"]
    Disk[("data/splatshelf.db\ndata/instances/\ndata/covers/")]
    API --> DB
    API --> Meta
    DB --> Disk
    Meta --> Disk
  end

  Client <-->|REST JSON + SSE + /covers/*| API
```

### Project Layout

```text
splat-shelf/
├── server/
│   ├── index.js          # HTTP router, static dist server, SSE cover stream
│   ├── db.js             # Multi-instance SQLite schema & CRUD
│   ├── seed.js           # 103-book demo seed + 4 bulk stacks + clue
│   └── metadata.js       # Open Library & Google Books lookup + cache
├── src/
│   ├── scene/
│   │   ├── SplatScene.ts       # Main Three.js scene, splats, two-pass stardust & mesh
│   │   ├── ambientLife.ts      # Bubble physics, edge pulses, dust motes & Web Audio
│   │   ├── cosmicTextures.ts   # Procedural PBR maps (albedo/normal/rough/AO) & env map
│   │   └── ignition/
│   │       ├── IgnitionSystem.ts     # GPGPU ping-pong explosion, jets & ring shards
│   │       ├── blackHoleShaders.ts   # Doppler accretion disk, photon ring & HUD rings
│   │       └── IgnitionPostPass.ts   # Lensing, noise-broken refraction & CA pass
│   ├── components/       # InspectorPanel, AuthorModal, JsonModal, InstanceModal
│   ├── lib/              # API client, stardust sampler, cover generator, palette extractor
│   ├── App.tsx           # State orchestration & HUD overlays
│   └── styles.css        # Midnight Observatory glassmorphism theme
├── src-tauri/            # Minimal Tauri v2 desktop wrapper reusing server/ & dist/
├── docs/screenshots/     # README preview captures
├── ambient-life.md       # Living motion & physics specification
├── product.md            # Product vision & roadmap
├── Spec.md               # Technical architecture & API contract
├── Dockerfile            # Container image definition
└── docker-compose.yml    # One-command self-host stack
```

---

## Documentation & Further Reading

- [`product.md`](./product.md) — Product vision, seed breakdown & roadmap
- [`Spec.md`](./Spec.md) — Technical spec, SQLite schema, REST API & shader details
- [`ambient-life.md`](./ambient-life.md) — Bubble-drift physics, pulses & ambient-motion plan
- [`handoff.md`](./handoff.md) — Engineering log, branch milestones & rendering guardrails

<div align="center">
  <sub>Built with Three.js · React 19 · Tauri v2 · Node 24 — <i>Make it exist, then make it better.</i></sub>
</div>
