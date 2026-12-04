import { describe, it, expect, vi, afterEach } from 'vitest'
import { createSyncKit, SyncKitKernel, memoryStorage, VERSION } from '../src/index'
import type { KernelEvent, Operation, Plugin } from '../src/types'
import { deferred, flush, makeKit, waitFor } from './helpers'

const kits: Array<{ destroy(): Promise<void> }> = []
function track<T extends { destroy(): Promise<void> }>(kit: T): T {
  kits.push(kit)
  return kit
}

afterEach(async () => {
  await Promise.all(kits.splice(0).map((k) => k.destroy().catch(() => undefined)))
})

function plugin(name: string, extra: Partial<Plugin> = {}): Plugin {
  return { name, version: '1.0.0', type: 'optional', install() {}, uninstall() {}, ...extra }
}

describe('createSyncKit', () => {
  it('creates an instance with the core plugins', () => {
    const { kit } = makeKit()
    expect(kit.listPlugins().map((p) => p.name)).toEqual([
      'queue-manager',
      'network-monitor',
      'storage-memory',
      'retry-engine',
      'conflict-resolver',
    ])
  })

  it('requires an executor', () => {
    expect(() => createSyncKit({ name: 'x', executor: undefined as any })).toThrow(/executor/)
  })

  it('rejects unknown storage types', () => {
    expect(() =>
      createSyncKit({ name: 'x', storage: 'cookies' as any, executor: async () => 1 })
    ).toThrow(/Unknown storage type/)
  })

  it('defaults to IndexedDB storage', async () => {
    const kit = track(createSyncKit({ name: 'idb-default', executor: async () => 1 }))
    expect(kit.getPlugin('storage-indexeddb')).toBeDefined()
    await kit.init()
    expect(kit.getQueue()).toEqual([])
  })

  it('exposes the package version', () => {
    expect(typeof VERSION).toBe('string')
  })
})

describe('lifecycle', () => {
  it('requires init before use', () => {
    const { kit } = makeKit()
    expect(() => kit.push({ resource: 'a', method: 'POST', payload: 1 })).toThrow(/not initialized/)
    expect(() => kit.getStatus()).toThrow(/not initialized/)
  })

  it('cannot be initialized twice', async () => {
    const { kit } = makeKit()
    track(kit)
    await kit.init()
    await expect(kit.init()).rejects.toThrow(/already initialized/)
  })

  it('rejects a concurrent init', async () => {
    const { kit } = makeKit()
    track(kit)
    const first = kit.init()
    await expect(kit.init()).rejects.toThrow(/in progress/)
    await first
  })

  it('destroy() resolves, is idempotent and stops the instance', async () => {
    const { kit } = makeKit({ storage: 'indexeddb' })
    await kit.init()
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await kit.destroy()
    await kit.destroy()
    expect(kit.listPlugins()).toEqual([])
    expect(() => kit.getQueue()).toThrow(/destroyed/)
    await expect(kit.init()).rejects.toThrow(/destroyed/)
  })

  it('destroy() during init waits for init to settle', async () => {
    const { kit } = makeKit()
    const init = kit.init()
    await kit.destroy()
    await init
    expect(() => kit.getQueue()).toThrow(/destroyed/)
  })

  it('a failed init can be retried', async () => {
    let fail = true
    const storage = memoryStorage()
    const original = storage.init.bind(storage)
    storage.init = async () => {
      if (fail) throw new Error('disk on fire')
      return original()
    }
    const extra = plugin('extra')
    const { kit } = makeKit({ storage, plugins: [extra] })
    track(kit)
    await expect(kit.init()).rejects.toThrow('disk on fire')
    fail = false
    await kit.init()
    expect(kit.getPlugin('extra')).toBe(extra)
  })

  it('closes a custom storage adapter on destroy', async () => {
    const storage = memoryStorage()
    const close = vi.spyOn(storage, 'close')
    const { kit } = makeKit({ storage })
    await kit.init()
    await kit.destroy()
    expect(close).toHaveBeenCalled()
  })

  it('reports storage close errors without rejecting destroy', async () => {
    const storage = memoryStorage()
    storage.close = async () => {
      throw new Error('close failed')
    }
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { kit } = makeKit({ storage })
    await kit.init()
    await expect(kit.destroy()).resolves.toBeUndefined()
    expect(error).toHaveBeenCalled()
  })

  it('fails init clearly when the configured storage plugin is missing', async () => {
    const kernel = new SyncKitKernel({ name: 'bare', storage: 'memory', executor: async () => 1 })
    await expect(kernel.init()).rejects.toThrow(/storage-memory/)
    const bad = new SyncKitKernel({ name: 'bad', storage: 'nope' as any, executor: async () => 1 })
    await expect(bad.init()).rejects.toThrow(/Unknown storage type/)
  })

  it('works without a network monitor plugin (assumes online)', async () => {
    const calls: string[] = []
    const kernel = new SyncKitKernel({
      name: 'k',
      storage: memoryStorage(),
      executor: async (op) => {
        calls.push(op.id)
      },
    })
    const { queueManager } = await import('../src/plugins/core/queue-manager')
    await kernel.register(queueManager())
    await kernel.init()
    expect(kernel.isOnline()).toBe(true)
    kernel.push({ resource: 'a', method: 'POST', payload: 1 })
    await waitFor(() => calls.length === 1)
    await kernel.destroy()
  })

  it('throws when the queue manager is missing', async () => {
    const kernel = new SyncKitKernel({
      name: 'k',
      storage: memoryStorage(),
      executor: async () => 1,
    })
    await expect(kernel.init()).rejects.toThrow(/Queue manager/)
  })
})

describe('push', () => {
  it('queues and syncs an operation with callbacks', async () => {
    const onSuccess = vi.fn()
    const { kit, calls } = makeKit()
    track(kit)
    await kit.init()
    const events: string[] = []
    kit.onAny((e) => events.push(e.type))
    const { operationId, optimisticId } = kit.push({
      resource: 'posts',
      method: 'POST',
      payload: { title: 'x' },
      onSuccess,
    })
    expect(optimisticId).toBeNull()
    await waitFor(() => onSuccess.mock.calls.length === 1)
    expect(calls[0]!.id).toBe(operationId)
    expect(onSuccess).toHaveBeenCalledWith({ ok: true, id: operationId })
    expect(kit.getQueue()).toEqual([])
    expect(events).toEqual(
      expect.arrayContaining([
        'push',
        'sync-start',
        'sync-success',
        'queue-change',
        'status-change',
      ])
    )
  })

  it('hands the executor a copy, not the queued operation', async () => {
    const { kit, calls } = makeKit({ autoSync: false })
    track(kit)
    await kit.init()
    const { operationId } = kit.push({
      resource: 'a',
      method: 'POST',
      payload: 1,
      metadata: { v: 1 },
    })
    await kit.sync()
    expect(calls[0]!.id).toBe(operationId)
    expect(calls[0]!.metadata).toEqual({ v: 1 })
  })

  it('returns an optimistic id and a rollback that removes the operation', async () => {
    const { kit } = makeKit({ autoSync: false })
    track(kit)
    await kit.init()
    const { operationId, optimisticId, rollback } = kit.push({
      resource: 'a',
      method: 'POST',
      payload: 1,
      optimistic: true,
    })
    expect(optimisticId).toMatch(/^opt_/)
    expect(kit.isPending(operationId)).toBe(true)
    rollback()
    expect(kit.getOperation(operationId)).toBeUndefined()
    expect(kit.isPending(operationId)).toBe(false)
  })

  it('treats an explicit id as an idempotency key', async () => {
    const { kit, calls } = makeKit({ autoSync: false })
    track(kit)
    await kit.init()
    const a = kit.push({ id: 'order-1', resource: 'orders', method: 'POST', payload: 1 })
    const b = kit.push({ id: 'order-1', resource: 'orders', method: 'POST', payload: 1 })
    expect(a.operationId).toBe('order-1')
    expect(b.operationId).toBe('order-1')
    expect(kit.getQueue()).toHaveLength(1)
    await kit.sync()
    expect(calls).toHaveLength(1)
    b.rollback()
  })

  it('validates input', async () => {
    const { kit } = makeKit()
    track(kit)
    await kit.init()
    expect(() => kit.push({ method: 'POST', payload: 1 } as any)).toThrow(TypeError)
    expect(() =>
      kit.push({ resource: 'a', method: 'POST', payload: 1, priority: 'urgent' as any })
    ).toThrow(/priority/)
  })

  it('runs beforePush hooks (modify, reject, async rejected)', async () => {
    const { kit } = makeKit({
      autoSync: false,
      plugins: [
        plugin('upper', {
          hooks: {
            beforePush: (op) =>
              op.resource === 'skip' ? undefined : { ...op, resource: op.resource.toUpperCase() },
          },
        }),
        plugin('guard', {
          hooks: { beforePush: (op) => (op.resource === 'BLOCKED' ? false : op) },
        }),
      ],
    })
    track(kit)
    await kit.init()
    const { operationId } = kit.push({ resource: 'posts', method: 'POST', payload: 1 })
    expect(kit.getOperation(operationId)!.resource).toBe('POSTS')
    kit.push({ resource: 'skip', method: 'POST', payload: 1 })
    expect(() => kit.push({ resource: 'blocked', method: 'POST', payload: 1 })).toThrow(
      /rejected by plugin 'guard'/
    )

    await kit.register(plugin('async', { hooks: { beforePush: (async (op: any) => op) as any } }))
    expect(() => kit.push({ resource: 'x', method: 'POST', payload: 1 })).toThrow(/synchronous/)
  })

  it('isolates afterPush hook errors', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { kit } = makeKit({
      autoSync: false,
      plugins: [
        plugin('boom', {
          hooks: {
            afterPush: () => {
              throw new Error('sync boom')
            },
          },
        }),
        plugin('aboom', {
          hooks: {
            afterPush: async () => {
              throw new Error('async boom')
            },
          },
        }),
      ],
    })
    track(kit)
    await kit.init()
    expect(() => kit.push({ resource: 'a', method: 'POST', payload: 1 })).not.toThrow()
    await flush()
    expect(error.mock.calls.map((c) => String(c[1]))).toEqual(
      expect.arrayContaining(['Error: sync boom', 'Error: async boom'])
    )
  })

  it('batch() tags operations before they are executed', async () => {
    const { kit, calls } = makeKit()
    track(kit)
    await kit.init()
    expect(
      kit.batch('b1', [
        { resource: 'a', method: 'POST', payload: 1 },
        { resource: 'a', method: 'POST', payload: 2 },
      ])
    ).toBe('b1')
    await waitFor(() => calls.length === 2)
    expect(calls.map((c) => c.batchId)).toEqual(['b1', 'b1'])
  })
})

describe('sync ordering and concurrency', () => {
  it('syncs by priority, FIFO within a priority', async () => {
    const { kit, calls } = makeKit<number>({ autoSync: false })
    track(kit)
    await kit.init()
    kit.push({ resource: 'a', method: 'POST', payload: 1, priority: 'low' })
    kit.push({ resource: 'a', method: 'POST', payload: 2, priority: 'normal' })
    kit.push({ resource: 'a', method: 'POST', payload: 3, priority: 'critical' })
    kit.push({ resource: 'a', method: 'POST', payload: 4, priority: 'normal' })
    kit.push({ resource: 'a', method: 'POST', payload: 5, priority: 'high' })
    kit.push({ resource: 'a', method: 'POST', payload: 6, priority: 'critical' })
    expect(kit.getQueue().map((o) => o.payload)).toEqual([3, 6, 5, 2, 4, 1])
    await kit.sync()
    expect(calls.map((c) => c.payload)).toEqual([3, 6, 5, 2, 4, 1])
  })

  it('syncs operations pushed while a sync is in flight', async () => {
    const gate = deferred()
    const seen: number[] = []
    const { kit } = makeKit<number>({
      executor: async (op) => {
        seen.push(op.payload)
        if (op.payload === 1) await gate.promise
      },
    })
    track(kit)
    await kit.init()
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await flush()
    kit.push({ resource: 'a', method: 'POST', payload: 2 })
    gate.resolve(undefined)
    await waitFor(() => kit.getStatus().total === 0)
    expect(seen).toEqual([1, 2])
  })

  it('a critical operation pushed mid-sync jumps ahead of queued ones', async () => {
    const gate = deferred()
    const seen: number[] = []
    const { kit } = makeKit<number>({
      autoSync: false,
      executor: async (op) => {
        seen.push(op.payload)
        if (op.payload === 1) await gate.promise
      },
    })
    track(kit)
    await kit.init()
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    kit.push({ resource: 'a', method: 'POST', payload: 2 })
    const run = kit.sync()
    await flush()
    kit.push({ resource: 'a', method: 'POST', payload: 3, priority: 'critical' })
    gate.resolve(undefined)
    await run
    expect(seen).toEqual([1, 3, 2])
  })

  it('concurrent sync() callers share one run and get the same results', async () => {
    const gate = deferred()
    const { kit, calls } = makeKit({ autoSync: false, executor: async () => gate.promise })
    track(kit)
    await kit.init()
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    const a = kit.sync()
    const b = kit.sync()
    expect(kit.getStatus().isProcessing).toBe(true)
    gate.resolve('done')
    const [ra, rb] = await Promise.all([a, b])
    expect(ra).toHaveLength(1)
    expect(rb).toBe(ra)
    expect(calls).toHaveLength(1)
  })

  it('never executes one operation twice concurrently (retry + retry + sync)', async () => {
    const gate = deferred()
    const { kit, calls } = makeKit({ autoSync: false, executor: async () => gate.promise })
    track(kit)
    await kit.init()
    const { operationId } = kit.push({ resource: 'a', method: 'POST', payload: 1 })
    const all = Promise.all([kit.retry(operationId), kit.retry(operationId), kit.sync()])
    gate.resolve('ok')
    const [r1, r2] = await all
    expect(calls).toHaveLength(1)
    expect(r1).toBe(r2)
  })

  it('does not sync while offline or paused', async () => {
    const { kit, calls } = makeKit()
    track(kit)
    await kit.init()
    kit.setOnline(false)
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    expect(await kit.sync()).toEqual([])
    kit.setOnline(true)
    await waitFor(() => calls.length === 1)

    kit.pause()
    expect(kit.isPaused()).toBe(true)
    kit.push({ resource: 'a', method: 'POST', payload: 2 })
    expect(await kit.sync()).toEqual([])
    expect(kit.getStatus().isPaused).toBe(true)
    kit.resume()
    await waitFor(() => calls.length === 2)
  })

  it('stops the run when going offline mid-sync', async () => {
    const gate = deferred()
    const { kit, calls } = makeKit({ autoSync: false, executor: async () => gate.promise })
    track(kit)
    await kit.init()
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    kit.push({ resource: 'a', method: 'POST', payload: 2 })
    const run = kit.sync()
    await flush()
    kit.setOnline(false)
    gate.resolve('ok')
    expect(await run).toHaveLength(1)
    expect(calls).toHaveLength(1)
    expect(kit.getStatus().pending).toBe(1)
  })

  it('syncs on an interval when configured', async () => {
    const { kit, calls } = makeKit({ autoSync: false, syncInterval: 5 })
    track(kit)
    await kit.init()
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await waitFor(() => calls.length === 1)
  })

  it('configure({ syncInterval }) after init() starts, changes and stops the interval', async () => {
    vi.useFakeTimers()
    try {
      const { kit } = makeKit({ autoSync: false })
      await kit.init()
      const sync = vi.spyOn(kit, 'sync')
      kit.configure({ syncInterval: 100 })
      await vi.advanceTimersByTimeAsync(1000)
      expect(sync).toHaveBeenCalledTimes(10)
      sync.mockClear()
      kit.configure({ syncInterval: 250 })
      await vi.advanceTimersByTimeAsync(1000)
      expect(sync).toHaveBeenCalledTimes(4)
      sync.mockClear()
      kit.configure({ syncInterval: 0 })
      await vi.advanceTimersByTimeAsync(1000)
      expect(sync).not.toHaveBeenCalled()
      await kit.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('an infinite or over-limit syncInterval does not poll every millisecond', async () => {
    vi.useFakeTimers()
    try {
      for (const syncInterval of [Infinity, 2 ** 31]) {
        const { kit } = makeKit({ autoSync: false, syncInterval })
        await kit.init()
        const sync = vi.spyOn(kit, 'sync')
        await vi.advanceTimersByTimeAsync(1000)
        expect(sync).not.toHaveBeenCalled()
        await kit.destroy()
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('options passed as undefined keep their defaults (autoSync)', async () => {
    const { kit, calls } = makeKit({ autoSync: undefined })
    track(kit)
    await kit.init()
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await waitFor(() => calls.length === 1)

    const manual = makeKit({ autoSync: false })
    track(manual.kit)
    await manual.kit.init()
    manual.kit.configure({ autoSync: undefined })
    manual.kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await flush(20)
    expect(manual.calls).toHaveLength(0)
  })

  it('reports sync failures from background syncs instead of rejecting', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { kit } = makeKit()
    track(kit)
    await kit.init()
    await flush()
    const internal = kit as unknown as { runSyncLoop: () => Promise<unknown> }
    internal.runSyncLoop = async () => {
      throw new Error('loop exploded')
    }
    kit.resume()
    await flush()
    expect(error).toHaveBeenCalledWith('[synckit] Sync failed:', expect.any(Error))
  })
})

describe('failures', () => {
  it('marks failed operations, calls onError and emits sync-error', async () => {
    const onError = vi.fn()
    const { kit } = makeKit({
      retry: { maxAttempts: 1 },
      executor: async () => {
        throw new Error('nope')
      },
    })
    track(kit)
    await kit.init()
    const errors: KernelEvent[] = []
    kit.on('sync-error', (e) => errors.push(e))
    const { operationId } = kit.push({ resource: 'a', method: 'POST', payload: 1, onError })
    await waitFor(() => errors.length === 1)
    const op = kit.getOperation(operationId)!
    expect(op.status).toBe('failed')
    expect(op.attempts).toBe(1)
    expect(op.lastError).toBe('nope')
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'nope' }))
    expect(errors[0]).toMatchObject({ willRetry: false, attempt: 1 })
    expect(kit.getStatus()).toMatchObject({ failed: 1, pending: 0, total: 1 })
  })

  it('wraps non-Error rejections', async () => {
    const { kit } = makeKit({
      autoSync: false,
      retry: { maxAttempts: 1 },
      executor: async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- an executor that throws a non-Error value
        throw 'plain string'
      },
    })
    track(kit)
    await kit.init()
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    const [result] = await kit.sync()
    expect(result!.error).toBeInstanceOf(Error)
    expect(result!.error!.message).toBe('plain string')
    kit.push({ resource: 'b', method: 'POST', payload: 1 })
  })

  it('isolates errors thrown by callbacks and hooks', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    let fail = false
    const { kit } = makeKit({
      autoSync: false,
      retry: { maxAttempts: 1 },
      executor: async () => {
        if (fail) throw new Error('x')
        return 1
      },
      plugins: [
        plugin('bad-after', {
          hooks: {
            afterSync: () => {
              throw new Error('hook')
            },
          },
        }),
      ],
    })
    track(kit)
    await kit.init()
    kit.push({
      resource: 'a',
      method: 'POST',
      payload: 1,
      onSuccess: () => {
        throw new Error('cb')
      },
    })
    expect((await kit.sync())[0]!.success).toBe(true)
    fail = true
    kit.push({
      resource: 'a',
      method: 'POST',
      payload: 1,
      onError: () => {
        throw new Error('cb2')
      },
    })
    expect((await kit.sync())[0]!.success).toBe(false)
    expect(error).toHaveBeenCalledWith('[synckit] Error in onSuccess callback:', expect.any(Error))
    expect(error).toHaveBeenCalledWith('[synckit] Error in onError callback:', expect.any(Error))
  })

  it('beforeSync can cancel and a throwing beforeSync fails the operation', async () => {
    let mode: 'cancel' | 'throw' = 'cancel'
    const { kit, calls } = makeKit({
      autoSync: false,
      retry: { maxAttempts: 1 },
      plugins: [
        plugin('gate', {
          hooks: {
            beforeSync: () => {
              if (mode === 'throw') throw new Error('gate broke')
              return false
            },
          },
        }),
      ],
    })
    track(kit)
    await kit.init()
    const { operationId } = kit.push({ resource: 'a', method: 'POST', payload: 1 })
    const [cancelled] = await kit.sync()
    expect(cancelled!.error!.message).toMatch(/cancelled by plugin 'gate'/)
    expect(kit.getOperation(operationId)!.status).toBe('cancelled')
    expect(calls).toHaveLength(0)

    mode = 'throw'
    expect(kit.requeue(operationId)).toBe(true)
    const [failed] = await kit.sync()
    expect(failed!.error!.message).toBe('gate broke')
    expect(kit.getOperation(operationId)!.status).toBe('failed')
  })

  it('beforeExecute transforms only the executor copy', async () => {
    const { kit, calls } = makeKit<{ n: number }>({
      autoSync: false,
      plugins: [
        plugin('double', {
          hooks: { beforeExecute: (op) => ({ ...op, payload: { n: (op.payload as any).n * 2 } }) },
        }),
      ],
    })
    track(kit)
    await kit.init()
    kit.push({ resource: 'a', method: 'POST', payload: { n: 2 } })
    kit.pause()
    kit.resume()
    await kit.sync()
    expect(calls[0]!.payload).toEqual({ n: 4 })
  })

  it('retryAll() retries failed operations; requeue() only accepts finished states', async () => {
    let fail = true
    const { kit, calls } = makeKit({
      autoSync: false,
      retry: { maxAttempts: 1 },
      executor: async () => {
        if (fail) throw new Error('x')
        return 'ok'
      },
    })
    track(kit)
    await kit.init()
    const { operationId } = kit.push({ resource: 'a', method: 'POST', payload: 1 })
    expect(kit.requeue(operationId)).toBe(false) // still pending
    expect(kit.requeue('missing')).toBe(false)
    await kit.sync()
    fail = false
    const results = await kit.retryAll()
    expect(results.map((r) => r.success)).toEqual([true])
    expect(calls).toHaveLength(2)
    await expect(kit.retry('missing')).rejects.toThrow(/not found/)
  })

  it('an operation removed while in flight is not retried', async () => {
    const gate = deferred()
    const { kit } = makeKit({ autoSync: false, executor: async () => gate.promise })
    track(kit)
    await kit.init()
    const { operationId, rollback } = kit.push({ resource: 'a', method: 'POST', payload: 1 })
    const run = kit.sync()
    await flush()
    rollback()
    gate.reject(new Error('server down'))
    const [result] = await run
    expect(result!.success).toBe(false)
    expect(kit.getOperation(operationId)).toBeUndefined()
    expect(kit.getPlugin<any>('retry-engine')!.api.getRetryTime(operationId)).toBeNull()
  })

  it('a success for an operation removed while in flight is harmless', async () => {
    const gate = deferred()
    const { kit } = makeKit({ autoSync: false, executor: async () => gate.promise })
    track(kit)
    await kit.init()
    const { rollback } = kit.push({ resource: 'a', method: 'POST', payload: 1 })
    const run = kit.sync()
    await flush()
    rollback()
    gate.resolve('late')
    expect((await run)[0]!.success).toBe(true)
  })

  it('a late outcome for a removed operation leaves a re-pushed operation with the same id alone', async () => {
    for (const late of ['resolve', 'reject'] as const) {
      const gate = deferred<string>()
      const started = deferred()
      const { kit, calls } = makeKit<number, string>({
        autoSync: false,
        executor: async (op) => {
          if (op.payload === 1) {
            started.resolve(undefined)
            return gate.promise
          }
          return `result-for-${op.payload}`
        },
      })
      track(kit)
      await kit.init()
      const first = kit.push({ id: 'x', resource: 'a', method: 'PUT', payload: 1 })
      const run = kit.sync()
      await started.promise
      first.rollback()
      const onSuccess = vi.fn()
      const onError = vi.fn()
      kit.push({ id: 'x', resource: 'a', method: 'PUT', payload: 2, onSuccess, onError })
      if (late === 'resolve') gate.resolve('late')
      else gate.reject(new Error('late failure'))
      await run
      expect(calls.map((op) => op.payload)).toEqual([1, 2])
      expect(onSuccess).toHaveBeenCalledExactlyOnceWith('result-for-2')
      expect(onError).not.toHaveBeenCalled()
      expect(kit.getQueue()).toHaveLength(0)
    }
  })

  it('in-flight completions after destroy() are ignored', async () => {
    const gate = deferred()
    const { kit } = makeKit({ autoSync: false, executor: async () => gate.promise })
    await kit.init()
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    kit.push({ resource: 'b', method: 'POST', payload: 1 })
    const run = kit.sync()
    await flush()
    await kit.destroy()
    gate.resolve('late')
    expect(await run).toHaveLength(1)

    const gate2 = deferred()
    const { kit: kit2 } = makeKit({ autoSync: false, executor: async () => gate2.promise })
    await kit2.init()
    kit2.push({ resource: 'a', method: 'POST', payload: 1 })
    const run2 = kit2.sync()
    await flush()
    await kit2.destroy()
    gate2.reject(new Error('late failure'))
    expect((await run2)[0]!.success).toBe(false)
  })
})

describe('status and events', () => {
  it('emits status-change when the status actually changes', async () => {
    const { kit } = makeKit({ autoSync: false })
    track(kit)
    const statuses: number[] = []
    kit.on('status-change', (e) => statuses.push(e.status.pending))
    await kit.init()
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    kit.push({ resource: 'a', method: 'POST', payload: 2 })
    await kit.sync()
    expect(statuses[0]).toBe(0)
    expect(statuses).toContain(2)
    expect(statuses[statuses.length - 1]).toBe(0)
  })

  it('emits status-change for pause/resume and network changes', async () => {
    const { kit } = makeKit({ autoSync: false })
    track(kit)
    await kit.init()
    const seen: Array<Partial<Record<string, boolean>>> = []
    kit.on('status-change', (e) =>
      seen.push({ paused: e.status.isPaused, online: e.status.isOnline })
    )
    kit.pause()
    kit.resume()
    kit.setOnline(false)
    kit.setOnline(false)
    kit.setOnline(true)
    expect(seen).toEqual([
      { paused: true, online: true },
      { paused: false, online: true },
      { paused: false, online: false },
      { paused: false, online: true },
    ])
  })

  it('remove() and clear() emit events and report results', async () => {
    const { kit } = makeKit({ autoSync: false })
    track(kit)
    await kit.init()
    const types: string[] = []
    kit.onAny((e) => types.push(e.type))
    const { operationId } = kit.push({ resource: 'a', method: 'POST', payload: 1 })
    expect(kit.remove(operationId)).toBe(true)
    expect(kit.remove(operationId)).toBe(false)
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    kit.clear()
    expect(kit.getQueue()).toEqual([])
    expect(types).toEqual(expect.arrayContaining(['remove', 'clear']))
  })

  it('on/off/onAny subscriptions can be removed', async () => {
    const { kit } = makeKit({ autoSync: false })
    track(kit)
    await kit.init()
    const handler = vi.fn()
    const any = vi.fn()
    kit.on('pause', handler)
    const offAny = kit.onAny(any)
    kit.pause()
    kit.off('pause', handler)
    offAny()
    kit.pause()
    expect(handler).toHaveBeenCalledTimes(1)
    expect(any).toHaveBeenCalledTimes(2) // pause + status-change
  })

  it('configure() and getOptions()', async () => {
    const { kit } = makeKit({ autoSync: false })
    kit.configure({ syncInterval: 10 })
    expect(kit.getOptions().syncInterval).toBe(10)
    expect(kit.getOptions().retry).toMatchObject({ maxAttempts: 5 })
  })

  it('register/unregister plugins with event hooks', async () => {
    const { kit } = makeKit({ autoSync: false })
    track(kit)
    await kit.init()
    const onOnline = vi.fn()
    const onOffline = vi.fn()
    const onQueueChange = vi.fn()
    const onStatusChange = vi.fn(async () => {
      throw new Error('async hook failure is reported')
    })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await kit.register(
      plugin('hooks', { hooks: { onOnline, onOffline, onQueueChange, onStatusChange } })
    )
    await expect(kit.register(plugin('hooks'))).rejects.toThrow(/already registered/)
    kit.setOnline(false)
    kit.setOnline(true)
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await flush()
    expect(onOnline).toHaveBeenCalled()
    expect(onOffline).toHaveBeenCalled()
    expect(onQueueChange).toHaveBeenCalledWith(expect.any(Array))
    expect(onStatusChange).toHaveBeenCalled()
    expect(error).toHaveBeenCalled()
    await kit.unregister('hooks')
    kit.setOnline(false)
    expect(onOffline).toHaveBeenCalledTimes(1)
  })

  it('validates plugins and rolls back failed installs', async () => {
    const { kit } = makeKit()
    await expect(kit.register({} as Plugin)).rejects.toThrow(/name/)
    await expect(kit.register({ name: 'x' } as Plugin)).rejects.toThrow(/version/)
    await expect(kit.register({ name: 'x', version: '1' } as Plugin)).rejects.toThrow(/type/)
    await expect(
      kit.register({ name: 'x', version: '1', type: 'optional' } as Plugin)
    ).rejects.toThrow(/install/)
    await expect(
      kit.register({ name: 'x', version: '1', type: 'optional', install() {} } as unknown as Plugin)
    ).rejects.toThrow(/uninstall/)
    await expect(
      kit.register(
        plugin('broken', {
          hooks: { onOnline: () => {} },
          install() {
            throw new Error('nope')
          },
        })
      )
    ).rejects.toThrow("Failed to install plugin 'broken': nope")
    expect(kit.getPlugin('broken')).toBeUndefined()
  })

  it('reports uninstall errors and keeps going', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { kit } = makeKit()
    await kit.register(
      plugin('bad', {
        uninstall: () => {
          throw new Error('x')
        },
      })
    )
    await kit.unregister('bad')
    await kit.unregister('bad')
    expect(error).toHaveBeenCalled()
  })

  it('event handler errors do not break other handlers', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { kit } = makeKit({ autoSync: false })
    track(kit)
    await kit.init()
    const after = vi.fn()
    kit.on('pause', () => {
      throw new Error('bad handler')
    })
    kit.onAny(() => {
      throw new Error('bad any')
    })
    kit.on('pause', after)
    kit.pause()
    expect(after).toHaveBeenCalled()
    expect(error).toHaveBeenCalled()
  })
})

describe('operation fields', () => {
  it('fills defaults on new operations', async () => {
    const { kit } = makeKit({ autoSync: false })
    track(kit)
    await kit.init()
    const { operationId } = kit.push({ resource: 'a', method: 'PUT', payload: { x: 1 } })
    const op = kit.getOperation(operationId) as Operation
    expect(op).toMatchObject({
      resource: 'a',
      method: 'PUT',
      priority: 'normal',
      status: 'pending',
      attempts: 0,
      lastAttempt: null,
      lastError: null,
      batchId: null,
      metadata: {},
      nextRetryAt: null,
    })
    expect(typeof op.seq).toBe('number')
  })
})
