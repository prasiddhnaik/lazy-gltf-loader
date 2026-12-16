import { defineConfig } from '@playwright/test'

// UI checks against the test double. Run on their own, so `bun run bench` skips them:
// bunx playwright test -c benchmarks/dashboard/tests/playwright.config.ts
const port = process.env.PORT ||= String(20000 + process.pid % 30000)
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testMatch: 'ui.check.ts',
  outputDir: '../../../test-results/dashboard',
  workers: 1,
  forbidOnly: true,
  reporter: 'list',
  use: {
    baseURL,
    launchOptions: { args: ['--mute-audio', '--enable-unsafe-swiftshader'] },
  },
  webServer: {
    command: 'bun server.ts',
    env: { PORT: port },
    url: baseURL + '/ready',
    reuseExistingServer: false,
  },
})
