import { defineConfig } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 8799);

export default defineConfig({
  testDir: "e2e",
  timeout: 180_000,
  // one retry on CI (slow shared runners render WebGL in software); failures surface as annotations
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"]] : [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
    launchOptions: {
      // WebGL in headless Chromium without a GPU
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
    },
  },
  webServer: {
    command: `node --disable-warning=ExperimentalWarning server/index.js`,
    env: { PORT: String(PORT), HOST: "127.0.0.1" },
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
