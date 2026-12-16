import { chromium, type Browser } from '@playwright/test'

export function launchOptions() {
  const executablePath = process.env.LAB_BROWSER || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
  const args = ['--mute-audio', '--enable-gpu', '--disable-software-rasterizer']
  if (process.platform === 'darwin') args.push('--use-angle=metal')
  return { executablePath, args }
}

export async function verify(browser: Browser, { executablePath, args } = launchOptions()) {
  const { gpu } = await (await browser.newBrowserCDPSession()).send('SystemInfo.getInfo')
  const info = { devices: gpu.devices, features: gpu.featureStatus, version: browser.version(), executablePath, args }
  const { webgl, gpu_compositing } = info.features!
  if (webgl !== 'enabled' || gpu_compositing !== 'enabled' || !gpu.devices.length) {
    await browser.close()
    throw Error('No verified hardware WebGL: ' + JSON.stringify(info))
  }
  return info
}

export async function hardware() {
  const options = launchOptions()
  const browser = await chromium.launch(options)
  return { browser, info: await verify(browser, options) }
}

// Chromium's private memory cache can decline the 8 MB GLBs. An empty
// userDataDir creates an isolated, disposable profile with a disk cache.
export async function benchmarkProfile() {
  const options = launchOptions()
  options.args.push('--disk-cache-size=536870912')
  const context = await chromium.launchPersistentContext('', { ...options, serviceWorkers: 'block' })
  return { context, info: await verify(context.browser()!, options) }
}
