import { expect, test } from '@playwright/test'

for (const [name, width, height] of [['phone', 375, 812], ['desktop', 1280, 900]] as const) {
  test(name, async ({ page, baseURL }) => {
    const errors: string[] = []
    const requests: string[] = []
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('pageerror', error => errors.push(error.message))
    page.context().on('request', request => requests.push(request.url()))
    page.on('response', response => { if (response.status() >= 400) errors.push(response.url()) })
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ colorScheme: name === 'phone' ? 'dark' : 'light' })
    await page.goto('./')
    if (name === 'phone') await page.getByLabel('Simulate slow network').check()
    const control = (name: string) => page.getByRole('button', { name, exact: true })
    const counter = async (id: string) => Number((await page.locator(id).innerText()).replaceAll(',', ''))
    const screenshot = (suffix = '') => page.screenshot({ path: `output/site-${name}${suffix}.png`, fullPage: true })
    await expect(control('Load mesh')).toBeDisabled()
    await expect(control('Play Run')).toBeDisabled()
    await screenshot('-start')
    for (const [step, file] of [['Open', 'fox.gltf'], ['Load mesh', 'mesh.bin'], ['Play Run', 'run.bin']]) {
      expect(requests.some(url => url.endsWith(file))).toBe(false)
      const before = await counter('#received')
      const pending = await counter('#pending')
      await control(step).click()
      await expect.poll(() => counter('#received')).toBeGreaterThan(before)
      await expect.poll(() => counter('#pending')).toBeLessThan(pending)
      expect(requests.some(url => url.endsWith(file))).toBe(true)
      if (step === 'Open') {
        await expect(control('Load mesh')).toBeEnabled()
        await screenshot('-rig')
        await page.getByLabel('Simulate slow network').uncheck()
      }
    }
    await expect(control('Pause')).toBeVisible()
    await expect(page.locator('#pending')).toHaveText('23,088')
    await expect(page.locator('#files li[data-state=waiting] .name')).toHaveText(['survey.bin', 'walk.bin'])
    await screenshot()
    await control('Pause').click()
    await control('Vehicle').click()
    await expect(control('Show interior')).toBeEnabled()
    expect(requests.join()).not.toContain('interior.')
    await control('Show interior').click()
    await expect(page.getByRole('status')).toHaveText('Interior and seat loaded.')
    expect(requests.join()).toContain('interior.bin')
    expect(requests.join()).toContain('interior.png')
    await screenshot('-vehicle')
    await control('Fox').click()
    await expect(control('Play Run')).toBeEnabled()
    const overflows = () => page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
    expect(await overflows()).toBe(false)
    await page.getByText('Case study', { exact: false }).click()
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await screenshot('-study')
    expect(await overflows()).toBe(false)
    for (const link of await page.locator('footer a').all()) {
      const url = new URL((await link.getAttribute('href'))!, baseURL)
      expect(url.origin).toBe(new URL(baseURL!).origin)
      expect((await page.request.get(url.href)).ok()).toBe(true)
    }
    expect(requests.filter(url => new URL(url).origin !== new URL(baseURL!).origin)).toEqual([])
    expect(requests.join()).not.toMatch(/(walk|survey)\.bin/i)
    expect(errors).toEqual([])
  })
}
