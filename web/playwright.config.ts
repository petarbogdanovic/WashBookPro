import { defineConfig, devices } from "@playwright/test";

// The app runs in Docker (infra/docker-compose.yml), so there is no webServer.
export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  use: {
    baseURL: "http://localhost:3000",
    locale: "sr-Latn-RS",
    timezoneId: "Europe/Belgrade",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "setup", testMatch: /.*\.setup\.ts/ },
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      dependencies: ["setup"],
    },
  ],
});
