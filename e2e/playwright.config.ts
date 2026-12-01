import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 8081);
const DATABASE_URL = process.env.E2E_DATABASE_URL ?? 'postgres://app:app@localhost:5432/app_e2e';

// Runs against the production build: the server serves the built web app.
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    ...devices['Desktop Chrome'],
    channel: process.env.PLAYWRIGHT_CHANNEL,
  },
  webServer: {
    command: 'node reset-db.mjs && node ../apps/server/dist/index.js',
    url: `http://localhost:${PORT}/api/v1/health`,
    reuseExistingServer: false,
    env: {
      NODE_ENV: 'production',
      DATABASE_URL,
      PORT: String(PORT),
      APP_URL: `http://localhost:${PORT}`,
      WEB_DIST: '../apps/web/dist',
      LOG_LEVEL: 'warn',
      AUTH_RATE_LIMIT: '1000',
    },
  },
});
