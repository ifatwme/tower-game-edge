import { expect, test } from "@playwright/test";

// Release the hanging floor when its predicted landing point is centred over the tower
// (the same kinematics the game uses), correcting any lean like a careful player.
async function carefulRelease(page) {
  await page.waitForFunction(() => {
    const g = window.__game;
    return g.ui !== "playing" || g.run.over || (g.run.crane && !g.run.sent);
  });
  return page.evaluate(async () => {
    const g = window.__game;
    if (g.ui !== "playing" || g.run.over) return "over";
    for (let i = 0; i < 900; i++) {
      const L = g.landingAt();
      if (!L) return "none";
      const ax = Math.max(-0.12, Math.min(0.12, -L.topX * 0.8));
      const az = Math.max(-0.12, Math.min(0.12, -L.topZ * 0.8));
      if (Math.hypot(L.x - (L.topX + ax), L.z - (L.topZ + az)) < 0.04) {
        g.release();
        return "ok";
      }
      await new Promise((r) => requestAnimationFrame(r));
    }
    g.release();
    return "timeout";
  });
}

async function claimName(page, name) {
  await page.goto("/");
  await expect(page.locator("#name")).toBeVisible();
  await page.fill("#name-input", name);
  await page.click("#name-btn");
  await expect(page.locator("#start-btn")).toBeEnabled({ timeout: 15_000 });
}

test("a name is required before playing", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#name")).toBeVisible();
  await expect(page.locator("#title")).toBeHidden();
  await page.fill("#name-input", "x");
  await page.click("#name-btn");
  await expect(page.locator("#name-error")).toContainText("3–16");
});

test("classic: floors are released onto the tower, simulated on the edge and scored", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await claimName(page, `E2E Run ${Date.now() % 100000}`);
  await page.keyboard.press("Space");
  await expect(page.locator("#title")).toBeHidden();
  for (let i = 0; i < 4; i++) expect(await carefulRelease(page)).toBe("ok");
  await page.waitForFunction(() => window.__game.run.floor >= 4, null, { timeout: 30_000 });
  const s = await page.evaluate(() => ({
    score: window.__game.run.score,
    rtt: window.__game.link.rtt,
    snaps: window.__game.link.meter.snapsPerSec,
  }));
  expect(s.score).toBeGreaterThan(0);
  expect(s.rtt).not.toBeNull();
  // the crane mast grows with the tower and must not be frustum-culled with a stale bounding sphere
  const mast = await page.evaluate(() => {
    const sc = window.__game.scene;
    const bs = sc.mast.boundingSphere;
    return { top: bs ? bs.center.y + bs.radius : -1, jib: sc.jib.position.y };
  });
  expect(mast.top).toBeGreaterThan(mast.jib - 0.6);
  await expect(page.locator("#m-step")).not.toHaveText("–");
  expect(errors).toEqual([]);
});

test("a finished run is saved under the player's name", async ({ page }) => {
  const name = `E2E Rec ${Date.now() % 100000}`;
  await claimName(page, name);
  await page.keyboard.press("Space");
  // careful floors, then deliberately off-centre ones until the tower comes down
  for (let i = 0; i < 40; i++) {
    const r = i < 3 ? await carefulRelease(page) : await page.evaluate(async () => {
      const g = window.__game;
      if (g.ui !== "playing" || g.run.over) return "over";
      for (let k = 0; k < 900; k++) {
        const L = g.landingAt();
        if (!L) return "none";
        if (Math.abs(L.x - L.topX - 0.4) < 0.06) { g.release(); return "ok"; }
        await new Promise((res) => requestAnimationFrame(res));
      }
      g.release();
      return "timeout";
    });
    if (r === "over") break;
    await page.waitForFunction(() => {
      const g = window.__game;
      return g.ui !== "playing" || g.run.over || (g.run.crane && !g.run.sent);
    }, null, { timeout: 30_000 });
  }
  await expect(page.locator("#over")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("#r-rank")).toContainText("all-time");
  await expect(page.locator("#over-board")).toContainText(name);
  const me = await page.evaluate(() => fetch("/api/me").then((r) => r.json()));
  expect(me.best.classic.score).toBeGreaterThan(0);
});
