// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

describe('server-side rendering safety', () => {
  it('imports every entry point without browser globals', async () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined')
    for (const entry of [
      'index',
      'plugins/index',
      'sw/index',
      'adapters/react/index',
      'adapters/vue/index',
      'adapters/svelte/index',
    ]) {
      const mod = await import(`../src/${entry}`)
      expect(Object.keys(mod).length).toBeGreaterThan(0)
    }
  })

  it('creates an instance and reports a clear error without IndexedDB', async () => {
    const { createSyncKit } = await import('../src/index')
    const kit = createSyncKit({ name: 'ssr', executor: async () => 1 })
    const saved = (globalThis as { indexedDB?: unknown }).indexedDB
    delete (globalThis as { indexedDB?: unknown }).indexedDB
    try {
      await expect(kit.init()).rejects.toThrow(/IndexedDB is not available/)
    } finally {
      ;(globalThis as { indexedDB?: unknown }).indexedDB = saved
    }
    const memory = createSyncKit({ name: 'ssr-memory', storage: 'memory', executor: async () => 1 })
    await memory.init()
    expect(memory.isOnline()).toBe(true)
    await memory.destroy()
  })

  it('the VERSION constant matches package.json', async () => {
    const { VERSION } = await import('../src/index')
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    expect(VERSION).toBe(pkg.version)
  })
})
