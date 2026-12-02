import { describe, it, expect, vi, afterEach } from 'vitest'
import { createSyncKit, memoryStorage, indexedDBStorage } from '../src/index'
import { localStoragePlugin } from '../src/plugins'
import type { Operation, StorageAdapter, SyncKit, SyncKitConfig } from '../src/types'
import { deferred, flush, waitFor } from './helpers'

const kits: Array<{ destroy(): Promise<void> }> = []
afterEach(async () => {
  await Promise.all(kits.splice(0).map((k) => k.destroy().catch(() => undefined)))
  localStorage.clear()
})

function kit<P = unknown>(config: Partial<SyncKitConfig<P>> & { name: string }): SyncKit<P> {
  const k = createSyncKit<P>({
    executor: async () => 'ok',
    autoSync: false,
    ...config,
  })
  kits.push(k)
  return k
}

/** Wait for queued writes to reach storage. */
const settle = () => flush(20)

describe('IndexedDB persistence', () => {
  it('persists the queue and replays it after a reload', async () => {
    const first = kit<number>({ name: 'reload', storage: 'indexeddb' })
    await first.init()
    first.push({ resource: 'a', method: 'POST', payload: 1 })
    first.push({ resource: 'a', method: 'POST', payload: 2, priority: 'high' })
    await settle()
    await first.destroy()

    const second = kit<number>({ name: 'reload', storage: 'indexeddb' })
    await second.init()
    expect(second.getQueue().map((op) => op.payload)).toEqual([2, 1])
  })

  it('persists operations that have onSuccess/onError callbacks (1.0.0 lost them)', async () => {
    const first = kit({ name: 'callbacks', storage: 'indexeddb' })
    const errors: Error[] = []
    first.on('storage-error', (e) => errors.push(e.error))
    await first.init()
    first.push({ resource: 'a', method: 'POST', payload: 1, onSuccess: () => {} })
    first.push({ resource: 'b', method: 'POST', payload: 2, onError: () => {} })
    await settle()
    expect(errors).toEqual([])
    await first.destroy()

    const second = kit({ name: 'callbacks', storage: 'indexeddb' })
    await second.init()
    expect(second.getQueue().map((op) => op.resource)).toEqual(['a', 'b'])
    expect(second.getQueue()[0]!.metadata).toEqual({})
  })

  it('keeps FIFO order for operations created in the same millisecond', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const first = kit<number>({ name: 'same-ms', storage: 'indexeddb' })
    await first.init()
    // Explicit ids that sort in reverse order in IndexedDB (keyPath order)
    for (let i = 0; i < 20; i++) {
      first.push({
        id: `op-${String(99 - i).padStart(2, '0')}`,
        resource: 'a',
        method: 'POST',
        payload: i,
      })
    }
    await settle()
    await first.destroy()
    vi.restoreAllMocks()

    const calls: number[] = []
    const second = kit<number>({
      name: 'same-ms',
      storage: 'indexeddb',
      executor: async (op) => {
        calls.push(op.payload)
      },
    })
    await second.init()
    await second.sync()
    expect(calls).toEqual(Array.from({ length: 20 }, (_, i) => i))
  })

  it('replays an operation that was mid-request when the page closed', async () => {
    const hang = deferred()
    const first = kit({ name: 'mid-request', storage: 'indexeddb', executor: () => hang.promise })
    await first.init()
    first.push({ resource: 'a', method: 'POST', payload: 1 })
    void first.sync()
    await settle()
    expect(first.getQueue()[0]!.status).toBe('syncing')
    // tab closes without the request finishing (no destroy)

    const calls: unknown[] = []
    const second = kit({
      name: 'mid-request',
      storage: 'indexeddb',
      autoSync: true,
      executor: async (op) => {
        calls.push(op.payload)
      },
    })
    await second.init()
    await waitFor(() => calls.length === 1)
    expect(second.getQueue()).toEqual([])
  })

  it('resumes scheduled retries after a reload', async () => {
    const first = kit({
      name: 'retry-reload',
      storage: 'indexeddb',
      retry: { baseDelay: 60_000 },
      executor: async () => {
        throw new Error('server down')
      },
    })
    await first.init()
    const { operationId } = first.push({ resource: 'a', method: 'POST', payload: 1 })
    await first.sync()
    const op = first.getOperation(operationId)!
    expect(op.status).toBe('failed')
    expect(op.nextRetryAt).toBeGreaterThan(Date.now())
    await settle()
    await first.destroy()

    const second = kit({ name: 'retry-reload', storage: 'indexeddb', retry: { baseDelay: 60_000 } })
    await second.init()
    const restored = second.getOperation(operationId)!
    expect(restored.status).toBe('failed')
    const retryTime = second.getPlugin<any>('retry-engine')!.api.getRetryTime(operationId)
    expect(retryTime).toBe(restored.nextRetryAt)
  })

  it('drops operations that completed but were not yet removed', async () => {
    const storage = memoryStorage()
    await storage.setAll([
      {
        id: 'done',
        resource: 'a',
        method: 'POST',
        payload: 1,
        priority: 'normal',
        status: 'success',
        createdAt: 1,
        updatedAt: 1,
        attempts: 1,
        lastAttempt: 1,
        lastError: null,
        batchId: null,
        metadata: {},
      },
      {
        id: 'legacy',
        resource: 'a',
        method: 'POST',
        payload: 2,
        priority: 'bogus' as any,
        status: 'pending',
        createdAt: 2,
        updatedAt: 2,
        attempts: 0,
        lastAttempt: null,
        lastError: null,
        batchId: null,
        metadata: undefined as any,
      },
    ])
    const getAll = storage.getAll.bind(storage)
    storage.getAll = async () => [...(await getAll()), null as any]
    const k = kit({ name: 'legacy', storage })
    await k.init()
    await settle()
    expect(k.getQueue().map((op) => [op.id, op.priority])).toEqual([['legacy', 'normal']])
    expect((await getAll()).map((op) => op.id)).toEqual(['legacy'])
  })

  it('reports storage failures with a storage-error event', async () => {
    const storage = memoryStorage()
    storage.setAll = async () => {
      throw new Error('QuotaExceededError')
    }
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const k = kit({ name: 'quota', storage })
    const events: Error[] = []
    k.on('storage-error', (e) => events.push(e.error))
    await k.init()
    k.push({ resource: 'a', method: 'POST', payload: 1 })
    await settle()
    expect(events[0]!.message).toBe('QuotaExceededError')
    expect(error).toHaveBeenCalled()
    // the in-memory queue keeps working
    expect(k.getQueue()).toHaveLength(1)
  })

  it('serializes writes so a slow write never overwrites a newer snapshot', async () => {
    const writes: string[][] = []
    const slow = deferred()
    let first = true
    const storage: StorageAdapter = {
      ...memoryStorage(),
      init: async () => {},
      getAll: async () => [],
      close: async () => {},
      setAll: async (ops: Operation[]) => {
        if (first) {
          first = false
          await slow.promise
        }
        writes.push(ops.map((o) => o.id))
      },
    } as unknown as StorageAdapter
    const k = kit({ name: 'serial', storage })
    await k.init()
    k.push({ id: 'a', resource: 'a', method: 'POST', payload: 1 })
    k.push({ id: 'b', resource: 'a', method: 'POST', payload: 1 })
    slow.resolve(undefined)
    await settle()
    expect(writes).toEqual([['a'], ['a', 'b']])
  })

  it('rejects init with a clear error when IndexedDB is unavailable', async () => {
    const saved = globalThis.indexedDB
    // @ts-expect-error simulate an environment without IndexedDB
    delete globalThis.indexedDB
    try {
      const k = kit({ name: 'no-idb', storage: 'indexeddb' })
      await expect(k.init()).rejects.toThrow(/IndexedDB is not available/)
    } finally {
      globalThis.indexedDB = saved
    }
  })
})

describe('IndexedDB adapter', () => {
  it('implements the StorageAdapter contract', async () => {
    const adapter = indexedDBStorage({ dbName: 'contract' })
    await expect(adapter.getAll()).rejects.toThrow(/not initialized/)
    await Promise.all([adapter.init(), adapter.init()])
    const op = (id: string): Operation => ({
      id,
      resource: 'r',
      method: 'POST',
      payload: { id },
      priority: 'normal',
      status: 'pending',
      createdAt: 1,
      updatedAt: 1,
      attempts: 0,
      lastAttempt: null,
      lastError: null,
      batchId: null,
      metadata: {},
    })
    await adapter.set('a', op('a'))
    await adapter.setAll([op('b'), op('c')])
    expect(await adapter.count()).toBe(2)
    expect((await adapter.get('b'))?.payload).toEqual({ id: 'b' })
    expect(await adapter.get('a')).toBeUndefined()
    await adapter.remove('b')
    expect((await adapter.getAll()).map((o) => o.id)).toEqual(['c'])
    await adapter.clear()
    expect(await adapter.count()).toBe(0)
    await adapter.close()
    await adapter.close()
  })

  it('rejects (and keeps the previous data) when a value cannot be stored', async () => {
    const adapter = indexedDBStorage({ dbName: 'clone' })
    await adapter.init()
    const good = { id: 'ok', metadata: {} } as unknown as Operation
    await adapter.setAll([good])
    const bad = { id: 'bad', metadata: { fn: () => {} } } as unknown as Operation
    await expect(adapter.setAll([bad])).rejects.toThrow()
    expect((await adapter.getAll()).map((o) => o.id)).toEqual(['ok'])
    await adapter.close()
  })

  it('reports open failures and closes on versionchange', async () => {
    const adapter = indexedDBStorage({ dbName: 'versions', version: 2 })
    await adapter.init()
    const older = indexedDBStorage({ dbName: 'versions', version: 1 })
    await expect(older.init()).rejects.toThrow(/Failed to open IndexedDB/)

    // another tab upgrades the database: our connection steps aside
    const newer = indexedDBStorage({ dbName: 'versions', version: 3 })
    await newer.init()
    await expect(adapter.getAll()).rejects.toThrow(/not initialized/)
    await newer.close()
  })

  it('maps a SecurityError (private mode) to a helpful message', async () => {
    const saved = globalThis.indexedDB
    globalThis.indexedDB = {
      open() {
        throw Object.assign(new Error('denied'), { name: 'SecurityError' })
      },
    } as unknown as IDBFactory
    try {
      await expect(indexedDBStorage().init()).rejects.toThrow(/private browsing/)
      globalThis.indexedDB = {
        open() {
          throw new Error('other')
        },
      } as unknown as IDBFactory
      await expect(indexedDBStorage().init()).rejects.toThrow('other')
    } finally {
      globalThis.indexedDB = saved
    }
  })

  it('rejects when the object store is missing', async () => {
    const adapter = indexedDBStorage({ dbName: 'stores', storeName: 'operations' })
    await adapter.init()
    await adapter.close()
    const other = indexedDBStorage({ dbName: 'stores', storeName: 'missing' })
    await other.init()
    await expect(other.getAll()).rejects.toThrow()
    await other.close()
  })
})

describe('localStorage persistence', () => {
  it("storage: 'localstorage' works (1.0.0 rejected on init)", async () => {
    const first = kit<number>({ name: 'ls', storage: 'localstorage' })
    await first.init()
    first.push({ resource: 'a', method: 'POST', payload: 7 })
    await settle()
    await first.destroy()
    expect(JSON.parse(localStorage.getItem('synckit:ls:operations')!)).toHaveLength(1)

    const second = kit<number>({ name: 'ls', storage: 'localstorage' })
    await second.init()
    expect(second.getQueue()[0]!.payload).toBe(7)
  })

  it('accepts the plugin instance as a custom adapter', async () => {
    const adapter = localStoragePlugin({ storageKey: 'custom-key' })
    const k = kit({ name: 'ls2', storage: adapter })
    await k.init()
    k.push({ resource: 'a', method: 'POST', payload: 1 })
    await settle()
    expect(await adapter.count()).toBe(1)
    const stored = (await adapter.getAll())[0]!
    expect(await adapter.get(stored.id)).toMatchObject({ resource: 'a' })
    await adapter.set(stored.id, { ...stored, payload: 2 })
    await adapter.set('new', { ...stored, id: 'new' })
    expect(await adapter.count()).toBe(2)
    await adapter.remove('new')
    await adapter.clear()
    expect(await adapter.getAll()).toEqual([])
  })

  it('fails loudly on corrupt data instead of wiping it', async () => {
    localStorage.setItem('corrupt', '{not json')
    const adapter = localStoragePlugin({ storageKey: 'corrupt' })
    await expect(adapter.getAll()).rejects.toThrow(/not valid JSON/)
    expect(localStorage.getItem('corrupt')).toBe('{not json')
    localStorage.setItem('corrupt', '{"not":"an array"}')
    expect(await adapter.getAll()).toEqual([])
  })

  it('maps quota errors', async () => {
    const adapter = localStoragePlugin()
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw Object.assign(new Error('full'), { name: 'QuotaExceededError' })
    })
    await expect(adapter.setAll([])).rejects.toThrow(/quota exceeded/)
    spy.mockImplementation(() => {
      throw new Error('other')
    })
    await expect(adapter.setAll([])).rejects.toThrow('other')
  })

  it('reports a missing localStorage', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked')
      },
    })
    try {
      await expect(localStoragePlugin().init()).rejects.toThrow(/not available/)
    } finally {
      Object.defineProperty(globalThis, 'localStorage', descriptor!)
    }
  })
})

describe('memory storage', () => {
  it('stores copies and supports the full contract', async () => {
    const adapter = memoryStorage()
    await adapter.init()
    const op = { id: 'a', payload: { n: 1 }, metadata: {} } as unknown as Operation
    await adapter.set('a', op)
    ;(op.payload as { n: number }).n = 2
    expect((await adapter.get('a'))!.payload).toEqual({ n: 1 })
    expect(await adapter.get('missing')).toBeUndefined()
    expect(await adapter.count()).toBe(1)
    await adapter.remove('a')
    await adapter.setAll([op])
    await adapter.clear()
    expect(await adapter.getAll()).toEqual([])
    await adapter.close()
    adapter.uninstall()
  })
})
