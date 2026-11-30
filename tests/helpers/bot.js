// Test helper: drives a GameSession like a (very good, or deliberately sloppy) player.

import { BLOCK } from "../../shared/constants.js";
import { craneState, predictLanding } from "../../shared/kinematics.js";

/**
 * Best release tick within the next `window` ticks: the one whose predicted landing point is closest to
 * `top + aim` (aim = deliberate offset, used to build leaning towers).
 */
export function bestReleaseTick(session, aim = [0, 0], window = 600) {
  const c = session.crane;
  const top = session._top();
  const wind = [c.windX, c.windZ];
  let best = session.tick;
  let bestErr = Infinity;
  for (let k = session.tick; k < session.tick + window; k++) {
    const s = craneState(c, k);
    const land = predictLanding(s.pos, s.vel, wind, top.y + BLOCK.height / 2);
    if (!land) continue;
    const err = Math.hypot(land.x - (top.x + aim[0]), land.z - (top.z + aim[1]));
    if (err < bestErr) {
      bestErr = err;
      best = k;
    }
  }
  return best;
}

/** Step until `pred(session)` is true or `maxTicks` elapse. Returns collected events. */
export function runUntil(session, pred, maxTicks = 20000) {
  const events = [];
  for (let i = 0; i < maxTicks && !pred(session); i++) {
    session.step();
    events.push(...session.drainEvents());
  }
  events.push(...session.drainEvents());
  return events;
}

/** Aim that steers the tower back over its foundation (what a careful player does). */
export function centeringAim(session) {
  const top = session._top();
  const clamp = (v) => Math.max(-0.12, Math.min(0.12, v));
  return [clamp(-top.x * 0.8), clamp(-top.z * 0.8)];
}

/**
 * Play `floors` drops. `aimFn(session)` returns the deliberate landing offset from the top floor centre.
 * Returns all events.
 */
export function playDrops(session, floors, aimFn = centeringAim) {
  const events = [...session.drainEvents()];
  for (let i = 0; i < floors && session.state !== "over"; i++) {
    events.push(...runUntil(session, (s) => s.state === "swinging" || s.state === "over"));
    if (session.state !== "swinging") break;
    const target = bestReleaseTick(session, aimFn(session));
    events.push(...runUntil(session, (s) => s.tick >= target || s.state !== "swinging"));
    if (session.state !== "swinging") break;
    session.release(session.tick);
    events.push(
      ...runUntil(session, (s) => s.state === "swinging" || s.state === "over" || s.state === "collapsing"),
    );
    if (session.state === "collapsing") {
      events.push(...runUntil(session, (s) => s.state === "over"));
    }
  }
  return events;
}
