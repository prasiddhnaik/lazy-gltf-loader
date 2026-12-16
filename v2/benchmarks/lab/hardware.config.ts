import { defineConfig } from '@playwright/test'
import base from '../../playwright.config'
import { launchOptions } from './browser'

// Run the existing integration suite with the same hardware target as the
// matrix. Only the fault tests in the suite route requests.
export default defineConfig({
  ...base,
  testDir: '../..',
  use: { ...base.use, launchOptions: launchOptions() },
  webServer: { ...[base.webServer ?? []].flat()[0], cwd: '../..' },
})
