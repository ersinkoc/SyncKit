/**
 * README examples, verbatim. Every ```ts / ```typescript / ```tsx block of
 * README.md is reproduced below between `README` markers (imports omitted: they
 * are hoisted to the top of this file and point at the package source) and run
 * in happy-dom. Nothing leaves the process: `fetch` (the transport the examples'
 * executors use) is replaced by an in-memory server per test, IndexedDB is
 * fake-indexeddb (tests/setup.ts), `localStorage` is happy-dom's in-memory one and
 * the service worker registration is a stub. Names the examples take for granted
 * (`executor`, `data`, `updatedPost`, `postBatch`, `sendToAnalytics`, `App`, ...)
 * are declared just before each block. The drift guard at the bottom fails when
 * the README changes without this file, and checks that every name a README block
 * imports is exported by the entry it is imported from.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React, { type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { createApp, defineComponent, h } from 'vue'
import { createSyncKit, type Operation } from '../../src/index'
import { SyncKitProvider, useSync, useSyncStatus } from '../../src/adapters/react'
import * as vueAdapter from '../../src/adapters/vue'
import {
  localStoragePlugin,
  batchingPlugin,
  compressionPlugin,
  encryptionPlugin,
  backgroundSyncPlugin,
  syncUIPlugin,
  analyticsPlugin,
} from '../../src/plugins'
import { flush, httpError, waitFor } from '../helpers'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Lets React commit (inside act) until `condition` holds. */
async function settle(condition: () => boolean): Promise<void> {
  const start = Date.now()
  for (;;) {
    await act(async () => flush(5))
    if (condition()) return
    if (Date.now() - start > 2000) throw new Error('settle: timed out')
  }
}

const kits: Array<{ destroy(): Promise<void> }> = []
afterEach(async () => {
  await Promise.all(kits.splice(0).map((kit) => kit.destroy().catch(() => undefined)))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

interface Request {
  url: string
  method: string
  headers: Record<string, string>
  body: unknown
}

/** Replaces `fetch` with an in-memory server; `respond` answers each request. */
function fakeServer(respond: (req: Request, index: number) => { status: number; body: unknown }) {
  const requests: Request[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const req: Request = {
        url,
        method: init.method ?? 'GET',
        headers: (init.headers ?? {}) as Record<string, string>,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
      }
      requests.push(req)
      const { status, body } = respond(req, requests.length - 1)
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      })
    })
  )
  return requests
}

/** The executor the README's later examples take for granted (the Quick Start one). */
const executor = async (operation: Operation) => {
  const response = await fetch(`/api/${operation.resource}`, {
    method: operation.method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(operation.payload),
  })
  return response.json() as Promise<unknown>
}

function captureConsole(method: 'log' | 'warn') {
  const lines: unknown[][] = []
  vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
    lines.push(args)
  })
  return lines
}

describe('README examples', () => {
  it('Quick Start', async () => {
    const requests = fakeServer((req) => ({ status: 201, body: { id: 1, ...(req.body as object) } }))
    const logs = captureConsole('log')
    const warnings = captureConsole('warn')
    // README:begin
    // Create instance
    const sync = createSyncKit({
      name: 'my-app',
      storage: 'indexeddb',
      executor: async (operation) => {
        const response = await fetch(`/api/${operation.resource}`, {
          method: operation.method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(operation.payload)
        })
        return response.json()
      },
      conflictStrategy: 'last-write-wins',
      retry: {
        maxAttempts: 5,
        backoff: 'exponential'
      }
    })

    // Initialize
    await sync.init()

    // Push operations
    const { operationId, rollback } = sync.push({
      resource: 'posts',
      method: 'POST',
      payload: { title: 'Hello', body: 'World' },
      priority: 'high',
      optimistic: true,
      onSuccess: (result) => console.log('Synced!', result),
      onError: (error) => console.warn('Attempt failed:', error) // called for every failed attempt
    })

    // Give up only after the final attempt: rollback() removes the operation from the queue
    // (and cancels its retries), so calling it from onError would stop the retries.
    const off = sync.on('sync-error', (event) => {
      if (event.operation.id !== operationId || event.willRetry) return
      off()
      rollback() // then revert your optimistic UI state
    })

    // Listen to events
    sync.on('sync-success', (event) => {
      console.log('Operation synced:', event.operation)
    })

    sync.on('offline', () => {
      console.log('Gone offline, operations will be queued')
    })

    sync.on('online', () => {
      console.log('Back online, syncing queued operations')
    })

    // Check status
    const status = sync.getStatus()
    console.log(`${status.pending} pending, ${status.failed} failed`)
    // README:end
    kits.push(sync)
    // The status is read right after push(): the operation is already being sent
    expect(logs[0]).toEqual(['0 pending, 0 failed'])

    await waitFor(() => logs.some(([line]) => line === 'Synced!'))
    expect(requests).toEqual([
      {
        url: '/api/posts',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: { title: 'Hello', body: 'World' },
      },
    ])
    expect(logs).toContainEqual(['Synced!', { id: 1, title: 'Hello', body: 'World' }])
    expect(logs).toContainEqual([
      'Operation synced:',
      expect.objectContaining({ id: operationId, resource: 'posts' }),
    ])
    expect(warnings).toEqual([])
    expect(sync.getStatus()).toMatchObject({ pending: 0, failed: 0 })

    // Network status changes are reported (browser events are debounced: see the React test)
    sync.setOnline(false)
    sync.setOnline(true)
    expect(logs).toContainEqual(['Gone offline, operations will be queued'])
    expect(logs).toContainEqual(['Back online, syncing queued operations'])
  })

  it('Framework Integration: React', async () => {
    const requests = fakeServer((req) => ({ status: 201, body: req.body }))
    // README:begin
    function App() {
      return (
        <SyncKitProvider config={{ name: 'my-app', storage: 'indexeddb', executor }}>
          <CreatePost />
        </SyncKitProvider>
      )
    }

    function CreatePost() {
      const { push, isOnline } = useSync()
      const { pending, failed } = useSyncStatus()

      const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        push({
          resource: 'posts',
          method: 'POST',
          payload: { title: form.get('title') },
          optimistic: true
        })
      }

      return (
        <div>
          {!isOnline && <span>Offline</span>}
          {pending > 0 && <span>{pending} pending</span>}
          {failed > 0 && <span>{failed} failed</span>}
          <form onSubmit={handleSubmit}>
            <input name="title" />
            <button type="submit">Post</button>
          </form>
        </div>
      )
    }
    // README:end
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () => root.render(<App />))
      // The provider renders its children once the instance is initialized
      await settle(() => container.querySelector('form') !== null)
      const form = container.querySelector('form')!
      container.querySelector('input')!.value = 'Hello'
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await settle(() => requests.length === 1 && container.textContent === 'Post')
      expect(requests).toEqual([
        expect.objectContaining({ url: '/api/posts', method: 'POST', body: { title: 'Hello' } }),
      ])
      expect(container.textContent).toBe('Post')

      // Offline: the operation stays queued and the badges show it
      await act(async () => {
        window.dispatchEvent(new Event('offline'))
      })
      await settle(() => container.textContent === 'OfflinePost')
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await settle(() => container.textContent === 'Offline1 pendingPost')
      expect(requests).toHaveLength(1)
      await act(async () => {
        window.dispatchEvent(new Event('online'))
      })
      await settle(() => requests.length === 2 && container.textContent === 'Post')
      expect(requests[1]).toMatchObject({ body: { title: 'Hello' } })
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })

  it('Framework Integration: Vue (main.ts)', async () => {
    fakeServer(() => ({ status: 200, body: {} }))
    const { createSyncKit } = vueAdapter
    const App = defineComponent({
      setup() {
        const status = vueAdapter.useSyncStatus()
        return () => h('p', `${status.pending.value} pending`)
      },
    })
    const host = document.createElement('div')
    host.id = 'app'
    document.body.append(host)
    try {
      // README:begin
      // main.ts
      createApp(App).use(createSyncKit({ name: 'my-app', storage: 'indexeddb', executor })).mount('#app')
      // README:end
      await waitFor(() => host.textContent === '0 pending')
    } finally {
      host.remove()
    }
  })

  it('Conflict Resolution: an executor that forces the re-sent write', async () => {
    // The server holds an older version: last-write-wins keeps the client's change
    const requests = fakeServer((req) =>
      req.headers['If-Match'] === '*'
        ? { status: 200, body: { title: 'client' } }
        : { status: 409, body: { title: 'server', updatedAt: 0 } }
    )
    const sync = createSyncKit({
      name: 'conflicts',
      storage: 'memory',
      // README:begin
      executor: async (op) => {
        const res = await fetch(`/api/${op.resource}`, {
          method: op.method,
          headers: op.metadata.conflict ? { 'If-Match': '*' } : {},
          body: JSON.stringify(op.payload)
        })
        if (!res.ok) {
          throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status, data: await res.json() })
        }
        return res.json()
      }
      // README:end
    })
    kits.push(sync)
    await sync.init()
    const onSuccess = vi.fn()
    sync.push({ resource: 'posts/1', method: 'PUT', payload: { title: 'client' }, onSuccess })
    await waitFor(() => onSuccess.mock.calls.length > 0)
    expect(requests.map((req) => req.headers)).toEqual([{}, { 'If-Match': '*' }])
    expect(onSuccess).toHaveBeenCalledWith({ title: 'client' })
  })

  it('Optimistic Updates', async () => {
    const sync = createSyncKit({
      name: 'optimistic',
      storage: 'memory',
      executor: vi.fn(async () => {
        throw httpError(503)
      }),
      retry: { maxAttempts: 3, baseDelay: 1, maxDelay: 1, jitter: false },
    })
    kits.push(sync)
    await sync.init()
    const updatedPost = { title: 'Edited' }
    const attempts = vi.fn()
    sync.on('sync-error', attempts)
    // README:begin
    const { operationId, rollback } = sync.push({
      resource: 'posts/123',
      method: 'PUT',
      payload: updatedPost,
      optimistic: true
    })

    const off = sync.on('sync-error', (event) => {
      if (event.operation.id !== operationId || event.willRetry) return
      off()
      rollback() // drop the failed operation
      // ...and revert your optimistic UI state here
    })
    // README:end
    // Retried until the final attempt, then rolled back (removed from the queue)
    await waitFor(() => sync.getOperation(operationId) === undefined)
    expect(attempts).toHaveBeenCalledTimes(3)
    expect(sync.getQueue()).toEqual([])
  })

  it('Priority Queue', async () => {
    const order: unknown[] = []
    const sync = createSyncKit({
      name: 'priority',
      storage: 'memory',
      autoSync: false,
      executor: async (op) => {
        order.push(op.payload)
        return 'ok'
      },
    })
    kits.push(sync)
    await sync.init()
    sync.push({ resource: 'logs', method: 'POST', payload: 'low', priority: 'low' })
    sync.push({ resource: 'posts', method: 'POST', payload: 'normal' })
    const data = 'critical'
    // README:begin
    sync.push({
      resource: 'critical-data',
      method: 'POST',
      payload: data,
      priority: 'critical' // critical > high > normal > low
    })
    // README:end
    sync.push({ resource: 'posts', method: 'POST', payload: 'high', priority: 'high' })
    await sync.sync()
    expect(order).toEqual(['critical', 'high', 'normal', 'low'])
  })

  it('Automatic Retry', async () => {
    fakeServer(() => ({ status: 200, body: {} }))
    // README:begin
    createSyncKit({
      name: 'my-app',
      executor,
      retry: {
        maxAttempts: 5,
        backoff: 'exponential', // or 'linear', 'fibonacci', or custom function
        baseDelay: 1000,
        maxDelay: 30000,
        jitter: true
      }
    })
    // README:end
    // A custom backoff function is accepted too
    const sync = createSyncKit({
      name: 'custom-backoff',
      storage: 'memory',
      executor,
      retry: { backoff: (attempt) => attempt * 10 },
    })
    kits.push(sync)
    await sync.init()
  })

  it('Optional Plugins', async () => {
    fakeServer(() => ({ status: 200, body: {} }))
    const warnings = captureConsole('warn')
    // The service worker registration: Background Sync tags are recorded
    const tags: string[] = []
    const registration = { sync: { register: async (tag: string) => void tags.push(tag) } }
    vi.stubGlobal('navigator', Object.create(navigator, {
      serviceWorker: {
        value: {
          ready: Promise.resolve(registration),
          addEventListener: () => {},
          removeEventListener: () => {},
        },
      },
    }))
    vi.stubGlobal('SyncManager', class {})
    const postBatch = vi.fn(async (ops: Operation[]) => ops.map((op) => ({ ok: op.id })))
    const sendToAnalytics = vi.fn()
    // README:begin
    const sync = createSyncKit({
      name: 'my-app',
      executor,
      storage: localStoragePlugin({ storageKey: 'my-queue' }),
      plugins: [
        batchingPlugin({ maxBatchSize: 10, batchExecutor: (ops) => postBatch(ops) }),
        compressionPlugin({ threshold: 1024 }),
        encryptionPlugin({ key: 'passphrase', salt: 'my-app-salt' }),
        backgroundSyncPlugin({ swRegistration: await navigator.serviceWorker.ready }),
        syncUIPlugin({ showErrors: true }),
        analyticsPlugin({ onEvent: sendToAnalytics })
      ]
    })
    // README:end
    kits.push(sync)
    await sync.init()
    expect(warnings).toEqual([])

    // Offline: the operations are kept (encrypted) in localStorage and a sync tag is registered
    sync.setOnline(false)
    sync.push({ resource: 'posts', method: 'POST', payload: { secret: 'top secret' } })
    sync.push({ resource: 'posts', method: 'POST', payload: { secret: 'also secret' } })
    await waitFor(() => (localStorage.getItem('my-queue') ?? '').includes('posts'))
    expect(localStorage.getItem('my-queue')).not.toContain('secret')
    await waitFor(() => tags.length > 0)

    // Online: both go to the server in one batch, decrypted
    sync.setOnline(true)
    await waitFor(() => sync.getQueue().length === 0)
    expect(postBatch).toHaveBeenCalledTimes(1)
    expect(postBatch.mock.calls[0]![0].map((op) => op.payload)).toEqual([
      { secret: 'top secret' },
      { secret: 'also secret' },
    ])
    expect(sendToAnalytics).toHaveBeenCalled()
  })
})

describe('README drift guard', () => {
  const readme = readFileSync(resolve(process.cwd(), 'README.md'), 'utf8')
  const blocks = [...readme.matchAll(/```(?:typescript|ts|tsx|js|javascript)\n([\s\S]*?)```/g)].map(
    (m) => m[1]!
  )
  /** `import ... from '...'` statements, also over several lines. */
  const IMPORT = /^import\b[^;]*?\bfrom '([^']+)'$/gm
  const normalize = (text: string) => text.replace(IMPORT, '').replace(/\s+/g, ' ').trim()

  it('every README example is reproduced verbatim in this file', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'tests/readme/readme-examples.test.tsx'),
      'utf8'
    )
    const reproduced = [...source.matchAll(/\/\/ README:begin\n([\s\S]*?)\/\/ README:end/g)].map(
      (m) => normalize(m[1]!)
    )
    for (const code of blocks.map(normalize)) {
      expect(reproduced, code.slice(0, 60)).toContain(code)
    }
    expect(blocks).toHaveLength(8)
    expect(reproduced).toHaveLength(8)
  })

  it('every name a README block imports is exported by that entry point', async () => {
    const entries: Record<string, Record<string, unknown>> = {
      '@oxog/synckit': await import('../../src/index'),
      '@oxog/synckit/react': await import('../../src/adapters/react'),
      '@oxog/synckit/vue': await import('../../src/adapters/vue'),
      '@oxog/synckit/plugins': await import('../../src/plugins'),
    }
    const imports = blocks.flatMap((block) => [...block.matchAll(IMPORT)].map((m) => m[0]))
    expect(imports).toHaveLength(6)
    let checked = 0
    for (const statement of imports) {
      const from = /from '([^']+)'$/.exec(statement)![1]!
      if (from === 'react' || from === 'vue') continue
      const entry = entries[from]
      expect(entry, `unknown entry ${from}`).toBeDefined()
      const names = /\{([^}]*)\}/
        .exec(statement)![1]!
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name !== '')
      for (const name of names) {
        expect(entry, `${name} from ${from}`).toHaveProperty(name)
        checked++
      }
    }
    expect(checked).toBe(12)
  })
})
