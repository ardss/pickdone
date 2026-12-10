import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.mjs',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: {
    timeout: 15_000
  },
  outputDir: 'tests/.artifacts/playwright-results',
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: 'tests/.artifacts/playwright-report' }]]
    : [['list']]
})
