import { defineConfig } from '@playwright/test';

const staging = process.env['STAGING_ACCEPTANCE'] === '1';
const executablePath = process.env['PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH'];

export default defineConfig({
  testDir: './e2e',
  testMatch: staging ? '**/*.staging.spec.ts' : '**/*.spec.ts',
  testIgnore: staging ? [] : '**/*.staging.spec.ts',
  fullyParallel: false,
  retries: process.env['CI'] && !staging ? 1 : 0,
  reporter: process.env['CI'] ? 'github' : 'list',
  use: {
    baseURL: staging ? 'https://localhost' : 'http://127.0.0.1:4300',
    ignoreHTTPSErrors: staging,
    headless: true,
    trace: staging ? 'off' : 'retain-on-failure',
    launchOptions: executablePath ? { executablePath } : {},
  },
  webServer: staging
    ? undefined
    : {
        command: 'npm run start:api -- --host 127.0.0.1 --port 4300',
        url: 'http://127.0.0.1:4300',
        reuseExistingServer: !process.env['CI'],
        timeout: 120_000,
      },
});
