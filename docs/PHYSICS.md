# Physics

All units are SI (metres, seconds, kilograms). The edge node simulates each game with the Rapier
rigid-body engine (deterministic WebAssembly build) at a fixed 60 Hz with 4 solver sub-steps.

## Blocks

| | Size | Density | Friction |
|---|---|---|---|
| Floor | 1.2 × 0.5 × 1.2 m | see materials | |
| Standard | | 1.0 | 0.9 |
| Glass atrium | | 0.55 (light) | 0.7 |
| Concrete core | | 1.7 (heavy) | 1.0 |
| Roof garden (every 10th floor) | | 1.25 | 0.95 |
| Foundation | 1.6 × 0.5 × 1.6 m, fixed | | 1.0 |

Restitution is 0.02 (floors do not bounce). Density sets each floor's mass, which matters for the
statics below: a heavy floor far off-centre pulls the centre of mass further than a light one.

## Crane

The hanging floor is a small-angle pendulum under a trolley that stays above the tower top:

- swing (x): `x(t) = x_w + A·cos(ωt + φ)` with `ω = √(g/L)`, so a shorter rope swings faster;
- trolley travel (z, from floor 8): `z(t) = z_w + A_z·sin(ω_z·t + φ_z)` with `ω_z = ω / 2.7`, a slow
  travel whose alignment with the swing drifts from cycle to cycle;
- wind tilts the rest position: `x_w = L · a_wind / g` (the equilibrium angle of a pendulum under a
  steady horizontal acceleration);
- height follows the rope: `y = y_pivot − √(L² − x² − z²)`.

Velocities are the exact time derivatives (a test checks them numerically). On release the block keeps
the crane velocity and flies ballistically under gravity and the wind acceleration. At rest the hanging
floor's bottom is 1.6 m above the tower top, so every fall lasts at least ~0.57 s — longer than the
500 ms lag-compensation window, which is what makes a rewound release safe to apply.

## Flight

Free flight is integrated by the engine with semi-implicit Euler in 4 sub-steps per tick. The client
uses the identical discrete integrator (`ballisticAdvance`) to draw the flight before edge snapshots
arrive and the edge uses it to fast-forward a lag-compensated release; a test runs both side by side
against Rapier and requires agreement to 0.1 mm.

The assist's landing prediction uses the continuous solution
`y(t) = y₀ + v_y·t − g·t²/2` for the time to reach the landing height, then `x = x₀ + v_x·t + a_w·t²/2`.

## Landing and settling

After contact the engine handles friction, sliding and tipping. A drop is resolved once every moving
body has been quiet (linear < 0.05 m/s, angular < 0.12 rad/s) for 12 ticks, or after 4 s:

- **placed** if the floor rests on the top floor: within 0.2 m of the expected height *and* overlapping
  the floor below. Its offset from the centre of the floor below sets the score; within 6 cm is
  **perfect**.
- **miss** otherwise (it fell off, or rests on rubble beside the tower): it stays on the plaza as rubble
  and costs one of three blocks.

## Bonded floors and statics

Long stacks of loose rigid bodies drift numerically, and real buildings are not loose blocks. Only the
two top floors are free rigid bodies; settled floors below are **bonded** (switched to fixed bodies).

To keep the tower honest, the edge runs a statics check on the whole tower after every placement
(`server/statics.js`). For each interface between floor *i* and *i+1*:

- the support area is the overlap rectangle of the two footprints;
- the load is the mass-weighted centre of mass of every floor above;
- the **margin** is the signed distance from that centre of mass to the nearest edge of the support.

The worst margin drives the stability meter. If it is negative, everything above that interface is
released to the physics engine (switched back to dynamic bodies) and topples for real. A floor that
drops more than 0.3 m below where it was placed means a **collapse**, which ends the run.

## Difficulty

With height (`shared/kinematics.js`, `floorSpec`):

| Floor | Change |
|---|---|
| 1 | rope 2.6 m (period ≈ 3.2 s), swing amplitude 0.22 m |
| each floor | rope −6 cm (down to 1.15 m, period ≈ 2.2 s), amplitude +1.8 cm (up to 0.62 m) |
| 3+ | glass floors appear |
| 4+ | concrete floors appear |
| 6+ | wind, ramping up to 0.9 m/s² by floor 30 |
| 8+ | trolley travel along z |
| every 10th | roof garden |

All floor parameters come from a per-floor deterministic RNG seeded by the run seed, so a seed and a
sequence of release ticks reproduce a game exactly (a test checks the world hash).
