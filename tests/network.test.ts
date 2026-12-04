import { describe, it, expect, vi, afterEach } from 'vitest'
import { networkMonitor } from '../src/index'
import { readNavigatorOnline } from '../src/plugins/core/network-monitor'
import { makeKit } from './helpers'

const kits: Array<{ destroy(): Promise<void> }> = []
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  await Promise.all(kits.splice(0).map((k) => k.destroy().catch(() => undefined)))
})

function setNavigatorOnline(value: unknown) {
  Object.defineProperty(navigator, 'onLine', { value, configurable: true })
}

describe('readNavigatorOnline', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    setNavigatorOnline(true)
  })

  it('treats a missing onLine (Node.js >= 21, React Native) as online', () => {
    setNavigatorOnline(undefined)
    expect(readNavigatorOnline()).toBe(true)
    setNavigatorOnline(false)
    expect(readNavigatorOnline()).toBe(false)
    vi.stubGlobal('navigator', undefined)
    expect(readNavigatorOnline()).toBe(true)
  })

  it('an instance syncs when navigator.onLine is undefined (1.0.0 never synced)', async () => {
    setNavigatorOnline(undefined)
    const { kit, calls } = makeKit({ autoSync: false })
    kits.push(kit)
    await kit.init()
    expect(kit.isOnline()).toBe(true)
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await kit.sync()
    expect(calls).toHaveLength(1)
  })

  it('starts offline when navigator says so', async () => {
    setNavigatorOnline(false)
    const { kit } = makeKit()
    kits.push(kit)
    await kit.init()
    expect(kit.isOnline()).toBe(false)
  })
})

describe('network monitor', () => {
  it('debounces browser online/offline events and syncs on reconnect', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const { kit, calls } = makeKit()
    kits.push(kit)
    await kit.init()
    const changes: boolean[] = []
    const api = kit.getPlugin<any>('network-monitor')!.api
    const off = api.onStatusChange((online: boolean) => changes.push(online))
    api.onStatusChange(() => {
      throw new Error('bad listener')
    })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    window.dispatchEvent(new Event('offline'))
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(new Event('offline'))
    await vi.advanceTimersByTimeAsync(300)
    expect(kit.isOnline()).toBe(false)
    expect(changes).toEqual([false])
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    expect(calls).toHaveLength(0)

    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(300)
    expect(kit.isOnline()).toBe(true)
    expect(calls).toHaveLength(1)
    expect(changes).toEqual([false, true])
    expect(error).toHaveBeenCalled()

    // repeated events without a state change are ignored
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(300)
    expect(changes).toEqual([false, true])
    off()
  })

  it('removes window listeners and timers on destroy', async () => {
    const remove = vi.spyOn(window, 'removeEventListener')
    const { kit } = makeKit()
    await kit.init()
    window.dispatchEvent(new Event('offline')) // leaves a pending debounce timer
    await kit.destroy()
    expect(remove).toHaveBeenCalledWith('online', expect.any(Function))
    expect(remove).toHaveBeenCalledWith('offline', expect.any(Function))
  })

  it('reports connection info from the Network Information API', () => {
    const monitor = networkMonitor()
    monitor.install({ emit() {} } as any)
    expect(monitor.api.getConnectionType()).toBeNull()
    Object.defineProperty(navigator, 'connection', {
      value: { type: 'wifi', effectiveType: '4g' },
      configurable: true,
    })
    expect(monitor.api.getConnectionType()).toBe('wifi')
    expect(monitor.api.getEffectiveType()).toBe('4g')
    delete (navigator as any).connection
    vi.stubGlobal('navigator', undefined)
    expect(monitor.api.getConnectionType()).toBeNull()
    expect(monitor.api.getEffectiveType()).toBeNull()
    monitor.uninstall()
  })

  it('pings a URL to detect connectivity', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    let up = false
    const fetchMock = vi.fn(async () => {
      if (!up) throw new TypeError('Failed to fetch')
      return new Response(null)
    })
    vi.stubGlobal('fetch', fetchMock)
    const events: string[] = []
    const emit = (e: { type: string }) => events.push(e.type)
    const monitor = networkMonitor({ pingUrl: '/ping', pingInterval: 1000, pingTimeout: 50 })
    monitor.install({ emit } as any)
    await vi.advanceTimersByTimeAsync(0)
    expect(monitor.api.isOnline()).toBe(false)
    up = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(monitor.api.isOnline()).toBe(true)
    expect(events).toEqual(['offline', 'online'])
    expect(fetchMock).toHaveBeenCalledWith('/ping', expect.objectContaining({ method: 'HEAD' }))
    monitor.uninstall()
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('ping options passed as undefined keep their defaults', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const fetchMock = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => resolve(new Response(null)), 50)
          init.signal!.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(new Error('aborted'))
          })
        })
    )
    vi.stubGlobal('fetch', fetchMock)
    const monitor = networkMonitor({
      pingUrl: '/ping',
      pingInterval: undefined,
      pingTimeout: undefined,
    })
    monitor.install({ emit: () => {} } as any)
    await vi.advanceTimersByTimeAsync(200)
    expect(monitor.api.isOnline()).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(30000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    monitor.uninstall()
  })

  it('uninstall cancels a ping in flight', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    let signal: AbortSignal | undefined
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            signal = init.signal!
            signal.addEventListener('abort', () => reject(new Error('aborted')))
          })
      )
    )
    const events: string[] = []
    const monitor = networkMonitor({ pingUrl: '/ping', pingInterval: 60000, pingTimeout: 5000 })
    monitor.install({ emit: (e: { type: string }) => events.push(e.type) } as any)
    await vi.advanceTimersByTimeAsync(0)
    const online = monitor.api.isOnline()

    monitor.uninstall()

    expect(vi.getTimerCount()).toBe(0)
    expect(signal?.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(monitor.api.isOnline()).toBe(online)
    expect(events).toEqual([])
  })

  it('ignores a ping that answers after uninstall', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    setNavigatorOnline(false)
    let answer!: (response: Response) => void
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)))
    )
    const events: string[] = []
    const monitor = networkMonitor({ pingUrl: '/ping', pingInterval: 60000 })
    monitor.install({ emit: (e: { type: string }) => events.push(e.type) } as any)
    monitor.uninstall()
    answer(new Response(null))
    await vi.advanceTimersByTimeAsync(0)
    expect(monitor.api.isOnline()).toBe(false)
    expect(events).toEqual([])
    setNavigatorOnline(true)
  })

  it('works without window event support', () => {
    vi.stubGlobal('window', undefined)
    const monitor = networkMonitor()
    expect(() => monitor.install({ emit() {} } as any)).not.toThrow()
    expect(() => monitor.uninstall()).not.toThrow()
  })
})
