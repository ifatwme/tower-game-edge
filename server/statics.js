// Rigid-stack statics, computed on the edge node in real time.
//
// A stack of rigid floors stays up while, at every interface, the combined centre of mass of everything
// above lies inside the contact area between the two floors (the support polygon). For axis-aligned,
// level floors that area is the overlap rectangle of the two footprints. The signed distance of the centre
// of mass to the nearest rectangle edge is the stability margin; a negative margin means that part of the
// tower tips over.

/**
 * @param {Array<{x:number,z:number,w:number,d:number,mass:number}>} floors bottom (foundation) to top
 * @returns {{margin:number, interface:number, com:[number,number]|null, margins:number[]}}
 *   margin: worst margin in metres (Infinity if fewer than 2 floors); interface: index of the floor
 *   below the worst interface; margins: margin of each interface (index = floor below).
 */
export function analyzeStack(floors) {
  const n = floors.length;
  const margins = [];
  let worst = Infinity;
  let worstIdx = -1;
  let worstCom = null;
  if (n < 2) return { margin: Infinity, interface: -1, com: null, margins };

  // suffix sums of mass and mass-weighted position, from the top down
  let m = 0;
  let mx = 0;
  let mz = 0;
  const comAbove = new Array(n);
  for (let i = n - 1; i >= 1; i--) {
    const f = floors[i];
    m += f.mass;
    mx += f.mass * f.x;
    mz += f.mass * f.z;
    comAbove[i] = [mx / m, mz / m];
  }
  for (let i = 0; i < n - 1; i++) {
    const lower = floors[i];
    const upper = floors[i + 1];
    const minX = Math.max(lower.x - lower.w / 2, upper.x - upper.w / 2);
    const maxX = Math.min(lower.x + lower.w / 2, upper.x + upper.w / 2);
    const minZ = Math.max(lower.z - lower.d / 2, upper.z - upper.d / 2);
    const maxZ = Math.min(lower.z + lower.d / 2, upper.z + upper.d / 2);
    const [cx, cz] = comAbove[i + 1];
    let margin;
    if (maxX <= minX || maxZ <= minZ) {
      margin = -Math.max(minX - maxX, minZ - maxZ, 0) - 1e-6; // no contact at all
    } else {
      margin = Math.min(cx - minX, maxX - cx, cz - minZ, maxZ - cz);
    }
    margins.push(margin);
    if (margin < worst) {
      worst = margin;
      worstIdx = i;
      worstCom = [cx, cz];
    }
  }
  return { margin: worst, interface: worstIdx, com: worstCom, margins };
}

/** Stability margin as a 0..1 score for the HUD (1 = centre of mass right in the middle). */
export function stabilityRatio(margin, halfWidth) {
  if (!Number.isFinite(margin)) return 1;
  return Math.max(0, Math.min(1, margin / halfWidth));
}
