/**
 * Portable Cloudflare Worker edge runtime for Pastel Skyline.
 * Mirrors server/edge_server.py and server/game_physics.py statelessly,
 * adding Cloudflare PoP metadata from request.cf and Web Crypto HMAC-SHA256.
 */

const CONSTANTS = {
  INITIAL_SIZE: 4.0,
  FLOOR_HEIGHT: 0.72,
  MIN_FOOTPRINT: 0.35,
  PERFECT_EPSILON: 0.16,
  COMBO_EXPAND_THRESHOLD: 3,
  COMBO_EXPAND_AMOUNT: 0.24,
  BASE_SLIDE_SPEED: 2.7,
  SPEED_PER_FLOOR: 0.09,
  MAX_SLIDE_SPEED: 6.4,
  SLIDE_BOUND: 5.6,
  WIND_START_FLOOR: 8,
  MAX_WIND_BIAS: 0.85,
  CITY_BLOCK_TOWERS: [8, 12, 16],
  PASTELS: [
    "#F3B3B3",
    "#F5C7A3",
    "#F6E2A5",
    "#AEE0C7",
    "#A5D4EC",
    "#B4C3EE",
    "#D1B8EC",
    "#EEBBD4",
  ],
};

const VALID_MODES = new Set(["skyscraper", "city_block", "daily"]);
const DISTRICT_ADJECTIVES = [
  "Alabaster", "Breeze", "Celadon", "Dusk", "Eaves", "Frost", "Gable", "Harbor",
  "Ivory", "Jasmine", "Kestrel", "Linen", "Meadow", "Nectar", "Opal", "Porcelain",
];
const DISTRICT_NOUNS = [
  "Arcade", "Boulevard", "Commons", "Courtyard", "Esplanade", "Gardens",
  "Heights", "Pavilion", "Promenade", "Quarter", "Terrace", "Ward",
];

function mulberry32(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t = (t ^ (t + Math.imul(t ^ (t >>> 7), t | 61))) >>> 0;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296.0;
  };
}

function floorRng(seed, floorIndex, towerIndex = 0) {
  const mixed =
    ((seed >>> 0) ^
      Math.imul(floorIndex + 1, 0x9e3779b1) ^
      Math.imul(towerIndex + 1, 0x85ebca6b)) >>>
    0;
  return mulberry32(mixed);
}

function getFloorSpec(floorIndex, seed, mode = "skyscraper", towerIndex = 0) {
  const rng = floorRng(seed, floorIndex, towerIndex);
  const rType = rng();
  rng(); // wind
  rng(); // color
  const axis = floorIndex % 2 === 1 ? "x" : "z";
  let blockType = "standard";
  if (floorIndex % 5 === 0) blockType = "terrace";
  else if (floorIndex >= 4 && rType < 0.16) blockType = "cantilever";
  else if (floorIndex >= 3 && rType < 0.34) blockType = "atrium";
  return { floor_index: floorIndex, axis, block_type: blockType };
}

function evaluateDrop(prevSlab, movingSlab, floorSpec, combo) {
  const axis = floorSpec.axis;
  const blockType = floorSpec.block_type;
  const currCenter = axis === "x" ? movingSlab.x : movingSlab.z;
  const prevCenter = axis === "x" ? prevSlab.x : prevSlab.z;
  const currSize = axis === "x" ? movingSlab.w : movingSlab.d;
  const prevSize = axis === "x" ? prevSlab.w : prevSlab.d;

  const currMin = currCenter - currSize / 2.0;
  const currMax = currCenter + currSize / 2.0;
  const prevMin = prevCenter - prevSize / 2.0;
  const prevMax = prevCenter + prevSize / 2.0;

  const delta = currCenter - prevCenter;
  const overlapMin = Math.max(currMin, prevMin);
  const overlapMax = Math.min(currMax, prevMax);
  const overlapSize = overlapMax - overlapMin;

  const scoreMult = blockType === "atrium" ? 2 : 1;
  const basePoints = blockType === "terrace" ? 150 : 100;

  if (Math.abs(delta) <= CONSTANTS.PERFECT_EPSILON) {
    const newCombo = combo + 1;
    let finalSize = currSize;
    if (
      newCombo >= CONSTANTS.COMBO_EXPAND_THRESHOLD &&
      currSize < CONSTANTS.INITIAL_SIZE - 1e-9
    ) {
      finalSize = Math.min(CONSTANTS.INITIAL_SIZE, currSize + CONSTANTS.COMBO_EXPAND_AMOUNT);
    }
    return {
      outcome: "perfect",
      combo: newCombo,
      points: (basePoints + 50 * newCombo) * scoreMult,
      placed_slab: {
        x: axis === "x" ? prevCenter : prevSlab.x,
        z: axis === "z" ? prevCenter : prevSlab.z,
        w: axis === "x" ? finalSize : prevSlab.w,
        d: axis === "z" ? finalSize : prevSlab.d,
      },
    };
  }

  if (
    blockType === "cantilever" &&
    currCenter >= prevMin &&
    currCenter <= prevMax &&
    overlapSize >= CONSTANTS.MIN_FOOTPRINT
  ) {
    return {
      outcome: "cantilever_held",
      combo: 0,
      points: (basePoints + 40) * scoreMult,
      placed_slab: {
        x: axis === "x" ? currCenter : prevSlab.x,
        z: axis === "z" ? currCenter : prevSlab.z,
        w: axis === "x" ? currSize : prevSlab.w,
        d: axis === "z" ? currSize : prevSlab.d,
      },
    };
  }

  if (overlapSize < CONSTANTS.MIN_FOOTPRINT) {
    return { outcome: "missed", combo: 0, points: 0, placed_slab: null };
  }

  const keptCenter = (overlapMin + overlapMax) / 2.0;
  return {
    outcome: "sliced",
    combo: 0,
    points: basePoints * scoreMult,
    placed_slab: {
      x: axis === "x" ? keptCenter : prevSlab.x,
      z: axis === "z" ? keptCenter : prevSlab.z,
      w: axis === "x" ? overlapSize : prevSlab.w,
      d: axis === "z" ? overlapSize : prevSlab.d,
    },
  };
}

function verifyRun(payload) {
  const { seed, mode = "skyscraper", claimed_score = 0, drops } = payload || {};
  if (!Number.isInteger(seed) || seed < 0) throw new Error("seed must be a non-negative integer");
  if (!VALID_MODES.has(mode)) throw new Error("invalid mode");
  if (!Number.isInteger(claimed_score) || claimed_score < 0) {
    throw new Error("claimed_score must be a non-negative integer");
  }
  if (!Array.isArray(drops) || drops.length > 500) {
    throw new Error("drops must be an array of at most 500 items");
  }

  let serverScore = 0;
  let combo = 0;
  let maxCombo = 0;
  let perfectCount = 0;
  let floorsPlaced = 0;
  const targets =
    mode === "city_block" ? CONSTANTS.CITY_BLOCK_TOWERS : mode === "daily" ? [20] : [1000];
  let currentTower = 0;
  let towerFloor = 0;
  let prevSlab = { x: 0, z: 0, w: CONSTANTS.INITIAL_SIZE, d: CONSTANTS.INITIAL_SIZE };

  for (let i = 0; i < drops.length; i++) {
    const d = drops[i];
    if (!d || !Number.isFinite(d.x) || !Number.isFinite(d.z)) {
      return {
        verified: false,
        server_score: serverScore,
        claimed_score,
        floors_placed: floorsPlaced,
        perfect_count: perfectCount,
        max_combo: maxCombo,
        reason: `Invalid drop at ${i}`,
      };
    }
    if (Math.abs(d.x) > CONSTANTS.SLIDE_BOUND + 0.5 || Math.abs(d.z) > CONSTANTS.SLIDE_BOUND + 0.5) {
      return {
        verified: false,
        server_score: serverScore,
        claimed_score,
        floors_placed: floorsPlaced,
        perfect_count: perfectCount,
        max_combo: maxCombo,
        reason: `Drop ${i} exceeds rail bounds`,
      };
    }

    towerFloor += 1;
    const spec = getFloorSpec(towerFloor, seed, mode, currentTower);
    const movingSlab = {
      x: spec.axis === "x" ? d.x : prevSlab.x,
      z: spec.axis === "z" ? d.z : prevSlab.z,
      w: prevSlab.w,
      d: prevSlab.d,
    };
    const res = evaluateDrop(prevSlab, movingSlab, spec, combo);
    if (res.outcome === "missed") break;
    combo = res.combo;
    maxCombo = Math.max(maxCombo, combo);
    if (res.outcome === "perfect") perfectCount += 1;
    serverScore += res.points;
    floorsPlaced += 1;
    prevSlab = res.placed_slab;

    if (mode === "city_block" && towerFloor >= targets[currentTower]) {
      serverScore += 300;
      if (currentTower + 1 < targets.length) {
        currentTower += 1;
        towerFloor = 0;
        combo = 0;
        prevSlab = { x: 0, z: 0, w: CONSTANTS.INITIAL_SIZE, d: CONSTANTS.INITIAL_SIZE };
      } else break;
    } else if (mode === "daily" && towerFloor >= targets[0]) {
      serverScore += 500;
      break;
    }
  }

  const verified = serverScore === claimed_score;
  return {
    verified,
    server_score: serverScore,
    claimed_score,
    floors_placed: floorsPlaced,
    perfect_count: perfectCount,
    max_combo: maxCombo,
    reason: verified
      ? "Replay verified identically"
      : `Score mismatch: server computed ${serverScore}, client claimed ${claimed_score}`,
  };
}

async function hmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function getDailyChallenge(dateStr) {
  const isoDate = dateStr || new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    throw new Error("date must follow YYYY-MM-DD");
  }
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`pastel-skyline-daily:${isoDate}`))
  );
  const seed =
    (((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) & 0x7fffffff) ||
    104729;
  const adj = DISTRICT_ADJECTIVES[digest[4] % DISTRICT_ADJECTIVES.length];
  const noun = DISTRICT_NOUNS[digest[5] % DISTRICT_NOUNS.length];
  const windProfiles = ["Calm Morning", "Coastal Gusts", "Crosswind Ridge"];
  return {
    date: isoDate,
    seed,
    mode: "daily",
    district_name: `${adj} ${noun}`,
    wind_profile: windProfiles[digest[6] % windProfiles.length],
    target_floors: 20,
  };
}

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cf = request.cf || {};
    const node = cf.colo || "CF-EDGE";
    const region = cf.country || "GLOBAL";
    const baseHeaders = {
      "X-Edge-Node": node,
      "X-Edge-Region": region,
    };

    if (url.pathname === "/api/health") {
      return jsonResponse({ status: "ok", node, region, stateless: true }, 200, baseHeaders);
    }

    if (url.pathname === "/api/edge/info") {
      return jsonResponse(
        {
          node,
          region,
          runtime: "cloudflare-workers",
          stateless: true,
          cache: { entries: 0, hits: 0, misses: 0 },
          client: {
            country: cf.country || "UNKNOWN",
            city: cf.city || "",
          },
          timestamp: Math.floor(Date.now() / 1000),
        },
        200,
        baseHeaders
      );
    }

    if (url.pathname === "/api/challenge/daily") {
      try {
        const challenge = await getDailyChallenge(url.searchParams.get("date"));
        return jsonResponse(
          { ...challenge, edge_node: node, edge_region: region },
          200,
          {
            ...baseHeaders,
            "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
          }
        );
      } catch (err) {
        return jsonResponse({ error: err.message }, 400, baseHeaders);
      }
    }

    if (url.pathname === "/api/verify-run" && request.method === "POST") {
      try {
        const payload = await request.json();
        const result = verifyRun(payload);
        const canonical = JSON.stringify({
          claimed_score: result.claimed_score,
          floors_placed: result.floors_placed,
          max_combo: result.max_combo,
          perfect_count: result.perfect_count,
          server_score: result.server_score,
          verified: result.verified,
        });
        const signature = await hmacHex(
          env.EDGE_HMAC_SECRET || "pastel-skyline-dev-stateless-hmac-key",
          canonical
        );
        return jsonResponse(
          {
            ...result,
            signature,
            edge_node: node,
            edge_region: region,
            stateless: true,
          },
          200,
          baseHeaders
        );
      } catch (err) {
        return jsonResponse({ error: err.message || "Bad request" }, 400, baseHeaders);
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response("Not Found", { status: 404 });
  },
};
