# SplatShelf — Engineering Handoff

> **Last updated:** 2026-12-29  
> **Repo root:** `e:\Code\Esuml\splat-shelf`  
> **Active branch:** `feat/ignition-overhaul`  
> **Rollback safety tag:** `pre-ignition-overhaul` → commit `5b41625` (on `master`)

---

## 1. Completed Work

### Baseline (`master` through `5b41625`)
- **Full-stack local app:** Node 24 zero-dependency backend (`server/index.js`, `node:sqlite`, Open Library + optional Google Books metadata/cover fetcher, SSE fetch stream, multi-instance shelf switcher via `splatshelf_id` cookie) + React 19 / Vite / TypeScript / vanilla Three.js (`three ^0.176.0`) frontend.
- **Data & library features:** 103 read books, 8 unread ghost slots, 1 mystery clue, 4 bulk childhood stacks (~80–120 estimated), 50 locally cached covers, Author Checklist drawer, JSON import/export, cover picker/uploader, Inspector panel, fuzzy search & warp, K-nearest neighbor geodesic focus sphere.
- **Visual layers:** WebGL2 HDR `EffectComposer` (`HalfFloatType`, `samples: 4`), `UnrealBloomPass`, animated 35mm film grain + vignette, procedural Nebula dome, Milky-Way starfield, drifting asteroids, shooting meteors, distant pulsars, pixel-sampled GPU stardust morphing, status-specific SDF cover borders (`read`, `reading`, `unread`, `planned`, `mystery`).

### Ignition Overhaul (`feat/ignition-overhaul`, Commit `afdaa95`)
- **Task 1 — Volumetric GPGPU Ignition Explosion (`0.00–2.40 s`):**
  - Removed the legacy scaling `shockwaveRing` completely — **no** concentric circles, rings, tori, or wavefronts during detonation.
  - Added [`src/scene/ignition/IgnitionSystem.ts`](src/scene/ignition/IgnitionSystem.ts) driven by a single uniform clock (`IGNITION_DURATION = 2.40`):
    1. **Implosion (`0.00–0.45 s`):** ease-in disk spin-up, inward particle spiral, shrinking event horizon.
    2. **Hold (`0.45–0.55 s`):** near-black silence with one intense pinpoint core glow.
    3. **Detonation (`0.55–0.75 s`):** single soft HDR flash (non-strobing), 16 uneven volumetric emission jets with heavy-tailed speed distribution (including camera-ward `+Z` jets).
    4. **Expansion (`0.75–1.60 s`):** curl-noise turbulence + exponential drag forming an asymmetric 3D debris cloud.
    5. **Condensation (`1.60–2.40 s`):** strong drag + attractors pulling particles into exact destination splat coords/colors, smoothly cross-blended into live splats over `2.04–2.40 s` (zero pop).
  - Auto-scaled GPGPU ping-pong FBO tiering (`320² = 102.4k` Float32 → `224² = 50.2k` HalfFloat → `144² = 20.7k` fallback).
  - Three particle layers: velocity-stretched **sparks**, noise-eroded soft **gas** (emissive, non-PBR), and 180 instanced low-poly PBR **solid debris** shards.
  - Fractured the 3 HUD rings into 72 irregular extruded arc shards that tumble outward on detonation.
  - Trauma-based camera shake (non-destructive save/restore around `OrbitControls`) + brief FOV punch (`48° → 56.5° → 48°`), short chromatic aberration burst, faint noise-broken screen-space refraction pass ([`src/scene/ignition/IgnitionPostPass.ts`](src/scene/ignition/IgnitionPostPass.ts)).
  - Any key or click skips immediately to settled state; `prefers-reduced-motion` runs a ~0.45 s crossfade with zero flash, shake, or refraction.
- **Task 2 — Materials & Lighting:**
  - Upgraded `createAsteroidPbrMaps()` in [`src/scene/cosmicTextures.ts`](src/scene/cosmicTextures.ts) to generate procedural albedo, Sobel tangent-space `normalMap`, `roughnessMap`, and `aoMap` (with `uv1` populated on asteroid & debris shard geometries).
  - Added low-intensity procedural `PMREMGenerator` space env map (`createSpaceEnvironmentMap`) + dynamic core `PointLight`.
  - Upgraded black hole accretion disk to domain-warped fBM plasma with blackbody ramp & Doppler beaming + thin camera-facing photon ring ([`src/scene/ignition/blackHoleShaders.ts`](src/scene/ignition/blackHoleShaders.ts)) + screen-space gravitational lensing.
  - Kept gas and splats strictly emissive (no PBR on them).
- **Task 3 — Hero Layout:**
  - Centered black hole with calmer background bokeh during intro.
  - `"SplatShelf"` anchored bottom-left; `"Ignite galaxy"` centered below the black hole.
  - Interactive clickable concentric HUD rings (`Chaos` / `Clustered` / `Chromatic`) synced with keyboard-accessible `aria-pressed` selector buttons.
- **Task 4 — Post-Ignition Readability:**
  - Lowered `UnrealBloomPass` strength (`0.42 → 0.27`, threshold `1.04`) and rebalanced splat HDR multipliers so clusters preserve hue instead of clipping white.
  - Lowered proximity wireframe mesh opacity (`0.42 → 0.19` idle, `0.18 → 0.085` focused; `kNeighborLines` `0.42 → 0.28`; `focusSphere` `0.075 → 0.045`).
  - Dynamically shifted focused book camera target horizontally using live Inspector panel width so the focused book centers in the unobstructed left viewport area.
- **Verified in browser (`afdaa95`):** 0 WebGL/GLSL/console errors; hero layout, `Chaos`/`Clustered` toggles, post-ignition readability, and *The Ship of the Dead* unobstructed Inspector centering confirmed visually.

### Stardust Assembly Restoration & Docs Sync (Current Commit on `feat/ignition-overhaul`)
- Slowed `morphSpeed` from `3.2` → `1.45` so particle convergence into book covers is unmistakable.
- Delayed `coverSolidAlpha` until `smoothstep(0.58, 0.90, node.morphProgress)`.
- Delayed hero `swarmBlend` until `smoothstep(0.72, 0.98, morphRaw)` and neighbor stardust fade until `1.0 - smoothstep(0.70, 0.96, morphRaw)`.
- Split stardust rendering into two passes sharing the exact same `BufferGeometry` + `DataTexture` via `uOnlyHero`:
  - Base pass (`stardustPoints`, `uOnlyHero = 0.0`, `renderOrder = 12`): background/neighbor nodes strictly behind covers (zero bleed-through).
  - Hero pass (`stardustHeroPoints`, `uOnlyHero = 1.0`, `renderOrder = 305`, `depthTest = false`): active hero's assembling cover particles & perimeter border swarm draw cleanly on top.
- Synced [`Spec.md`](Spec.md), [`product.md`](product.md), and created this `handoff.md`.

### Separate Debug Commit (Top of `feat/ignition-overhaul`)
- [`src/components/IgnitionDebugPanel.tsx`](src/components/IgnitionDebugPanel.tsx) — temporary compact timeline scrubber overlay (`0.00–2.40 s`, play/pause, preset buttons `0.25s Implode`, `0.50s Hold`, `0.62s Detonate`, `1.00s Expand`, `1.90s Condense`, `2.40s Done`, particle tier & live FPS readout).
- Lives in its own isolated commit so `git revert HEAD` removes only the debug UI cleanly while keeping all features!

---

## 2. Pending Work

1. **Visual acceptance inspection of `t = 1.00 s` Expand & other scrubbed frames** (the prior automated browser run was canceled mid-scrub; user can scrub directly in the live debug bar on `http://127.0.0.1:4173/`).
   - Confirm paused at `1.00 s`: chaotic debris at varied depths, **zero** ring or circular outline.
   - Confirm smooth handoff at `2.04–2.40 s` (no pop/teleport).
   - Confirm FPS stays near 60 fps on target mid-range laptop.
2. **Test `MeshBasicMaterial` on `coverMesh`** (user reminder!): `coverMesh` was intentionally left on matte paper `MeshStandardMaterial` for now because it looks good; remind the user to A/B test crisp unlit/emissive `MeshBasicMaterial` later.
3. **Living-motion backlog (`ambient-life.md`)**: Being authored in a parallel side thread — incorporate its approved ambient-life enhancements after deciding whether to merge `feat/ignition-overhaul`.
4. **Branch decision:**
   - **Approve & keep features (drop debug UI):** `git revert HEAD` (removes debug scrubber commit), then merge `feat/ignition-overhaul` into `master`.
   - **Discard entire overhaul:** `git checkout master` (or reset to tag `pre-ignition-overhaul` at `5b41625`).
5. **Connect a Git remote** when ready (`master` is currently local-only).

---

## 3. Rules & Constraints (Do Not Break)

- **Preserve existing app features & data:** Never break the 103-book seed, 8 unread ghosts, 1 mystery clue, 4 bulk stacks, 50 cached covers, clustering, 3 layout modes, search, cover picker, Author Checklist, JSON import/export, multi-instance shelves, or Inspector panel.
- **Performance:** Target **60 fps** on a mid-range laptop; cap `devicePixelRatio` at `2`; keep auto-scaled particle budget (100k → 50k → 20k).
- **Rendering prohibitions:**
  - Do **not** scale rings, circles, tori, or spheres during ignition; **no** concentric wavefronts or visible circular shock distortion.
  - Do **not** apply PBR materials to gas particles or Gaussian splats (asteroids and solid debris only; `coverMesh` stays matte paper pending future A/B test).
  - Keep detonation flash **single and soft** (no strobing).
  - Respect `prefers-reduced-motion` (short crossfade, no flash/shake/refraction).
- **Stardust isolation:** Never raise the shared background `stardustPoints.renderOrder` above cover planes (`20..301`). Only the isolated `uOnlyHero = 1.0` pass may render above covers.
- **Git discipline:** Commit regularly after major changes; keep temporary debug/scrubber UI in its own revertible commit.
