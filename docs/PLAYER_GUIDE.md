# Player Guide — Pastel Skyline

Welcome to **Pastel Skyline**, a precision 3D city-block stacking game set on a calm neutral light-gray architectural plaza.

---

## 1. Objective & Game Modes

Press **`1`**, **`2`**, or **`3`** (or click a mode card on the title screen) to choose your architectural assignment:

1. **Skyscraper (`1`)** — Endless single-tower climb. Build as high as your precision allows.
2. **City Block (`2`, Default)** — Construct a 3-tower pastel neighborhood (`8`, `12`, then `16` floors) across a landscaped city plaza. Each completed tower awards `+300` bonus points.
3. **Daily Edge (`3`)** — A 20-floor tower using today's UTC deterministic seed, named district, and crosswind profile (`+500` completion bonus).

---

## 2. Complete Keyboard Controls

Every game action is 100% playable from your keyboard (mouse click also drops slabs):

| Key | Action | Notes |
|---|---|---|
| `Space` or `Enter` | Start / Drop Floor | Locks the sliding block onto the tower below (or starts/restarts from menus). |
| `A` / `D` or `←` / `→` | Stabilizer Air-Nudge | Shifts the moving block `0.22` units along its slide rail. Starts with 3 charges (`●●●`). Earn `+1` charge (up to 3) every `3×` Perfect combo. |
| `Shift` (hold) | Focus Slow-Mo | Slows slider speed to `45%` while Focus bar energy lasts; recharges automatically when released. |
| `Q` / `E` | Orbit 3D Camera | Rotates the camera `45°` left or right around the plaza to inspect alignment from any angle. |
| `1` / `2` / `3` | Switch Mode | Switches between Skyscraper, City Block, and Daily Edge. |
| `P` | Pause / Resume | Halts simulation cleanly. |
| `R` | Restart Run | Immediately starts a fresh run in the active mode. |
| `H` or `?` | Help Guide | Opens the built-in written Keyboard & Physics Manual. |
| `M` | Toggle Audio | Mutes/unmutes the procedural Web Audio marimba synth. |
| `Esc` | Back / Close | Closes the Help Guide or Edge Inspector, or pauses gameplay. |

---

## 3. Reading the HUD & Alignment Guides

- **Top-Left Pills:** Show active Mode, Score, Tower/Floor progress, current Perfect Combo (`×N`, turns mint green at `×3+`), active **Floor Type**, **Wind** speed & direction, **Focus** energy bar, and remaining **Nudges** (`●●●`).
- **Blue Projection Shadow:** Directly on top of the previous slab, a translucent sky-blue footprint shows the exact overlap region that will survive if you drop right now.
- **Top-Right Edge Pill:** Displays your active Edge Node, live RTT in milliseconds, and cache status (`HIT`/`MISS`). Click it to inspect full server telemetry and the latest HMAC-SHA256 verification seal.

---

## 4. Physical Rules & Strategy Tips

- **Planar Slicing:** Any portion overhanging the supporting slab is cleanly sliced off and tumbles away under gravity. If the remaining footprint drops below `0.35` units, the floor fails structurally and the run ends.
- **Perfect Snap (`±0.16`):** Dropping within `±0.16` units of center snaps seamlessly with zero width loss and builds your combo (`+50 × combo` bonus points).
- **Combo Width Recovery:** Reaching `3×` consecutive Perfect drops expands a narrowed slab by `+0.24` units (up to full `4.0` width). Use **Focus (`Shift`)** + **Air-Nudge (`A`/`D`)** to recover narrow towers!
- **Cantilever Truss:** Steel-braced floors can overhang *without being sliced* as long as the block's center sits inside the supporting slab below.
- **Sky Terrace (every 5th floor):** Rooftop greenery and `+150` base points.
- **Glass Atrium:** Translucent glass floor with `2×` score multiplier and slightly faster slide (`1.12×`).
- **Altitude Wind (Floor 8+):** Crosswind pushes the moving slab smoothly toward one end of the rail—watch the animated sky ribbons and HUD Wind arrow.
