// Game and physics constants shared by the edge server and the browser client.
// SI units: metres, seconds, kilograms. Simulation runs at a fixed 60 Hz on the edge node.

export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;
// Rapier integrates with this many sub-steps per tick (world.numSolverIterations). The client's
// ballistic prediction uses the same discrete integrator so it matches the edge simulation exactly.
export const SUBSTEPS = 4;
export const SNAPSHOT_EVERY = 2; // ticks -> 30 snapshots per second

export const GRAVITY = 9.81;

export const BLOCK = {
  width: 1.2, // x
  depth: 1.2, // z
  height: 0.5, // y
};

export const FOUNDATION = { width: 1.6, depth: 1.6, height: 0.5 };

// Block materials: density changes the mass, which changes how the tower's centre of mass moves.
export const BLOCK_TYPES = {
  standard: { density: 1.0, friction: 0.9, label: "Standard floor" },
  glass: { density: 0.55, friction: 0.7, label: "Glass atrium" },
  concrete: { density: 1.7, friction: 1.0, label: "Concrete core" },
  garden: { density: 1.25, friction: 0.95, label: "Roof garden" },
};
export const RESTITUTION = 0.02;

// Crane: the block hangs from a rope below a trolley that stays centred above the tower.
export const CRANE = {
  clearance: 1.6, // gap between the hanging block's bottom and the tower top at rest (fall >= 0.57 s)
  ropeStart: 2.6, // m, rope length on floor 1 (pendulum period ~3.2 s)
  ropeMin: 1.15, // m, shortest rope (period ~2.2 s): shorter rope = faster swing
  ropeShortenPerFloor: 0.06,
  ampStart: 0.22, // m, horizontal swing amplitude on floor 1
  ampMax: 0.62,
  ampPerFloor: 0.018,
  secondAxisFloor: 8, // from this floor the trolley also travels along z
};

// Wind: steady horizontal acceleration on the hanging and falling block, growing with height.
export const WIND = {
  startFloor: 6,
  maxAccel: 0.9, // m/s^2 (~9% of g)
  rampFloors: 24,
};

// Lag compensation: a release may be applied up to this far in the past (must stay below the
// shortest fall time so the block is still in free fall when the edge applies it).
export const MAX_REWIND_TICKS = 30; // 0.5 s

// Placement quality
export const PERFECT_OFFSET = 0.06; // m from the centre of the floor below
export const MISS_DROP = 0.2; // block settled this far from its intended level = miss
export const COLLAPSE_DROP = 0.3; // a placed floor moved down this far = collapse
// Only the top floors are free rigid bodies; settled floors below are bonded (fixed) until the statics
// analysis finds an interface whose load is outside its support, which releases everything above it.
export const DYNAMIC_TOP_FLOORS = 2;

export const SETTLE = {
  linear: 0.05, // m/s
  angular: 0.12, // rad/s
  ticks: 12, // consecutive quiet ticks
  timeoutTicks: 4 * TICK_RATE,
};

export const LIVES = 3;
// classic: endless tower, random seed. daily: 25 floors, the same swings and wind for everyone that day.
export const MODES = ["classic", "daily"];
export const DAILY_TARGET_FLOORS = 25;

// Simulated extra network distance (one-way delay added on the edge in both directions).
export const NETWORK_PROFILES = {
  edge: { oneWayMs: 0, label: "Edge (direct)" },
  regional: { oneWayMs: 40, label: "Regional cloud (+80 ms RTT)" },
  distant: { oneWayMs: 120, label: "Distant cloud (+240 ms RTT)" },
};

export const THEME = {
  sky: "#EAF1F7",
  ground: "#E7E2DA",
  plaza: "#EFEBE4",
  ink: "#2F3540",
  pastels: ["#F4B6B6", "#F7CBA6", "#F5E3A3", "#B5E2C9", "#A9D6EE", "#B8C5F0", "#D3BCEE", "#EFBFD7"],
  glass: "#CFE8F5",
  concrete: "#D9D6E2",
  garden: "#BFE3C0",
  crane: "#F2C46D",
};
