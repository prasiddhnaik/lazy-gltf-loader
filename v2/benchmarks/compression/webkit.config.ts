import { defineConfig } from '@playwright/test'
import base from '../../playwright.config'

export default defineConfig({
  ...base,
  testDir: '../..',
  use: { ...base.use, browserName: 'webkit', launchOptions: {} },
  webServer: { ...[base.webServer ?? []].flat()[0], cwd: '../..' },
})
