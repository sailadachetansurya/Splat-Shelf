# SplatShelf

A cover-first **3D procedural Gaussian splat reading library** built with Node 24 (`node:sqlite`), React 19, TypeScript, and Three.js (WebGL2 HDR selective bloom, GPU cover-to-stardust particle morphing, neural brain intro explosion, and multi-instance shelves).

See [`product.md`](./product.md) and [`Spec.md`](./Spec.md) for the product vision and architecture.

## Quick Start

```powershell
cd e:\Code\Esuml\splat-shelf
npm install
npm run build
npm start
```

Then open **http://127.0.0.1:4173**.

On first boot, `data/splatshelf.db` is seeded with **103 read books**, **8 unread ghost slots**, **1 parked mystery clue**, and **4 bulk childhood footnote stacks** (~80–120 estimated volumes). Add `?skipIntro=1` to jump straight past the neural brain intro.

## Make Your Own Instance (Fork / Self-Host)

Anyone can run their own personal SplatShelf in **three ways**:

### 1. In-App Multi-Shelf Switcher
Click **Shelf** in the bottom bar (or the brand pill) to:
- **Create an empty blank shelf** for yourself or a friend
- **Clone the current shelf** (copies books, notes, and cached covers)
- **Spin up the 103-book demo seed**

Each instance lives completely isolated under `data/instances/<shelf-id>/`.

### 2. Custom Environment Variables
Copy `.env.example` or pass env vars directly:

```powershell
$env:INSTANCE_NAME="Aanya's Reading Nebula"
$env:SEED_MODE="empty"
$env:GOOGLE_BOOKS_API_KEY="optional-key"
npm start
```

### 3. Docker Compose
```sh
docker compose up -d
```
Edit `docker-compose.yml` to change `INSTANCE_NAME`, `SEED_MODE` (`empty` or `demo`), or add `GOOGLE_BOOKS_API_KEY`. Data persists in the `splatshelf_data` volume.
