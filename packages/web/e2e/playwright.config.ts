import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: process.env.PANEL_BASELINE ? "capture-baseline.spec.ts" : ["window-panels.spec.ts", "all-panels.spec.ts", "workflow-strip.spec.ts"],
  workers: 2,
  outputDir: "../../../output/playwright/results",
  use: { colorScheme: "light", baseURL: "http://127.0.0.1:5175", viewport: { width: 1100, height: 720 } },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }, { name: "webkit", use: { browserName: "webkit" } }],
  // --force: the check runs twice, on the source before the change and after it. A dependency cache kept from the
  // first run lacks what the change imports, and Vite then reloads the page under the first test of the second.
  webServer: { command: "npm run dev -w @piomio/web -- --host 127.0.0.1 --port 5175 --force", cwd: "../../..", url: "http://127.0.0.1:5175", reuseExistingServer: true },
});
