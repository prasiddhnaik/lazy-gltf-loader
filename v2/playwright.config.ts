import { defineConfig } from '@playwright/test'

// The test worker re-evaluates this module under a different PID.
const port = process.env.PORT ||= String(20000 + process.pid % 30000)
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testMatch: '**/*.spec.ts',
  workers: 1,
  retries: 0,
  forbidOnly: true,
  reporter: 'list',
  use: {
    baseURL,
    browserName: 'chromium',
    headless: true,
    launchOptions: { args: ['--mute-audio', '--enable-unsafe-swiftshader'] },
  },
  webServer: {
    command: 'bun tests/server.ts',
    env: { PORT: port },
    url: baseURL + '/ready',
    reuseExistingServer: false,
  },
})
