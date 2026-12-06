// Guard clauses and fallback paths that vitest 4's AST-aware v8 coverage reports as
// separate branches: plugins driven by stub kernels, adapters without optional core
// plugins, and service-worker queue records with missing fields.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createApp, defineComponent, h } from 'vue'
import { get } from 'svelte/store'
import { EventBus } from '../src/kernel/event-bus'
import { networkMonitor } from '../src/index'
import { analyticsPlugin, syncUIPlugin } from '../src/plugins'
import * as vueAdapter from '../src/adapters/vue'
import { createStatusStore, createQueueStore, createOnlineStore } from '../src/adapters/svelte'
import { setupSWHandlers, processSyncQueue, createDefaultSyncHandler } from '../src/sw'
import type { KernelEvent } from '../src/types'
import { deferred } from './helpers'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

type Handler = (event: KernelEvent) => void

/** Minimal kernel for adapters: no plugins unless a queue API is given. */
function stubKernel(queueApi?: object): any {
  return {
    getPlugin: (name: string) =>
      name === 'queue-manager' && queueApi ? { api: queueApi } : undefined,
    on: () => () => {},
    isOnline: () => false,
    isPaused: () => false,
  }
}

/** Minimal kernel for plugins: records the onAny handler. */
function eventKernel(extra: object = {}) {
  let handler: Handler | undefined
  const kernel = {
    isOnline: () => true,
    onAny: (h: Handler) => ((handler = h), () => {}),
    ...extra,
  }
  return {
    kernel: kernel as any,
    emit: (event: Record<string, unknown>) => handler!(event as unknown as KernelEvent),
  }
}

describe('EventBus bookkeeping', () => {
  it('counts listeners and ignores removals for unknown types', () => {
    const bus = new EventBus()
    const handler = vi.fn()
    expect(bus.listenerCount('online')).toBe(0)
    bus.on('online', handler)
    expect(bus.listenerCount('online')).toBe(1)
    expect(bus.eventTypes()).toEqual(['online'])
    expect(() => bus.off('offline', handler)).not.toThrow()
    bus.off('online', handler)
    expect(bus.eventTypes()).toEqual([])
  })
})

describe('analytics plugin branches', () => {
  it('skips performance tracking and the event callback when disabled', () => {
    const analytics = analyticsPlugin({ trackPerformance: false })
    const { kernel, emit } = eventKernel()
    analytics.install(kernel)
    const operation = { id: 'a', resource: 'r' }
    emit({ type: 'push', timestamp: 1, operation })
    emit({ type: 'sync-start', timestamp: 2, operation })
    emit({ type: 'sync-success', timestamp: 3, operation })
    expect(analytics.api.getMetrics()).toMatchObject({
      totalQueued: 1,
      totalSynced: 1,
      avgSyncTime: 0,
    })
    expect(analytics.api.getEvents()).toHaveLength(3)
  })

  it('keeps the last 100 sync times and ignores successes without a start', async () => {
    const analytics = analyticsPlugin()
    const { kernel, emit } = eventKernel()
    analytics.install(kernel)
    emit({ type: 'sync-success', timestamp: 1, operation: { id: 'never-started', resource: 'r' } })
    for (let i = 0; i < 101; i++) {
      const operation = { id: `op-${i}`, resource: 'r' }
      emit({ type: 'sync-start', timestamp: 1, operation })
      emit({ type: 'sync-success', timestamp: 2, operation })
    }
    expect(analytics.api.getMetrics().totalSynced).toBe(102)
    await analytics.uninstall()
    analytics.api.resetMetrics()
    expect(analytics.api.getMetrics().networkUptime).toBe(1)
  })
})

describe('sync-ui plugin branches', () => {
  it('sync UI keeps notificationDuration 0 (no auto-removal) and maxNotifications 0 (keep none)', () => {
    vi.useFakeTimers()
    try {
      const persistent = syncUIPlugin({ notificationDuration: 0 })
      persistent.install(eventKernel({ getStatus: () => ({ pending: 0, syncing: 0 }) }).kernel)
      persistent.api.addNotification({ type: 'info', message: 'stays' })
      vi.advanceTimersByTime(60_000)
      expect(persistent.api.getState().notifications.map((n) => n.message)).toEqual(['stays'])

      const none = syncUIPlugin({ maxNotifications: 0 })
      none.install(eventKernel({ getStatus: () => ({ pending: 0, syncing: 0 }) }).kernel)
      none.api.addNotification({ type: 'info', message: 'dropped' })
      expect(none.api.getState().notifications).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('tracks runs quietly and trims notifications without timers', async () => {
    const ui = syncUIPlugin({ showSuccess: false, maxNotifications: 1 })
    const { kernel, emit } = eventKernel({ getStatus: () => ({ pending: 0, syncing: 0 }) })
    ui.install(kernel)
    const operation = { id: 'a', resource: 'r' }

    emit({ type: 'sync-start', timestamp: 1, operation })
    expect(ui.api.getState().progress).toBe(0) // nothing completed, nothing queued
    emit({ type: 'sync-start', timestamp: 1, operation: { id: 'b', resource: 'r' } })
    expect(ui.api.getState().syncingCount).toBe(2)
    emit({ type: 'sync-success', timestamp: 2, operation })
    emit({ type: 'retry', timestamp: 3, operation, attempt: 2 })
    expect(ui.api.getState().notifications).toEqual([]) // success and retries are not shown

    ui.api.addNotification({ type: 'info', message: 'one', duration: 0 })
    ui.api.addNotification({ type: 'info', message: 'two', duration: 0 })
    const [kept] = ui.api.getState().notifications
    expect(kept!.message).toBe('two')
    ui.api.removeNotification(kept!.id)
    expect(ui.api.getState().notifications).toEqual([])

    await ui.uninstall()
    // a late event after uninstall must not touch the (gone) kernel
    expect(() => emit({ type: 'sync-start', timestamp: 4, operation })).not.toThrow()
  })
})

describe('network monitor branches', () => {
  it('ignores repeated ping results and pings that finish after uninstall', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    let mode: 'down' | 'up' | 'hang' = 'down'
    const hanging = deferred<Response>()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        if (mode === 'down') throw new TypeError('Failed to fetch')
        if (mode === 'hang') return hanging.promise
        return new Response(null)
      })
    )
    const events: string[] = []
    const monitor = networkMonitor({ pingUrl: '/ping', pingInterval: 1000, pingTimeout: 50 })
    monitor.install({ emit: (e: { type: string }) => events.push(e.type) } as any)

    await vi.advanceTimersByTimeAsync(1000) // two failed pings
    mode = 'up'
    await vi.advanceTimersByTimeAsync(2000) // two successful pings
    expect(events).toEqual(['offline', 'online'])

    mode = 'hang'
    await vi.advanceTimersByTimeAsync(1000)
    monitor.uninstall()
    hanging.resolve(new Response(null))
    await vi.advanceTimersByTimeAsync(0)
    expect(events).toEqual(['offline', 'online'])
  })

  it('ignores a repeated offline event', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const events: string[] = []
    const monitor = networkMonitor()
    monitor.install({ emit: (e: { type: string }) => events.push(e.type) } as any)
    window.dispatchEvent(new Event('offline'))
    await vi.advanceTimersByTimeAsync(300)
    window.dispatchEvent(new Event('offline'))
    await vi.advanceTimersByTimeAsync(300)
    expect(events).toEqual(['offline'])
    monitor.uninstall()
    window.dispatchEvent(new Event('online'))
  })
})

describe('adapters without optional core plugins', () => {
  it('Svelte stores keep their defaults', () => {
    const kernel = stubKernel()
    expect(get(createStatusStore(kernel))).toMatchObject({ total: 0, isIdle: true })
    expect(get(createQueueStore(kernel)).operations).toEqual([])
    expect(get(createOnlineStore(kernel))).toEqual({
      isOnline: false,
      networkType: null,
      effectiveType: null,
    })
  })

  it('Vue composables keep their defaults', () => {
    let state: any
    const App = defineComponent({
      setup() {
        state = {
          status: vueAdapter.useSyncStatus(),
          queue: vueAdapter.useSyncQueue(),
          online: vueAdapter.useOnline(),
        }
        return () => h('p')
      },
    })
    const app = createApp(App)
    app.provide(vueAdapter.SyncKitKey, stubKernel())
    app.mount(document.createElement('div'))
    expect(state.status.total.value).toBe(0)
    expect(state.queue.operations.value).toEqual([])
    expect(state.online.isOnline.value).toBe(false)
    expect(state.online.networkType.value).toBeNull()
    app.unmount()
  })

  it('Vue status is not idle while something syncs', () => {
    let status: any
    const App = defineComponent({
      setup() {
        status = vueAdapter.useSyncStatus()
        return () => h('p')
      },
    })
    const app = createApp(App)
    app.provide(
      vueAdapter.SyncKitKey,
      stubKernel({ countByStatus: () => ({ pending: 0, syncing: 1, failed: 0 }), count: () => 1 })
    )
    app.mount(document.createElement('div'))
    expect(status.isIdle.value).toBe(false)
    app.unmount()
  })

  it('Vue useSync works outside a component and useOnline without navigator', () => {
    const app = createApp({ render: () => null })
    app.provide(vueAdapter.SyncKitKey, stubKernel())
    const sync = app.runWithContext(() => vueAdapter.useSync())
    expect(sync.isPaused.value).toBe(false)

    vi.stubGlobal('navigator', undefined)
    let online: any
    const App = defineComponent({
      setup() {
        online = vueAdapter.useOnline()
        expect(online.isOnline.value).toBe(true) // assumed online without navigator
        return () => h('p')
      },
    })
    const other = createApp(App)
    other.provide(vueAdapter.SyncKitKey, stubKernel())
    other.mount(document.createElement('div'))
    expect(online.isOnline.value).toBe(false) // then follows the kernel
    other.unmount()
  })
})

function fakeScope() {
  const scope = Object.assign(new EventTarget(), {
    skipWaiting: vi.fn(async () => {}),
    clients: {
      claim: vi.fn(async () => {}),
      matchAll: vi.fn(async () => []),
      get: vi.fn(async () => undefined),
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

async function seedQueue(dbName: string, records: Array<Record<string, unknown>>): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(dbName, 1)
    request.onupgradeneeded = () =>
      request.result.createObjectStore('operations', { keyPath: 'id' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () =>
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the IndexedDB error as reported
      reject(request.error)
  })
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('operations', 'readwrite')
    records.forEach((record) => tx.objectStore('operations').put(record))
    tx.oncomplete = () => resolve()
    tx.onerror = () =>
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the IndexedDB error as reported
      reject(tx.error)
  })
  db.close()
}

async function readQueue(dbName: string): Promise<Array<Record<string, unknown>>> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(dbName, 1)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () =>
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the IndexedDB error as reported
      reject(request.error)
  })
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('operations', 'readonly').objectStore('operations').getAll()
      request.onsuccess = () => resolve(request.result as Array<Record<string, unknown>>)
      request.onerror = () =>
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the IndexedDB error as reported
        reject(request.error)
    })
  } finally {
    db.close()
  }
}

describe('service worker branches', () => {
  it('ignores matching sync tags when no handler is registered', () => {
    const scope = fakeScope()
    setupSWHandlers({ tagPrefix: 'app' })
    const sync = extendable('sync', { tag: 'app-1' })
    const periodic = extendable('periodicsync', { tag: 'app-2' })
    scope.dispatchEvent(sync.event)
    scope.dispatchEvent(periodic.event)
    expect(sync.waits).toHaveLength(0)
    expect(periodic.waits).toHaveLength(0)
  })

  it('orders records with missing fields and keeps failed ones', async () => {
    fakeScope()
    await seedQueue('sw-sparse', [
      { id: 'low', status: 'syncing', priority: 'low', seq: 1, createdAt: 1 },
      { id: 'retrying', status: 'failed', nextRetryAt: 5, seq: 2, createdAt: 1 },
      { id: 'parked', status: 'failed' },
      { id: 'odd-priority', status: 'pending', priority: 'urgent?' },
      { id: 'bare', status: 'pending' },
      { id: 'late', status: 'pending', createdAt: 9 },
      { id: 'early', status: 'pending', createdAt: 3 },
    ])
    const executor = vi.fn(async (ops: unknown[]) =>
      ops.map((op) => ((op as { id: string }).id === 'bare' ? new Error('rejected') : 'ok'))
    )
    const result = await processSyncQueue(executor, {
      dbName: 'sw-sparse',
      deferToOpenClients: false,
    })
    expect(executor.mock.calls[0]![0].map((op: any) => op.id)).toEqual([
      'retrying',
      'bare', // ties keep store (id) order
      'odd-priority', // unknown priority ranks as normal
      'early',
      'late',
      'low',
    ])
    expect(result.failed).toEqual(['bare'])
    const left = await readQueue('sw-sparse')
    expect(left.map((op) => [op.id, op.status, op.attempts]).sort()).toEqual([
      ['bare', 'failed', 1],
      ['parked', 'failed', undefined],
    ])
  })

  it('the default handler reports non-Error failures as text', async () => {
    const scope = fakeScope()
    const client = { id: 'c', postMessage: vi.fn() }
    scope.clients.matchAll.mockImplementation(async () => [client] as any)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await seedQueue('sw-text', [{ id: 'x', status: 'pending' }])
    const handler = createDefaultSyncHandler(
      async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- a server that throws a non-Error value
        throw 'server said no'
      },
      { dbName: 'sw-text', deferToOpenClients: false }
    )
    await expect(handler({ lastChance: true } as any)).resolves.toBeUndefined()
    expect(client.postMessage).toHaveBeenCalledWith({ type: 'SYNC_ERROR', error: 'server said no' })
  })
})
