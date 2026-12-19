import { defineConfig } from '@playwright/test'

const port = process.env.SITE_PORT ||= String(20000 + process.pid % 30000)
const baseURL = `http://127.0.0.1:${port}/lazy-gltf-loader/`
export default defineConfig({
  workers: 1,
  reporter: 'list',
  outputDir: '../../output/site-tests',
  use: {
    baseURL,
    launchOptions: { args: ['--mute-audio', '--enable-unsafe-swiftshader'] },
  },
  webServer: { command: 'bun server.ts', url: baseURL, env: { SITE_PORT: port } },
})
