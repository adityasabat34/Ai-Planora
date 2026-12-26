import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:3100";
const testApiOrigin = "http://127.0.0.1:3101";

export default defineConfig({
  testDir: "./e2e",
  use: { baseURL },
  projects: [{
    name: "chromium",
    use: { ...devices["Desktop Chrome"], channel: process.env.PLAYWRIGHT_CHANNEL },
  }],
  webServer: [
    {
      command: "node e2e/fixtures/api-server.mjs",
      url: testApiOrigin,
      reuseExistingServer: false,
    },
    {
      command: "npm run dev -- --hostname 127.0.0.1 --port 3100",
      url: baseURL,
      env: { PLANORA_API_ORIGIN: testApiOrigin, PLANORA_PLAYWRIGHT: "1" },
      timeout: 120_000,
      reuseExistingServer: false,
    },
  ],
});
