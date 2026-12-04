import { describe, it, expect, vi, afterEach } from 'vitest'
import { memoryStorage } from '../src/index'
import {
  analyticsPlugin,
  backgroundSyncPlugin,
  batchingPlugin,
  compressionPlugin,
  encryptionPlugin,
  syncUIPlugin,
} from '../src/plugins'
import type { BatchCompleteEvent, Operation } from '../src/types'
import { deferred, httpError, makeKit, waitFor } from './helpers'

const kits: Array<{ destroy(): Promise<void> }> = []
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  await Promise.all(kits.splice(0).map((k) => k.destroy().catch(() => undefined)))
})

async function started(config: Parameters<typeof makeKit>[0]) {
  const made = makeKit(config)
  kits.push(made.kit)
  await made.kit.init()
  return made
}

describe('batching plugin', () => {
  it('sends grouped operations through batchExecutor and removes them on success', async () => {
    const batches: number[][] = []
    const { kit, calls } = await started({
      autoSync: false,
      plugins: [
        batchingPlugin({
          maxBatchSize: 2,
          batchExecutor: async (ops) => {
            batches.push(ops.map((o) => o.payload as number))
            return ops.map((o) => ({ saved: o.payload }))
          },
        }),
      ],
    })
    const complete: BatchCompleteEvent[] = []
    kit.on('batch-complete', (e) => complete.push(e))
    for (let i = 1; i <= 3; i++) kit.push({ resource: 'items', method: 'POST', payload: i })
    kit.push({ resource: 'other', method: 'POST', payload: 9 })
    const results = await kit.sync()
    expect(batches).toEqual([[1, 2], [3], [9]])
    expect(calls).toEqual([]) // everything goes through the batch endpoint
    expect(results.every((r) => r.success)).toBe(true)
    expect(complete[0]!.allSuccessful).toBe(true)
    expect(kit.getQueue()).toEqual([])
  })

  it('handles partial failures per operation and retries only the failed ones', async () => {
    const { kit } = await started({
      autoSync: false,
      retry: { maxAttempts: 1 },
      plugins: [
        batchingPlugin({
          groupByResource: false,
          batchExecutor: async (ops) =>
            ops.map((o) => (o.payload === 2 ? new Error('bad item') : 'ok')),
        }),
      ],
    })
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    kit.push({ resource: 'b', method: 'POST', payload: 2 })
    const results = await kit.sync()
    expect(results.map((r) => r.success)).toEqual([true, false])
    expect(kit.getQueue().map((o) => [o.payload, o.status])).toEqual([[2, 'failed']])
  })

  it("'all-or-nothing' fails the whole batch", async () => {
    const { kit } = await started({
      autoSync: false,
      retry: { maxAttempts: 1 },
      plugins: [
        batchingPlugin({
          errorStrategy: 'all-or-nothing',
          batchExecutor: async (ops) => ops.map((o) => (o.payload === 2 ? new Error('bad') : 'ok')),
        }),
      ],
    })
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    kit.push({ resource: 'a', method: 'POST', payload: 2 })
    expect((await kit.sync()).map((r) => r.success)).toEqual([false, false])
  })

  it('a throwing or malformed batchExecutor fails every operation of the batch', async () => {
    let mode: 'throw' | 'short' = 'throw'
    const { kit } = await started({
      autoSync: false,
      retry: { maxAttempts: 1 },
      plugins: [
        batchingPlugin({
          batchExecutor: async () => {
            if (mode === 'throw') throw new Error('batch endpoint down')
            return ['only one']
          },
        }),
      ],
    })
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    kit.push({ resource: 'a', method: 'POST', payload: 2 })
    expect((await kit.sync()).map((r) => r.error?.message)).toEqual([
      'batch endpoint down',
      'batch endpoint down',
    ])
    mode = 'short'
    for (const op of kit.getQueue()) kit.requeue(op.id)
    const results = await kit.sync()
    expect(results[0]!.error!.message).toMatch(/must resolve with 2 results/)
  })

  it('without batchExecutor each operation uses the regular executor (1.0.0 looped forever)', async () => {
    const { kit, calls } = await started({ plugins: [batchingPlugin({ batchWindow: 10 })] })
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    kit.push({ resource: 'a', method: 'POST', payload: 2 })
    await waitFor(() => calls.length === 2)
    expect(kit.getQueue()).toEqual([])
    expect(kit.getPlugin<any>('batching')!.api.getPendingBatchCount()).toBe(0)
  })

  it('waits for the batch window before auto-syncing; flush() syncs now', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const batches: number[] = []
    const { kit } = await started({
      plugins: [
        batchingPlugin({
          batchWindow: 500,
          batchExecutor: async (ops) => (batches.push(ops.length), ops.map(() => 'ok')),
        }),
      ],
    })
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await vi.advanceTimersByTimeAsync(200)
    kit.push({ resource: 'a', method: 'POST', payload: 2 })
    expect(kit.getPlugin<any>('batching')!.api.getPendingBatchCount()).toBe(2)
    await vi.advanceTimersByTimeAsync(300)
    expect(batches).toEqual([2])

    kit.push({ resource: 'a', method: 'POST', payload: 3 })
    kit.pause() // pausing cancels the scheduled auto-sync
    kit.resume()
    await vi.advanceTimersByTimeAsync(0)
    expect(batches).toEqual([2, 1])

    kit.push({ resource: 'a', method: 'POST', payload: 4 })
    await kit.getPlugin<any>('batching')!.api.flush()
    expect(batches).toEqual([2, 1, 1])
  })

  it('validates options and degrades when uninstalled', async () => {
    expect(() => batchingPlugin({ maxBatchSize: 0 })).toThrow(RangeError)
    const plugin = batchingPlugin()
    plugin.install({
      getStatus: () => {
        throw new Error('not initialized')
      },
    } as any)
    expect(plugin.api.getPendingBatchCount()).toBe(0)
    await plugin.uninstall()
    await plugin.api.flush()
    expect(plugin.api.getPendingBatchCount()).toBe(0)
  })

  it('isolates a broken groupForSync hook', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { kit, calls } = await started({
      autoSync: false,
      plugins: [
        {
          name: 'bad-group',
          version: '1',
          type: 'optional',
          install() {},
          uninstall() {},
          hooks: {
            groupForSync: () => {
              throw new Error('x')
            },
          },
        },
      ],
    })
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await kit.sync()
    expect(calls).toHaveLength(1)
    expect(error).toHaveBeenCalled()
  })

  it('beforeSync cancellation inside a batch', async () => {
    const { kit } = await started({
      autoSync: false,
      plugins: [
        batchingPlugin({ batchExecutor: async (ops) => ops.map(() => 'ok') }),
        {
          name: 'veto',
          version: '1',
          type: 'optional',
          install() {},
          uninstall() {},
          hooks: { beforeSync: (op: Operation) => op.payload !== 1 },
        },
      ],
    })
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    kit.push({ resource: 'a', method: 'POST', payload: 2 })
    const results = await kit.sync()
    expect(results.map((r) => r.success)).toEqual([false, true])

    kit.push({ resource: 'b', method: 'POST', payload: 1 })
    kit.push({ resource: 'b', method: 'POST', payload: 1 })
    expect((await kit.sync()).every((r) => !r.success)).toBe(true)
  })

  it('retry() of a group member while the group starts shares the batch (no double send)', async () => {
    const releaseFirst = deferred<boolean>()
    const firstEntered = deferred()
    const sent: string[] = []
    const { kit, calls } = await started({
      autoSync: false,
      plugins: [
        batchingPlugin({
          batchExecutor: async (ops) => {
            sent.push(...ops.map((o) => o.payload as string))
            return ops.map(() => 'ok')
          },
        }),
        {
          name: 'gate',
          version: '1',
          type: 'optional',
          install() {},
          uninstall() {},
          hooks: {
            beforeSync: (op: Operation) => {
              if (op.payload !== 'a') return true
              firstEntered.resolve(undefined)
              return releaseFirst.promise
            },
          },
        },
      ],
    })
    kit.push({ resource: 'r', method: 'POST', payload: 'a' })
    const b = kit.push({ resource: 'r', method: 'POST', payload: 'b' })
    const run = kit.sync()
    await firstEntered.promise
    const retried = kit.retry(b.operationId)
    releaseFirst.resolve(true)
    const [, retryResult] = await Promise.all([run, retried])
    expect(calls.map((o) => o.payload)).toEqual([])
    expect(sent).toEqual(['a', 'b'])
    expect(retryResult.success).toBe(true)
    expect(kit.getQueue()).toEqual([])
  })
})

describe('encryption plugin', () => {
  it('encrypts payloads at rest and decrypts them on load (1.0.0 stored plaintext)', async () => {
    const storage = memoryStorage()
    const make = () =>
      started({
        autoSync: false,
        storage,
        plugins: [encryptionPlugin({ key: 'passphrase', salt: 'app-salt' })],
      })
    const { kit } = await make()
    kit.push({ resource: 'cards', method: 'POST', payload: { card: '4111-1111' } })
    // Encrypting and persisting is async (Web Crypto): wait for the write, not a fixed delay
    await waitFor(async () => (await storage.getAll()).length === 1)
    const stored = await storage.getAll()
    expect(JSON.stringify(stored)).not.toContain('4111')
    expect(stored[0]!.payload).toMatchObject({ __encrypted: true })
    // in memory the queue stays usable
    expect(kit.getQueue()[0]!.payload).toEqual({ card: '4111-1111' })
    await kit.destroy()

    const { kit: reloaded, calls } = await make()
    expect(reloaded.getQueue()[0]!.payload).toEqual({ card: '4111-1111' })
    await reloaded.sync()
    expect(calls[0]!.payload).toEqual({ card: '4111-1111' })
  })

  it('a wrong key makes init fail instead of losing data', async () => {
    const storage = memoryStorage()
    const { kit } = await started({
      autoSync: false,
      storage,
      plugins: [encryptionPlugin({ key: 'right', salt: 's' })],
    })
    kit.push({ resource: 'a', method: 'POST', payload: { secret: 1 } })
    await waitFor(async () => (await storage.getAll()).length === 1)
    await kit.destroy()
    const { kit: wrong } = makeKit({
      autoSync: false,
      storage,
      plugins: [encryptionPlugin({ key: 'wrong', salt: 's' })],
    })
    kits.push(wrong)
    await expect(wrong.init()).rejects.toThrow(/Could not decrypt/)
    expect(JSON.stringify(await storage.getAll())).toContain('__encrypted')
  })

  it('encryptNetwork encrypts only the executor copy', async () => {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ])
    const plugin = encryptionPlugin({ key, encryptStorage: false, encryptNetwork: true })
    const storage = memoryStorage()
    const { kit, calls } = await started({ autoSync: false, storage, plugins: [plugin] })
    kit.push({ resource: 'a', method: 'POST', payload: { n: 1 } })
    await waitFor(async () => (await storage.getAll()).length === 1)
    expect((await storage.getAll())[0]!.payload).toEqual({ n: 1 })
    await kit.sync()
    const sent = calls[0]!.payload as { iv: string; data: string }
    expect(sent).toMatchObject({ __encrypted: true })
    expect(await plugin.api.decrypt(sent)).toEqual({ n: 1 })
    await plugin.api.rotateKey('new', 'salt2')
    await expect(plugin.api.decrypt(sent)).rejects.toThrow()
    await plugin.api.rotateKey(key)
    expect(await plugin.api.decrypt(sent)).toEqual({ n: 1 })
  })

  it('validates configuration', async () => {
    expect(() => encryptionPlugin({} as any)).toThrow(/requires a key/)
    await expect(encryptionPlugin({ key: 'k' }).install({} as any)).rejects.toThrow(
      /Salt is required/
    )
    const p = encryptionPlugin({ key: 'k', salt: 's' })
    await p.install({} as any)
    await expect(p.api.rotateKey('x')).rejects.toThrow(/Salt is required/)
    await p.uninstall()
    await expect(p.api.encrypt(1)).rejects.toThrow(/not initialized/)
    await expect(p.api.decrypt({ iv: '', data: '' })).rejects.toThrow(/not initialized/)
    vi.stubGlobal('crypto', undefined)
    await expect(encryptionPlugin({ key: 'k', salt: 's' }).install({} as any)).rejects.toThrow(
      /Web Crypto/
    )
  })

  it('leaves already-encrypted payloads alone', async () => {
    const p = encryptionPlugin({ key: 'k', salt: 's', encryptNetwork: true })
    await p.install({} as any)
    const op = {
      id: 'x',
      payload: { __encrypted: true, iv: 'a', data: 'b' },
      metadata: {},
    } as unknown as Operation
    expect(await p.hooks.beforePersist(op)).toBe(op)
    expect(await p.hooks.beforeExecute(op)).toBe(op)
    const plain = { id: 'y', payload: 1, metadata: {} } as unknown as Operation
    expect(await p.hooks.afterLoad(plain)).toBe(plain)
    const enc = await p.hooks.beforePersist({ ...plain, payload: undefined })
    expect(await p.hooks.afterLoad(enc)).toMatchObject({ payload: null })
  })
})

describe('compression plugin', () => {
  it('compresses large payloads at rest and restores them on load', async () => {
    const storage = memoryStorage()
    const big = { text: 'x'.repeat(5000) }
    const { kit } = await started({
      autoSync: false,
      storage,
      plugins: [compressionPlugin({ threshold: 100 })],
    })
    kit.push({ resource: 'a', method: 'POST', payload: big })
    kit.push({ resource: 'a', method: 'POST', payload: { small: true } })
    // Compression is async (CompressionStream); wait for both writes instead of a fixed delay.
    await vi.waitFor(
      async () => {
        const rows = await storage.getAll()
        expect(rows).toHaveLength(2)
        expect(rows[0]!.payload).toMatchObject({ __compressed: true })
      },
      { timeout: 5000, interval: 10 }
    )
    const stored = await storage.getAll()
    expect(stored[0]!.payload).toMatchObject({ __compressed: true, algorithm: 'gzip' })
    expect(JSON.stringify(stored[0]!.payload).length).toBeLessThan(1000)
    expect(stored[1]!.payload).toEqual({ small: true })
    await kit.destroy()

    const { kit: reloaded } = await started({
      autoSync: false,
      storage,
      plugins: [compressionPlugin({ threshold: 100 })],
    })
    expect(reloaded.getQueue()[0]!.payload).toEqual(big)
  })

  it('compressNetwork compresses the executor copy; api round-trips', async () => {
    const plugin = compressionPlugin({
      algorithm: 'deflate',
      threshold: 10,
      compressStorage: false,
      compressNetwork: true,
    })
    const { kit, calls } = await started({ autoSync: false, plugins: [plugin] })
    kit.push({ resource: 'a', method: 'POST', payload: { text: 'hello hello hello' } })
    await kit.sync()
    expect(calls[0]!.payload).toMatchObject({ __compressed: true, algorithm: 'deflate' })
    const bytes = await plugin.api.compress({ a: 1 })
    expect(await plugin.api.decompress(bytes)).toEqual({ a: 1 })
    await plugin.uninstall()
  })

  it('passes payloads through when CompressionStream is unavailable', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('CompressionStream', undefined)
    vi.stubGlobal('DecompressionStream', undefined)
    const plugin = compressionPlugin({ threshold: 1 })
    plugin.install({} as any)
    expect(warn).toHaveBeenCalled()
    const op = { id: 'x', payload: 'data', metadata: {} } as unknown as Operation
    expect(await plugin.hooks.beforePersist(op)).toBe(op)
    await expect(plugin.api.compress(1)).rejects.toThrow(/not available/)
    await expect(plugin.api.decompress(new Uint8Array())).rejects.toThrow(/not available/)
    const disabled = compressionPlugin({ compressStorage: false })
    expect(await disabled.hooks.beforePersist(op)).toBe(op)
    expect(await disabled.hooks.beforeExecute(op)).toBe(op)
  })
})

describe('analytics plugin', () => {
  it('tracks queue, sync, retry, conflict and network metrics', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    const onEvent = vi.fn()
    const analytics = analyticsPlugin({ onEvent, maxEvents: 5, aggregationInterval: 1000 })
    let fail = true
    const { kit } = await started({
      autoSync: false,
      retry: { baseDelay: 10 },
      conflictStrategy: 'server-wins',
      plugins: [analytics],
      executor: async (op: Operation) => {
        if (op.resource === 'conflict') throw httpError(409, { data: {} })
        if (fail) throw new TypeError('network down')
        return 'ok'
      },
    })
    kit.push({ resource: 'posts', method: 'POST', payload: 1 })
    kit.push({ resource: 'posts', method: 'POST', payload: 2 })
    kit.push({ resource: 'conflict', method: 'POST', payload: 3 })
    await kit.sync()
    fail = false
    kit.setOnline(false)
    await vi.advanceTimersByTimeAsync(3000)
    kit.setOnline(true)
    await vi.advanceTimersByTimeAsync(1000)
    await kit.sync() // autoSync is off: retries parked while offline wait for a sync

    const metrics = analytics.api.getMetrics()
    expect(metrics.totalQueued).toBe(3)
    expect(metrics.totalSynced).toBe(3)
    expect(metrics.totalFailed).toBe(2)
    expect(metrics.totalRetries).toBe(2)
    expect(metrics.totalConflicts).toBe(1)
    expect(metrics.operationsByResource).toEqual({ posts: 2, conflict: 1 })
    expect(metrics.errorsByType).toEqual({ TypeError: 2 })
    expect(metrics.successRate).toBeCloseTo(3 / 5)
    // offline for 3s of 4s (1.0.0 counted offline time as online)
    expect(metrics.networkUptime).toBeCloseTo(0.25, 1)
    expect(analytics.api.getEvents()).toHaveLength(5)
    expect(onEvent).toHaveBeenCalled()
    expect(analytics.api.exportData().metrics.totalQueued).toBe(3)

    analytics.api.clearEvents()
    analytics.api.resetMetrics()
    expect(analytics.api.getEvents()).toEqual([])
    expect(analytics.api.getMetrics().totalQueued).toBe(0)
  })

  it('handles odd resource names and unsubscribes on uninstall', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const analytics = analyticsPlugin({
      trackEvents: true,
      trackPerformance: false,
      aggregationInterval: 0,
      onEvent: () => {
        throw new Error('bad handler')
      },
    })
    const { kit } = await started({ autoSync: false, plugins: [analytics] })
    kit.push({ resource: '__proto__', method: 'POST', payload: 1 })
    kit.push({ resource: 'constructor', method: 'POST', payload: 1 })
    const metrics = analytics.api.getMetrics()
    expect(Object.getOwnPropertyDescriptor(metrics.operationsByResource, '__proto__')?.value).toBe(
      1
    )
    expect(metrics.operationsByResource.constructor).toBe(1)
    expect(error).toHaveBeenCalled()
    await kit.unregister('analytics')
    kit.push({ resource: 'x', method: 'POST', payload: 1 })
    expect(analytics.api.getMetrics().totalQueued).toBe(2)
  })

  it('tracks errors without a name', () => {
    const analytics = analyticsPlugin({ trackEvents: false, aggregationInterval: 0 })
    let any: ((e: any) => void) | undefined
    analytics.install({ isOnline: () => true, onAny: (h: any) => ((any = h), () => {}) } as any)
    any!({ type: 'sync-error', timestamp: 1, operation: { id: 'x' }, error: {} })
    expect(analytics.api.getMetrics().errorsByType).toEqual({ Unknown: 1 })
  })
})

describe('sync-ui plugin', () => {
  it('derives UI state and notifications from events', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ui = syncUIPlugin({ showRetries: true, maxNotifications: 3, notificationDuration: 1000 })
    let fail = true
    const { kit } = await started({
      autoSync: false,
      retry: { maxAttempts: 2, baseDelay: 10_000 },
      conflictStrategy: 'server-wins',
      plugins: [ui],
      executor: async (op: Operation) => {
        if (op.resource === 'c') throw httpError(409, { data: {} })
        if (fail) throw new Error('boom')
        return 'ok'
      },
    })
    const states: number[] = []
    const unsubscribe = ui.api.subscribe((s) => states.push(s.notifications.length))
    ui.api.subscribe(() => {
      throw new Error('bad subscriber')
    })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    kit.push({ resource: 'b', method: 'POST', payload: 1 })
    await kit.sync()
    let state = ui.api.getState()
    expect(state.isSyncing).toBe(false)
    expect(state.lastError?.message).toBe('boom')
    // per failure: 'retry' (info) then 'sync-error' (error); only the last 3 are kept
    expect(state.notifications.map((n) => n.type)).toEqual(['error', 'info', 'error'])
    expect(state.progress).toBe(100)

    fail = false
    kit.push({ resource: 'c', method: 'POST', payload: 1 })
    kit.setOnline(false)
    kit.setOnline(true)
    await kit.sync()
    await vi.advanceTimersByTimeAsync(0)
    state = ui.api.getState()
    expect(state.notifications).toHaveLength(3)
    expect(state.notifications.map((n) => n.message)).toContain('Back online')
    expect(state.lastSync).toBeTypeOf('number')

    await vi.advanceTimersByTimeAsync(1000)
    expect(ui.api.getState().notifications).toEqual([])

    ui.api.addNotification({ type: 'info', message: 'sticky', duration: 0 })
    ui.api.addNotification({ type: 'info', message: 'custom' })
    const id = ui.api.getState().notifications[1]!.id
    ui.api.removeNotification(id)
    expect(ui.api.getState().notifications.map((n) => n.message)).toEqual(['sticky'])
    ui.api.clearNotifications()
    expect(ui.api.getState().notifications).toEqual([])
    expect(states.length).toBeGreaterThan(0)
    expect(error).toHaveBeenCalled()
    unsubscribe()
    await kit.unregister('sync-ui')
  })

  it('keeps a notification with an infinite or over-limit duration', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const ui = syncUIPlugin()
      ui.install({ onAny: () => () => {} } as any)
      ui.api.addNotification({ type: 'info', message: 'sticky', duration: Infinity })
      ui.api.addNotification({ type: 'info', message: 'long', duration: 2 ** 31 })
      await vi.advanceTimersByTimeAsync(1000)
      expect(ui.api.getState().notifications.map((n) => n.message)).toEqual(['sticky', 'long'])
      await ui.uninstall()
    } finally {
      vi.useRealTimers()
    }
  })

  it('supports a custom formatter and quiet options', async () => {
    const ui = syncUIPlugin({
      showSuccess: false,
      showErrors: false,
      formatMessage: (e) => `custom ${e.type}`,
    })
    const { kit } = await started({
      autoSync: false,
      plugins: [ui],
      retry: { maxAttempts: 1 },
      executor: async () => {
        throw new Error('x')
      },
    })
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await kit.sync()
    kit.setOnline(false)
    expect(ui.api.getState().notifications.map((n) => n.message)).toEqual(['You are offline'])
    const success = syncUIPlugin({
      formatMessage: (e) => (e.type === 'sync-success' ? 'yay' : null),
    })
    let handler: ((e: any) => void) | undefined
    success.install({
      onAny: (h: any) => ((handler = h), () => {}),
      getStatus: () => {
        throw new Error('not ready')
      },
    } as any)
    handler!({ type: 'sync-success', timestamp: 1, operation: { resource: 'r' } })
    handler!({ type: 'sync-error', timestamp: 1, operation: { resource: 'r' }, error: undefined })
    handler!({ type: 'conflict', timestamp: 1, operation: { resource: 'r' } })
    expect(success.api.getState().notifications.map((n) => n.message)).toEqual([
      'yay',
      'Error syncing r: unknown error',
      'Conflict detected for r',
    ])
    await success.uninstall()
  })
})

describe('background-sync plugin', () => {
  function fakeServiceWorker() {
    const target = new EventTarget()
    Object.defineProperty(navigator, 'serviceWorker', { value: target, configurable: true })
    vi.stubGlobal('SyncManager', function SyncManager() {})
    return target
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    delete (navigator as any).serviceWorker
  })

  it('registers a sync tag when pushing offline and syncs on SYNC_NOW', async () => {
    const sw = fakeServiceWorker()
    const register = vi.fn(async () => {})
    const registration = { sync: { register, getTags: async () => ['synckit-sync'] } }
    const plugin = backgroundSyncPlugin({ swRegistration: registration as any })
    const { kit, calls } = await started({ autoSync: false, plugins: [plugin] })
    expect(plugin.api.isSupported()).toBe(true)
    expect(plugin.api.isPeriodicSyncSupported()).toBe(false)
    kit.setOnline(false)
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    expect(register).toHaveBeenCalledWith('synckit-sync')
    expect(await plugin.api.getTags()).toEqual(['synckit-sync'])

    kit.setOnline(true)
    sw.dispatchEvent(new MessageEvent('message', { data: { type: 'SYNC_NOW' } }))
    sw.dispatchEvent(new MessageEvent('message', { data: null }))
    await waitFor(() => calls.length === 1)
    await plugin.api.register('custom-tag')
    expect(register).toHaveBeenLastCalledWith('custom-tag')

    await kit.unregister('background-sync')
    sw.dispatchEvent(new MessageEvent('message', { data: { type: 'SYNC_NOW' } }))
  })

  it('registers after a failed attempt that will be retried', async () => {
    fakeServiceWorker()
    const register = vi.fn(async () => {})
    const plugin = backgroundSyncPlugin({
      swRegistration: { sync: { register, getTags: async () => [] } } as any,
    })
    const { kit } = await started({
      autoSync: false,
      retry: { baseDelay: 60_000 },
      plugins: [plugin],
      executor: async () => {
        throw new Error('x')
      },
    })
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await kit.sync()
    expect(register).toHaveBeenCalledTimes(1)
  })

  it('handles periodic sync and registration errors', async () => {
    fakeServiceWorker()
    vi.stubGlobal('PeriodicSyncManager', function PeriodicSyncManager() {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const periodic = { register: vi.fn(async () => {}), unregister: vi.fn(async () => {}) }
    let state = 'granted'
    Object.defineProperty(navigator, 'permissions', {
      value: { query: async () => ({ state }) },
      configurable: true,
    })
    const registration = {
      sync: {
        register: async () => {
          throw new Error('denied')
        },
        getTags: async () => {
          throw new Error('no')
        },
      },
      periodicSync: periodic,
    }
    const plugin = backgroundSyncPlugin({
      swRegistration: registration as any,
      periodicSync: true,
      periodicInterval: 1000,
      autoRegister: false,
    })
    await plugin.install({} as any)
    expect(periodic.register).toHaveBeenCalledWith('synckit-sync', { minInterval: 1000 })
    await plugin.api.register()
    expect(await plugin.api.getTags()).toEqual([])
    await plugin.uninstall()
    expect(periodic.unregister).toHaveBeenCalled()

    state = 'denied'
    await plugin.install({} as any)
    expect(warn).toHaveBeenCalledWith('[synckit] Periodic background sync permission not granted')
    periodic.unregister.mockRejectedValueOnce(new Error('x'))
    await plugin.uninstall()
    Object.defineProperty(navigator, 'permissions', {
      value: {
        query: async () => {
          throw new Error('nope')
        },
      },
      configurable: true,
    })
    await plugin.install({} as any)
    expect(error).toHaveBeenCalled()
    delete (navigator as any).permissions
  })

  it('is inert (and does not throw) without service worker support', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const plugin = backgroundSyncPlugin()
    await plugin.install({} as any)
    expect(warn).toHaveBeenCalled()
    expect(plugin.api.isSupported()).toBe(false)
    await plugin.api.register()
    expect(await plugin.api.getTags()).toEqual([])
    vi.stubGlobal('navigator', undefined)
    expect(plugin.api.isSupported()).toBe(false)
    await plugin.uninstall()
  })

  it('supported but registration missing pieces', async () => {
    fakeServiceWorker()
    vi.stubGlobal('PeriodicSyncManager', function PeriodicSyncManager() {})
    const plugin = backgroundSyncPlugin({
      swRegistration: {} as any,
      periodicSync: true,
      autoRegister: false,
    })
    await plugin.install({} as any)
    await plugin.api.register()
    expect(await plugin.api.getTags()).toEqual([])
    await plugin.uninstall()
  })
})
