import { defineConfig } from '@playwright/test'
import stage2 from '../../playwright.config'
import { launchOptions } from '../lab/browser'

// Same browser, flags and worker rules as Stage 2. `*.study.ts` keeps this out of `bun run bench`.
export default defineConfig({
  ...stage2,
  use: process.env.LAB_PARITY === '1' ? { ...stage2.use, launchOptions: launchOptions() } : stage2.use,
  testDir: '.',
  testMatch: '*.study.ts',
  outputDir: '../../test-results',
  webServer: {
    ...[stage2.webServer ?? []].flat()[0],
    command: 'bun benchmarks/investigation/server.ts',
    cwd: '../..',
  },
})
