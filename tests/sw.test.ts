import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  setupSWHandlers,
  createDefaultSyncHandler,
  processSyncQueue,
  messageAllClients,
  messageClient,
  registerSyncHandler,
  SERVICE_WORKER_TEMPLATE,
  generateServiceWorker,
  registerServiceWorker,
  unregisterServiceWorker,
  waitForServiceWorker,
  isServiceWorkerRegistered,
  updateServiceWorker,
  skipWaiting,
  claimClients,
} from '../src/sw'
import { createSyncKit } from '../src/index'
import { flush } from './helpers'

interface FakeClient {
  id: string
  postMessage: ReturnType<typeof vi.fn>
}

function fakeScope(clients: FakeClient[] = []) {
  const target = new EventTarget()
  const scope = Object.assign(target, {
    skipWaiting: vi.fn(async () => {}),
    clients: {
      claim: vi.fn(async () => {}),
      matchAll: vi.fn(async () => clients),
      get: vi.fn(async (id: string) => clients.find((c) => c.id === id)),
    },
  })
  vi.stubGlobal('self', scope)
  return scope
}

function extendable(type: string, extra: Record<string, unknown>) {
  const waits: Promise<unknown>[] = []
  const event = Object.assign(new Event(type), extra, {
    waitUntil: (p: Promise<unknown>) => waits.push(p),
  })
  return { event, waits }
}

const kits: Array<{ destroy(): Promise<void> }> = []
afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(kits.splice(0).map((k) => k.destroy().catch(() => undefined)))
})

async function queueInIndexedDB(name: string, payloads: number[]) {
  const kit = createSyncKit<number>({
    name,
    storage: 'indexeddb',
    autoSync: false,
    executor: async () => 1,
  })
  kits.push(kit)
  await kit.init()
  payloads.forEach((payload, i) =>
    kit.push({
      resource: 'a',
      method: 'POST',
      payload,
      priority: i === payloads.length - 1 ? 'high' : 'normal',
    })
  )
  await flush(30)
  await kit.destroy()
}

describe('service worker handlers', () => {
  it('exports working helpers (1.0.0 exported only placeholders)', () => {
    expect(registerSyncHandler).toBe(setupSWHandlers)
    expect(SERVICE_WORKER_TEMPLATE).toContain("from '@oxog/synckit/sw'")
  })

  it('routes sync, periodic sync and message events', async () => {
    const scope = fakeScope()
    const onSync = vi.fn(async () => {})
    const onPeriodicSync = vi.fn(async () => {
      throw new Error('periodic failed')
    })
    const onMessage = vi.fn()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    setupSWHandlers({ tagPrefix: 'app', onSync, onPeriodicSync, onMessage, enableLogging: true })

    const ignored = extendable('sync', { tag: 'other' })
    scope.dispatchEvent(ignored.event)
    expect(ignored.waits).toHaveLength(0)

    const sync = extendable('sync', { tag: 'app-1', lastChance: false })
    scope.dispatchEvent(sync.event)
    await Promise.all(sync.waits)
    expect(onSync).toHaveBeenCalledWith(sync.event)

    const periodic = extendable('periodicsync', { tag: 'app' })
    scope.dispatchEvent(periodic.event)
    await Promise.all(periodic.waits)
    scope.dispatchEvent(extendable('periodicsync', { tag: 'zzz' }).event)
    expect(onPeriodicSync).toHaveBeenCalledTimes(1)

    scope.dispatchEvent(extendable('message', { data: { type: 'SKIP_WAITING' } }).event)
    expect(scope.skipWaiting).toHaveBeenCalled()
    const claim = extendable('message', { data: { type: 'CLAIM_CLIENTS' } })
    scope.dispatchEvent(claim.event)
    await Promise.all(claim.waits)
    expect(scope.clients.claim).toHaveBeenCalled()
    const custom = extendable('message', { data: { type: 'CUSTOM' } })
    scope.dispatchEvent(custom.event)
    await Promise.all(custom.waits)
    expect(onMessage).toHaveBeenCalled()
    expect(log).toHaveBeenCalled()
    expect(error).toHaveBeenCalled()
  })

  it('lets a failing sync reject so the browser retries it (1.0.0 swallowed it)', async () => {
    const scope = fakeScope()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    setupSWHandlers({
      onSync: async () => {
        throw new Error('offline')
      },
    })
    const sync = extendable('sync', { tag: 'synckit-sync', lastChance: false })
    scope.dispatchEvent(sync.event)
    await expect(sync.waits[0]).rejects.toThrow('offline')

    // without handlers nothing is awaited
    setupSWHandlers()
    const quiet = extendable('message', { data: null })
    scope.dispatchEvent(quiet.event)
  })

  it('messages clients', async () => {
    const client = { id: 'c1', postMessage: vi.fn() }
    fakeScope([client])
    await messageAllClients({ type: 'SYNC_NOW' })
    await messageClient('c1', { type: 'GET_QUEUE' })
    await messageClient('missing', { type: 'GET_QUEUE' })
    expect(client.postMessage).toHaveBeenCalledTimes(2)
  })
})

describe('processSyncQueue', () => {
  it('sends the stored queue in order and removes synced operations', async () => {
    await queueInIndexedDB('sw-app', [1, 2, 3])
    fakeScope()
    const executor = vi.fn(async (ops: unknown[]) =>
      ops.map((op) => ((op as { payload: number }).payload === 1 ? new Error('rejected') : 'ok'))
    )
    const result = await processSyncQueue(executor, {
      dbName: 'synckit-sw-app',
      deferToOpenClients: false,
    })
    expect(executor.mock.calls[0]![0].map((op: any) => op.payload)).toEqual([3, 1, 2])
    expect(result.synced).toHaveLength(2)
    expect(result.failed).toHaveLength(1)

    // the page sees only the failed operation, scheduled for retry
    const kit = createSyncKit<number>({
      name: 'sw-app',
      storage: 'indexeddb',
      autoSync: false,
      executor: async () => 1,
    })
    kits.push(kit)
    await kit.init()
    expect(kit.getQueue().map((op) => [op.payload, op.status, op.attempts])).toEqual([
      [1, 'failed', 1],
    ])
  })

  it('defers to open pages to avoid duplicate submissions', async () => {
    const client = { id: 'page', postMessage: vi.fn() }
    fakeScope([client])
    const executor = vi.fn(async () => [])
    const result = await processSyncQueue(executor)
    expect(result.deferred).toBe(true)
    expect(executor).not.toHaveBeenCalled()
    expect(client.postMessage).toHaveBeenCalledWith({ type: 'SYNC_NOW' })
  })

  it('handles an empty queue and validates executor results', async () => {
    fakeScope()
    expect(await processSyncQueue(async () => [], { deferToOpenClients: false })).toMatchObject({
      synced: [],
    })
    await queueInIndexedDB('sw-bad', [1])
    await expect(
      processSyncQueue(async () => [], { dbName: 'synckit-sw-bad', deferToOpenClients: false })
    ).rejects.toThrow(/must resolve with 1 results/)
  })

  it('the default handler reports to clients and rethrows unless lastChance', async () => {
    const client = { id: 'c', postMessage: vi.fn() }
    const scope = fakeScope([])
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await queueInIndexedDB('sw-h', [1])
    const ok = createDefaultSyncHandler(async (ops) => ops.map(() => 'ok'), {
      dbName: 'synckit-sw-h',
    })
    await ok({ lastChance: false } as any)

    scope.clients.matchAll.mockImplementation(async () => [client])
    const failing = createDefaultSyncHandler(
      async () => {
        throw new Error('server down')
      },
      { dbName: 'synckit-sw-h', deferToOpenClients: false }
    )
    await queueInIndexedDB('sw-h', [2])
    await expect(failing({ lastChance: false } as any)).rejects.toThrow('server down')
    await expect(failing({ lastChance: true } as any)).resolves.toBeUndefined()
    expect(client.postMessage).toHaveBeenCalledWith({ type: 'SYNC_ERROR', error: 'server down' })
  })
})

describe('processSyncQueue retry limits and database version', () => {
  const request = <T>(r: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(new Error(String(r.error)))
    })
  async function seed(name: string, version: number, ops: object[]) {
    const open = indexedDB.open(name, version)
    open.onupgradeneeded = () => open.result.createObjectStore('operations', { keyPath: 'id' })
    const db = await request(open)
    const tx = db.transaction('operations', 'readwrite')
    ops.forEach((op) => tx.objectStore('operations').put(op))
    await new Promise((resolve) => (tx.oncomplete = resolve))
    db.close()
  }
  async function stored(name: string) {
    const db = await request(indexedDB.open(name))
    const all = await request(db.transaction('operations').objectStore('operations').getAll())
    db.close()
    return all
  }
  const op = (id: string, extra: object = {}) => ({
    id,
    payload: id,
    priority: 'normal',
    status: 'pending',
    seq: 1,
    attempts: 0,
    nextRetryAt: null,
    ...extra,
  })
  const failAll = (error: Error) => async (ops: unknown[]) => ops.map(() => error)

  it('stops retrying after maxAttempts and for non-retryable errors, like the page', async () => {
    fakeScope()
    await seed('limit', 1, [op('x', { attempts: 3, status: 'failed', nextRetryAt: 1 }), op('y')])
    await processSyncQueue(failAll(new Error('down')), {
      dbName: 'limit',
      deferToOpenClients: false,
      maxAttempts: 4,
    })
    expect(
      (await stored('limit')).map((o: any) => [o.id, o.attempts, o.nextRetryAt === null])
    ).toEqual([
      ['x', 4, true],
      ['y', 1, false],
    ])
    const next = await processSyncQueue(failAll(new Error('down')), {
      dbName: 'limit',
      deferToOpenClients: false,
      maxAttempts: 4,
    })
    expect(next.failed).toEqual(['y'])

    await seed('client-error', 1, [op('z')])
    await processSyncQueue(failAll(Object.assign(new Error('gone'), { status: 404 })), {
      dbName: 'client-error',
      deferToOpenClients: false,
    })
    expect((await stored('client-error'))[0]).toMatchObject({
      status: 'failed',
      attempts: 1,
      nextRetryAt: null,
    })
  })

  it('opens the database at its current version or the configured one', async () => {
    fakeScope()
    const ok = async (ops: unknown[]) => ops.map(() => 'ok')
    await seed('v3', 3, [op('a')])
    expect(
      (await processSyncQueue(ok, { dbName: 'v3', deferToOpenClients: false })).synced
    ).toEqual(['a'])
    await seed('v3-explicit', 3, [op('b')])
    expect(
      (await processSyncQueue(ok, { dbName: 'v3-explicit', deferToOpenClients: false, version: 3 }))
        .synced
    ).toEqual(['b'])
  })
})

describe('service worker template', () => {
  it('generates a worker with safely embedded values', () => {
    const code = generateServiceWorker({
      tagPrefix: "x'); alert(1); ('",
      apiEndpoint: '/api</script>',
      dbName: 'synckit-app',
      enableLogging: false,
      customCode: '// custom',
    })
    expect(code).toContain(`tagPrefix: "x'); alert(1); ('"`)
    expect(code).toContain('"/api\\u003c/script>"')
    expect(code).toContain('dbName: "synckit-app"')
    expect(code).toContain('// custom')
    expect(generateServiceWorker()).toContain('"synckit-sync"')
  })
})

describe('service worker registration (page side)', () => {
  afterEach(() => {
    delete (navigator as any).serviceWorker
  })

  it('degrades without service worker support', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await registerServiceWorker()).toBeNull()
    expect(warn).toHaveBeenCalled()
    expect(await unregisterServiceWorker()).toBe(false)
    expect(await waitForServiceWorker()).toBeNull()
    expect(await isServiceWorkerRegistered()).toBe(false)
    expect(await updateServiceWorker()).toBeNull()
    expect(() => skipWaiting()).not.toThrow()
    expect(() => claimClients()).not.toThrow()
  })

  it('registers, updates and messages the controller', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const worker = Object.assign(new EventTarget(), { state: 'installing' })
    const registration = Object.assign(new EventTarget(), {
      installing: worker,
      update: vi.fn(async () => {}),
      unregister: vi.fn(async () => true),
    })
    const controller = { postMessage: vi.fn() }
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register: vi.fn(async () => registration),
        ready: Promise.resolve(registration),
        getRegistration: vi.fn(async () => registration),
        controller,
      },
    })
    const onRegistered = vi.fn()
    const onUpdateFound = vi.fn()
    const onUpdated = vi.fn()
    expect(
      await registerServiceWorker({
        onRegistered,
        onUpdateFound,
        onUpdated,
        autoUpdateInterval: 1000,
      })
    ).toBe(registration)
    registration.dispatchEvent(new Event('updatefound'))
    worker.state = 'activated'
    worker.dispatchEvent(new Event('statechange'))
    expect(onRegistered).toHaveBeenCalled()
    expect(onUpdateFound).toHaveBeenCalled()
    expect(onUpdated).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(registration.update).toHaveBeenCalled()
    vi.useRealTimers()

    expect(await unregisterServiceWorker()).toBe(true)
    expect(await waitForServiceWorker()).toBe(registration)
    expect(await isServiceWorkerRegistered()).toBe(true)
    expect(await updateServiceWorker()).toBe(registration)
    skipWaiting()
    claimClients()
    expect(controller.postMessage.mock.calls).toEqual([
      [{ type: 'SKIP_WAITING' }],
      [{ type: 'CLAIM_CLIENTS' }],
    ])
  })

  it('does not check for updates every millisecond with an infinite autoUpdateInterval', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const registration = Object.assign(new EventTarget(), {
      installing: null,
      update: vi.fn(async () => {}),
      unregister: vi.fn(async () => true),
    })
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { register: vi.fn(async () => registration), ready: Promise.resolve(registration) },
    })
    await registerServiceWorker({ autoUpdateInterval: Infinity })
    expect(vi.getTimerCount()).toBe(0)
    await registerServiceWorker({ autoUpdateInterval: 2 ** 31 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(registration.update).not.toHaveBeenCalled()
    expect(await unregisterServiceWorker()).toBe(true)
    vi.useRealTimers()
  })

  it('stops the auto-update timer on unregistration and re-registration', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let unregistered = false
    const registration = Object.assign(new EventTarget(), {
      installing: null,
      update: vi.fn(async () => {}),
      unregister: vi.fn(async () => unregistered),
    })
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { register: vi.fn(async () => registration), ready: Promise.resolve(registration) },
    })

    await registerServiceWorker({ autoUpdateInterval: 1000 })
    await registerServiceWorker({ autoUpdateInterval: 1000 })
    expect(vi.getTimerCount()).toBe(1)

    // A failed unregistration keeps the registration (and its update checks)
    expect(await unregisterServiceWorker()).toBe(false)
    expect(vi.getTimerCount()).toBe(1)

    unregistered = true
    expect(await unregisterServiceWorker()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(5000)
    expect(registration.update).not.toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('reports registration and lookup failures', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failing = Promise.reject(new Error('not ready'))
    failing.catch(() => {})
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register: vi.fn(async () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- a registration that throws a non-Error value
          throw 'blocked'
        }),
        ready: failing,
        getRegistration: vi.fn(async () => {
          throw new Error('x')
        }),
      },
    })
    const onError = vi.fn()
    expect(await registerServiceWorker({ onError })).toBeNull()
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'blocked' }))
    expect(await unregisterServiceWorker()).toBe(false)
    expect(await waitForServiceWorker()).toBeNull()
    expect(await isServiceWorkerRegistered()).toBe(false)
    expect(await updateServiceWorker()).toBeNull()
    expect(error).toHaveBeenCalled()
  })
})
