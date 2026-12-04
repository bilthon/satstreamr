import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  globalSetup: './support/global-setup.ts',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 8_000 },
  reporter: 'list',
  outputDir: './test-results',
  use: {
    channel: 'chrome',
    // Keep a full trace (actions, DOM snapshots, network, console) only when a test
    // fails. Open it with `npx playwright show-trace <path>/trace.zip`.
    trace: 'retain-on-failure',
    ignoreHTTPSErrors: true,
    permissions: ['camera', 'microphone'],
    launchOptions: {
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    },
  },
});
