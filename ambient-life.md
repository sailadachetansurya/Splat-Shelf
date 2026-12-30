# SplatShelf — Ambient Life & Living Motion Plan

Backlog plan for eliminating the static feel between interactions while preserving readability, calm cosmic pacing, and a **60 fps** mid-range laptop target (`devicePixelRatio <= 2`).

> **Note:** Everything below must respect `prefers-reduced-motion: reduce` (disable idle drift, parallax tilt, pulses, and cursor wake; settle immediately to `targetPos`).

---

## Already Implemented
- Periodic shooting comets / meteors slicing diagonally across the background.
- Drifting, tumbling PBR rocky asteroids (upgraded in `feat/ignition-overhaul` with albedo, normal, roughness, AO maps + low-intensity PMREM environment map).
- Rare distant pulsar cross-flares.
- Procedural Milky-Way nebula dome + cinema film grain + vignette.
- Stardust pixel-sampled cover assembly (`src/lib/stardust.ts` + `STARDUST_VERTEX_SHADER`).

---

## 1. Bubble-Drift Soft Spring & Repulsion Physics (Highest Priority)

Treat every book/stack node like a softly tethered zero-G buoy around its layout anchor (`targetPos`). Nodes gently float, breathe, and collide/repel without drifting away or losing their cluster structure.

### Forces (per frame, clamped `dt <= 0.05`)
1. **Home spring:** restores each node toward `node.targetPos`.
   - `F_home = (node.targetPos - node.pos) * kHome`
2. **Pairwise soft repulsion (bubble collision):** pushes overlapping neighbors apart based on importance-scaled radius (`rNode`).
   - Bulk stacks (`Goosebumps`, etc.): largest radius (e.g. `~2.6`)
   - Focused / hovered hero: inflated radius (e.g. `~3.8` during hover/focus so surrounding bubbles naturally part around it)
   - Standard read / reading books: medium radius (e.g. `~1.7`)
   - Unread / planned ghosts: smaller radius (e.g. `~1.35`)
   - When `dist < (rA + rB + padding)`, apply smooth push proportional to overlap `((minDist - dist) / minDist)`.
3. **Seeded idle float:** unique per-node phase (from `node.seedHash`) driving slow, low-amplitude sinusoidal drift in X/Y/Z so nothing ever looks pinned in place.
   - Example: amplitude `0.18–0.38` world units, frequency `0.25–0.55 rad/s`.
4. **Viscous exponential damping:** integrate velocity and damp exponentially (`vel *= Math.exp(-damping * dt)`) so motion feels fluid and underwater/cosmic, never bouncy or jittery.
5. **Subtle cursor wake:** when the user moves the pointer (not dragging/orbiting), project a soft repulsion ray/point onto the active depth region and gently nudge nearby nodes outward.

### Starting Tuning Parameters
| Parameter | Suggested Start | Effect |
| --- | --- | --- |
| `kHome` | `2.4` | Strength pulling back to layout home |
| `kRepel` | `6.0` | Softness of bubble collision push |
| `padding` | `0.8` | Extra breathing room between bubbles |
| `damping` | `3.6` | Viscous settle (no ringing/jitter) |
| `floatAmp` | `0.28` | Subtle continuous idle drift radius |
| `maxOffset` | `3.2` | Hard soft-clamp distance from `targetPos` |

### Integration Notes
- Only run once `introState === 'done'` (during the black hole intro, nodes keep their Keplerian orbits; during ignition, the explosion system owns positions).
- With ~115 nodes, pairwise repulsion is ~6,500 checks/frame — trivial on CPU with zero allocations (reuse scratch `THREE.Vector3` instances).
- Pause/skip restoring spring fight while a focused book's camera-plane spread (`spreadOffset`) is already separating revealed covers, or compute physics on base `node.pos` so `spreadOffset` layers cleanly on top.
- **Keep `targetPos` immutable** per layout mode (`Chaos` / `Clustered` / `Chromatic`) so layout transitions and `K`-nearest computation remain deterministic.

---

## 2. Living Connections & Synaptic Pulses

Make the proximity wireframe mesh and `K`-nearest brass filaments feel like active memory links instead of static geometry.

- **Traveling light packets:** periodically spawn small soft additive pulses that travel along `K`-nearest edges away from the focused book (or randomly along faint background edges during idle).
- **Tension brightness:** modulate edge alpha slightly based on live distance vs. rest distance — as drifting bubbles nudge closer, their linking filament warms slightly; as they drift apart, it softly dims.
- Keep resting background wireframe opacity low (aligned with Task 4 readability tuning).

---

## 3. Richer Ambient Cosmos (Calm, Non-Distracting)

- **Foreground parallax dust motes:** a sparse layer (~180–260 particles) of very soft, out-of-focus specks orbiting between camera and galaxy for instant parallax depth when breathing or orbiting.
- **Slow nebula dome drift & color breathing:** gently cycle the sky dome's fBM offset and warm/cool ratio over a 30–60 s period so the backdrop stays subtly alive.
- **Rare themed micro-events:** occasional slow comet arc or faint binary-star shimmer every ~20–30 s so noticing one feels rewarding without competing with book covers.

---

## 4. Tactile & Cover Micro-Life

- **Focused-cover parallax tilt:** map subtle cursor offset over the canvas to a tiny ±3–4° pitch/yaw tilt on the focused hero cover so its matte paper `MeshStandardMaterial` catches the key and rim lights like a physical hardcover.
- **Ambient border breathing:**
  - *Reading:* existing traveling emerald comet.
  - *Mystery:* slow sonar-like pulse on the amber frame.
  - *Read:* rare, very slow specular brass glint sweeping around the frame.
- **Stardust cover-assembly payoff:** slowed morph (`~1.35–1.6`), delayed `coverSolidAlpha` (`smoothstep(0.58, 0.90)`), delayed hero `swarmBlend` (`smoothstep(0.72, 0.98)`), and optional hero-only overlay pass at `renderOrder = 305` (keeping shared `stardustPoints` at `renderOrder = 12` to prevent background bleed-through). *(Already handed to the main branch thread.)*

---

## 5. Optional Procedural Web Audio (Muted by Default)

A tiny opt-in sound toggle in the bottom HUD using the Web Audio API (zero audio asset files):
- Ultra-soft glassy harmonic tick on node hover.
- Warm low chime when a cover crystallizes from stardust.
- Optional faint low-pass space bed.

---

## Recommended Build Order
1. **Bubble-drift physics** (home spring + importance-scaled repulsion + idle float + damping).
2. **Focus/hover bubble parting + cursor wake + cover parallax tilt**.
3. **Traveling pulses along `K`-nearest edges + tension brightness**.
4. **Foreground parallax dust motes + slow nebula breathing**.
5. **Optional muted-by-default Web Audio cues**.

## Verification Checklist
- Clusters retain recognizable `Chaos` / `Clustered` / `Chromatic` shapes after 60+ seconds of idle motion (no drift away, no oscillation).
- Hovering/focusing a node parts immediate neighbors smoothly without snapping or clipping covers.
- Background wireframe remains readable and quiet.
- `prefers-reduced-motion: reduce` freezes idle motion cleanly.
- Steady 60 fps in DevTools performance profile on target hardware.
