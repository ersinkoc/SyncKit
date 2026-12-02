import { describe, it, expect, vi, afterEach } from 'vitest'
import React, { StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { createApp, defineComponent, h, ref, nextTick } from 'vue'
import { get } from 'svelte/store'
import {
  SyncKitProvider,
  useSync,
  useSyncStatus,
  useSyncQueue,
  useSyncOperation,
  useOnline,
} from '../src/adapters/react'
import * as vueAdapter from '../src/adapters/vue'
import {
  createSyncStore,
  createStatusStore,
  createQueueStore,
  createOnlineStore,
  createOperationStore,
} from '../src/adapters/svelte'
import type { Operation, SyncKitConfig } from '../src/types'
import { deferred, flush, waitFor } from './helpers'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let n = 0
function config(executor: SyncKitConfig['executor'] = async () => 'ok'): SyncKitConfig<any, any> {
  return { name: `adapter-${++n}`, storage: 'memory', executor }
}

describe('React adapter', () => {
  let root: Root | null = null
  let container: HTMLElement
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
  })

  async function render(element: React.ReactElement) {
    container = document.createElement('div')
    root = createRoot(container)
    await act(async () => root!.render(element))
    await act(async () => flush())
  }

  it('provides status, queue and actions that re-render on change', async () => {
    const gate = deferred()
    let api: ReturnType<typeof useSync> | undefined
    let opId = ''
    function Child() {
      api = useSync()
      const status = useSyncStatus()
      const queue = useSyncQueue()
      const op = useSyncOperation(opId)
      const online = useOnline()
      return (
        <p>
          {`pending=${status.pending} failed=${status.failed} queue=${queue.length} op=${op?.status ?? '-'} online=${online} paused=${api.isPaused}`}
        </p>
      )
    }
    await render(
      <SyncKitProvider
        config={{ ...config(() => gate.promise), retry: { maxAttempts: 1 } }}
        fallback={<i>loading</i>}
      >
        <Child />
      </SyncKitProvider>
    )
    expect(container.textContent).toBe('pending=0 failed=0 queue=0 op=- online=true paused=false')

    await act(async () => {
      api!.pause()
      opId = api!.push({ resource: 'a', method: 'POST', payload: 1 }).operationId
    })
    expect(container.textContent).toBe(
      'pending=1 failed=0 queue=1 op=pending online=true paused=true'
    )

    await act(async () => {
      api!.resume()
      gate.reject(new Error('down'))
      await flush(5)
    })
    // 1.0.0 never re-rendered on pending -> failed (status-change was never emitted)
    expect(container.textContent).toBe(
      'pending=0 failed=1 queue=1 op=failed online=true paused=false'
    )
    expect(api!.requeue(opId)).toBe(true)
  })

  it('renders the fallback, then children; reports init errors', async () => {
    const onError = vi.fn()
    await render(
      <SyncKitProvider
        config={{ ...config(), storage: 'nope' as any }}
        onError={onError}
        fallback={<i>loading</i>}
      >
        <b>child</b>
      </SyncKitProvider>
    )
    expect(container.textContent).toBe('loading')
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringMatching(/Unknown storage/) })
    )

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failingStorage = {
      init: async () => {
        throw new Error('init failed')
      },
      close: async () => {},
    } as any
    await act(async () => root!.unmount())
    await render(
      <SyncKitProvider config={{ ...config(), storage: failingStorage }}>
        <b>child</b>
      </SyncKitProvider>
    )
    expect(container.textContent).toBe('')
    expect(error).toHaveBeenCalledWith('[synckit] Failed to initialize SyncKit:', expect.any(Error))
    await act(async () => root!.unmount())
    await render(
      <SyncKitProvider config={{ ...config(), storage: 'nope' as any }}>
        <b>child</b>
      </SyncKitProvider>
    )
    expect(error).toHaveBeenCalledWith('[synckit] Failed to create SyncKit:', expect.any(Error))
  })

  it('creates exactly one live instance under StrictMode and cleans up listeners', async () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    const plugin = {
      name: 'p',
      version: '1',
      type: 'optional' as const,
      install: vi.fn(),
      uninstall: vi.fn(),
    }
    await render(
      <StrictMode>
        <SyncKitProvider config={config()} plugins={[plugin]}>
          <b>ready</b>
        </SyncKitProvider>
      </StrictMode>
    )
    expect(container.textContent).toBe('ready')
    const onlineAdds = add.mock.calls.filter(([type]) => type === 'online').length
    await act(async () => root!.unmount())
    root = null
    await act(async () => flush(5))
    const onlineRemoves = remove.mock.calls.filter(([type]) => type === 'online').length
    expect(onlineRemoves).toBe(onlineAdds)
    expect(plugin.install).toHaveBeenCalled()
  })

  it('hooks throw outside the provider', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const hook of [
      useSync,
      useSyncStatus,
      useSyncQueue,
      useOnline,
      () => useSyncOperation('x'),
    ]) {
      const Bad = () => {
        hook()
        return null
      }
      container = document.createElement('div')
      const r = createRoot(container)
      await expect(act(async () => r.render(<Bad />))).rejects.toThrow(/within SyncKitProvider/)
      await act(async () => r.unmount())
    }
    expect(error).toHaveBeenCalled()
  })
})

describe('Vue adapter', () => {
  it('installs, provides composables and updates them', async () => {
    const plugin = vueAdapter.createSyncKit({ ...config(), retry: { maxAttempts: 1 } })
    let state: any
    const opId = ref<string | null>(null)
    const App = defineComponent({
      setup() {
        state = {
          sync: vueAdapter.useSync(),
          status: vueAdapter.useSyncStatus(),
          queue: vueAdapter.useSyncQueue(),
          online: vueAdapter.useOnline(),
          op: vueAdapter.useSyncOperation(opId),
          opById: vueAdapter.useSyncOperation('missing'),
        }
        return () => h('p', `pending=${state.status.pending.value}`)
      },
    })
    const app = createApp(App)
    app.use(plugin)
    const el = document.createElement('div')
    app.mount(el)
    await waitFor(() => {
      try {
        plugin.kernel.getStatus()
        return true
      } catch {
        return false
      }
    })

    state.sync.pause()
    expect(state.sync.isPaused.value).toBe(true)
    const { operationId } = state.sync.push({ resource: 'a', method: 'POST', payload: 1 })
    opId.value = operationId
    await nextTick()
    expect(state.status.pending.value).toBe(1)
    expect(state.queue.pendingOperations.value).toHaveLength(1)
    expect(state.op.operation.value?.id).toBe(operationId)
    expect(Array.isArray(state.op.operation.value)).toBe(false)
    expect(state.opById.operation.value).toBeNull()
    expect(state.status.isIdle.value).toBe(false)

    state.sync.resume()
    expect(state.sync.isPaused.value).toBe(false)
    await waitFor(() => state.status.total.value === 0)
    expect(state.status.hasErrors.value).toBe(false)
    expect(state.queue.operations.value).toEqual([])

    plugin.kernel.setOnline(false)
    expect(state.online.isOnline.value).toBe(false)
    expect(state.sync.remove('none')).toBe(false)
    state.sync.clear()
    expect(await state.sync.sync()).toEqual([])
    expect(await state.sync.retryAll()).toEqual([])
    await expect(state.sync.retry('none')).rejects.toThrow()
    expect(state.sync.resolveConflict('none', 'server')).toBe(false)
    opId.value = null
    await nextTick()
    expect(state.op.operation.value).toBeNull()
    app.unmount()
    await flush(5)
  })

  it('composables require the plugin; autoInit can be disabled', () => {
    const error = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const composable of [
      vueAdapter.useSync,
      vueAdapter.useSyncStatus,
      vueAdapter.useSyncQueue,
      vueAdapter.useOnline,
      () => vueAdapter.useSyncOperation('x'),
    ]) {
      const UsesSync = defineComponent({
        name: 'UsesSync',
        setup() {
          composable()
          return () => null
        },
      })
      const app = createApp(UsesSync)
      app.config.errorHandler = (e) => {
        throw e
      }
      expect(() => app.mount(document.createElement('div'))).toThrow(/not provided/)
    }
    const plugin = vueAdapter.createSyncKit({ ...config(), autoInit: false })
    const app = createApp(defineComponent({ setup: () => () => null }))
    app.use(plugin)
    expect(() => plugin.kernel.getStatus()).toThrow(/not initialized/)
    error.mockRestore()
  })

  it('reports init and destroy failures', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const plugin = vueAdapter.createSyncKit({
      ...config(),
      storage: {
        init: async () => {
          throw new Error('x')
        },
      } as any,
    })
    const app = createApp(defineComponent({ setup: () => () => null }))
    app.use(plugin)
    app.mount(document.createElement('div'))
    await flush(5)
    vi.spyOn(plugin.kernel, 'destroy').mockRejectedValue(new Error('y'))
    app.unmount()
    await flush(5)
    expect(error).toHaveBeenCalledWith('Failed to initialize SyncKit:', expect.any(Error))
    expect(error).toHaveBeenCalledWith('Failed to destroy SyncKit:', expect.any(Error))
  })
})

describe('Svelte adapter', () => {
  it('exposes stores that follow the queue', async () => {
    const store = createSyncStore<number>({
      ...config(),
      autoSync: false,
      retry: { maxAttempts: 1 },
    })
    await store.ready
    const status = createStatusStore(store.kernel)
    const queue = createQueueStore(store.kernel)
    const online = createOnlineStore(store.kernel)
    const seen: Array<Operation | null> = []
    const { operationId } = store.push({ resource: 'a', method: 'POST', payload: 1 })
    const op = createOperationStore(store.kernel, operationId)
    const stop = op.subscribe((value) => seen.push(value))

    expect(get(status)).toMatchObject({ pending: 1, total: 1, isIdle: false })
    expect(get(queue).pending).toHaveLength(1)
    expect(seen[0]?.id).toBe(operationId) // 1.0.0 stored an array here
    expect(get(online)).toMatchObject({ isOnline: true })

    store.pause()
    expect(get(store.isPaused)).toBe(true)
    store.resume()
    expect(get(store.isPaused)).toBe(false)
    await store.sync()
    expect(get(status)).toMatchObject({ pending: 0, total: 0, isIdle: true, hasErrors: false })
    expect(seen[seen.length - 1]).toBeNull()

    store.kernel.setOnline(false)
    expect(get(online).isOnline).toBe(false)
    expect(store.remove('x')).toBe(false)
    store.clear()
    expect(await store.retryAll()).toEqual([])
    await expect(store.retry('x')).rejects.toThrow()
    expect(store.resolveConflict('x', 'server')).toBe(false)
    stop()
    await store.destroy()
  })

  it('reports init failures', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const store = createSyncStore({
      ...config(),
      storage: {
        init: async () => {
          throw new Error('x')
        },
      } as any,
    })
    await expect(store.ready).rejects.toThrow('x')
    expect(error).toHaveBeenCalled()
  })
})
