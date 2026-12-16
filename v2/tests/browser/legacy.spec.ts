import { expect, test } from '@playwright/test'
import { banzi, vehicle } from '../manifest'
import { watch } from './support'

// Exercise the checked-in r129 UMD exactly as it is consumed by the original demo.
interface Model {
  scene: { children: unknown[]; getObjectByName(name: string): unknown }
  animations: unknown[]
  parser: {
    lazyNode(name: string, mount?: boolean): Promise<unknown>
    lazyNodes(names: string[], mount?: boolean): Promise<unknown[]>
    lazyAnimations(names: string[]): Promise<unknown[]>
    getLazyNodeParent(name: string): unknown
    getIndexOf(name: string, type?: string): number | undefined
    dispose(): void
  }
}
declare global {
  interface Window {
    LazyGLTFLoader: {
      LazyGLTFLoader: new () => {
        loadAsync(
          url: string,
          cfg?: { include?: string[]; exclude?: string[]; childOfNodes?: string[] },
        ): Promise<Model>
        register(callback: () => { name: string; afterRoot: () => Promise<void> }): void
      }
    }
  }
}

for (const file of ['interior.bin', 'interior.png']) {
  test('legacy retries a shared failed ' + file + ' without reopening the model', async ({ page }) => {
    const net = watch(page)
    await page.route('**/' + file, (route) => route.abort(), { times: 1 })
    await page.goto('/legacy')
    const result = await page.evaluate(async ({ url, optional }) => {
      const model = await new window.LazyGLTFLoader.LazyGLTFLoader().loadAsync(url, { exclude: [optional] })
      const load = () => model.parser.lazyNode(optional)
      const first = await Promise.allSettled([load(), load()])
      const absent = !model.scene.getObjectByName(optional)
      const [a, b] = await Promise.all([load(), load()])
      return {
        first: first.map((p) => p.status),
        absent,
        shared: a === b,
        mounted: model.scene.getObjectByName(optional) === a,
      }
    }, vehicle)
    expect(result).toEqual({ first: ['rejected', 'rejected'], absent: true, shared: true, mounted: true })
    expect(net.count(file)).toBe(2)
    expect(net.count('vehicle.gltf')).toBe(1)
    expect(net.count('body.bin')).toBe(1)
    expect(net.count(file === 'interior.bin' ? 'interior.png' : 'interior.bin')).toBe(1)
  })
}

test('legacy supports frozen options, deferred batch mounting and coalesced animation requests', async ({
  page,
}) => {
  await page.goto('/legacy')
  const result = await page.evaluate(async ({ url, optional }) => {
    const model = await new window.LazyGLTFLoader.LazyGLTFLoader().loadAsync(
      url,
      Object.freeze({ exclude: [optional] }),
    )
    const { parser, scene } = model
    const [part] = await parser.lazyNodes([optional], false)
    // r129 strips periods from display names. Match the actual source object.
    const absent = !scene.children.includes(part)
    const mounted = await parser.lazyNode(optional)
    const name = 'an1_FENDI_PAIZI.001'
    const [a, b] = await parser.lazyAnimations([name, name])
    const count = model.animations.length
    const parent = parser.getLazyNodeParent(optional)
    parser.dispose()
    parser.dispose()
    return {
      absent,
      mounted: mounted === part && scene.children.includes(part) && parent === scene,
      shared: a === b,
      count,
      cleared: parser.getLazyNodeParent(optional) === null,
    }
  }, banzi)
  expect(result).toEqual({ absent: true, mounted: true, shared: true, count: 1, cleared: true })
})

test('legacy eager loads can query a parent and dispose twice', async ({ page }) => {
  await page.goto('/legacy')
  expect(
    await page.evaluate(async ({ url, optional }) => {
      const model = await new window.LazyGLTFLoader.LazyGLTFLoader().loadAsync(url)
      const parent = model.parser.getLazyNodeParent(optional)
      model.parser.dispose()
      model.parser.dispose()
      return parent
    }, vehicle),
  ).toBeNull()
})

test('legacy disposal prevents an unfinished branch from mounting', async ({ page }) => {
  await page.goto('/legacy')
  expect(
    await page.evaluate(async ({ url, optional }) => {
      const { parser, scene } = await new window.LazyGLTFLoader.LazyGLTFLoader().loadAsync(url, {
        exclude: [optional],
      })
      const work = parser.lazyNode(optional)
      parser.dispose()
      const result = await Promise.allSettled([work])
      return [result[0].status, !!scene.getObjectByName(optional)]
    }, vehicle),
  ).toEqual(['rejected', false])
})

test('legacy demo loads parts, swaps both variants and compares local textures', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (r) => {
    if (!r.ok()) errors.push(r.url())
  })
  const network = watch(page)
  await page.goto('/examples/index.html')
  await expect(page.locator('#pair output')).toHaveText('2 of 4 pouches loaded')
  await expect(page.locator('#parts output')).toHaveText('0 of 2 parts loaded')
  await expect(page.locator('#style output')).toHaveText('Blue pouch · Gold bag')
  expect(network.count('FINDI_bag_front-red_Basecoler.jpg')).toBe(0)
  await page.getByRole('button', { name: 'Load second pair' }).click()
  await expect(page.locator('#pair output')).toHaveText('4 of 4 pouches loaded')
  const swap = page.getByRole('button', { name: 'Switch set' })
  await swap.click()
  await expect(page.locator('#style output')).toHaveText('Green pouch · Red bag')
  expect(network.count('FINDI_bag_front-red_Basecoler.jpg')).toBe(1)
  const previous = network.requested.length
  await swap.click()
  await expect(page.locator('#style output')).toHaveText('Blue pouch · Gold bag')
  expect(network.requested.length).toBe(previous)
  await page.getByRole('button', { name: 'Load pouch' }).click()
  await page.getByRole('button', { name: 'Load bag' }).click()
  await expect(page.locator('#parts output')).toHaveText('2 of 2 parts loaded')
  await expect(page.locator('#btnLoadPart')).toBeDisabled()
  await page.getByRole('link', { name: /Compare textures/ }).click()
  await expect(page.locator('output')).toHaveText([
    /6 entries · \d+ distinct textures/,
    '6 entries · 4 distinct textures',
  ])
  await page.getByRole('link', { name: /Back to the demos/ }).click()
  await expect(page.locator('#pair output')).toHaveText('2 of 4 pouches loaded')
  for (const width of [320, 390, 820, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
  }
  expect(errors).toEqual([])
})

test('legacy keys node and scene names separately and prioritizes include among siblings', async ({
  page,
}) => {
  await page.goto('/legacy')
  const result = await page.evaluate(async () => {
    const data = {
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ name: 'Part', nodes: [0] }],
      nodes: [
        { name: 'Group', children: [1, 2, 3] },
        { name: 'Part' },
        { name: 'constructor' },
        { name: 'Other' },
      ],
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)]))
    try {
      const { parser, scene } = await new window.LazyGLTFLoader.LazyGLTFLoader().loadAsync(url, {
        include: ['Part'],
        exclude: ['constructor'],
      })
      const ids = [
        parser.getIndexOf('Part'),
        parser.getIndexOf('Part', 'scenes'),
        parser.getIndexOf('constructor'),
      ]
      const deferred = !scene.getObjectByName('Other')
      const child = await parser.lazyNode('Other')
      return { ids, deferred, mounted: child === scene.getObjectByName('Other') }
    } finally {
      URL.revokeObjectURL(url)
    }
  })
  expect(result).toEqual({ ids: [1, 0, 2], deferred: true, mounted: true })
})

for (const lazy of [true, false]) {
  test(
    'legacy propagates an afterRoot rejection in ' + (lazy ? 'lazy' : 'eager') + ' mode',
    async ({ page }) => {
      await page.goto('/legacy')
      const result = await page.evaluate(
        async ({ url, optional, lazy }) => {
          const loader = new window.LazyGLTFLoader.LazyGLTFLoader()
          loader.register(() => ({
            name: 'BrokenPlugin',
            afterRoot: async () => {
              throw Error('Rejected by plugin')
            },
          }))
          return loader.loadAsync(url, lazy ? { exclude: [optional] } : undefined).then(
            () => '',
            (err) => err.message,
          )
        },
        { ...vehicle, lazy },
      )
      expect(result).toBe('Rejected by plugin')
    },
  )
}
