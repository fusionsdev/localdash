const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { defineConfig, devices } = require('@playwright/test');

const port = 3000;
const passcode = 'localdash-ci-browser-test-2026';

module.exports = defineConfig({
  testDir: './tests',
  testMatch: 'browser.smoke.cjs',
  timeout: 45000,
  retries: 0,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: 'bun server.ts',
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 60000,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      LOCALSITES_MCP_TRANSPORT: 'demo',
      LOCALSITES_BATCH_MODE: 'mock',
      LOCALSITES_BATCH_MOCK_STATE: join(tmpdir(), `localdash-playwright-batch-${process.pid}`),
      LOCALSITES_MCP_URL: '',
      LOCALSITES_MCP_API_KEY: '',
      OWNER_PASSCODE: passcode,
    },
  },
});
