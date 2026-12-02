import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { retryEngine } from '../src/index'
import { getErrorStatus } from '../src/plugins/core/retry-engine'
import type { Operation } from '../src/types'
import { httpError, makeKit } from './helpers'

const TIMERS = {
  toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] as const,
}

const kits: Array<{ destroy(): Promise<void> }> = []
beforeEach(() => {
  vi.useFakeTimers({ toFake: [...TIMERS.toFake] })
})
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(kits.splice(0).map((k) => k.destroy().catch(() => undefined)))
})

function failing(errors: Array<Error | null>) {
  let i = 0
  return async () => {
    const error = errors[Math.min(i++, errors.length - 1)]
    if (error) throw error
    return 'ok'
  }
}

async function setup(executor: () => Promise<unknown>, retry: Record<string, unknown> = {}) {
  const { kit, calls } = makeKit({
    executor,
    retry: { baseDelay: 100, maxDelay: 10_000, ...retry },
  })
  kits.push(kit)
  await kit.init()
  return { kit, calls }
}

describe('retry engine', () => {
  it('retries with exponential backoff starting at baseDelay', async () => {
    const { kit, calls } = await setup(failing([new Error('a'), new Error('b'), null]))
    const retries: number[] = []
    kit.on('retry', (e) => retries.push(e.nextRetryAt - e.timestamp))
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(99)
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(200)
    expect(calls).toHaveLength(3)
    expect(retries).toEqual([100, 200])
    expect(kit.getQueue()).toEqual([])
  })

  it('stops after maxAttempts', async () => {
    const { kit, calls } = await setup(failing([new Error('down')]), { maxAttempts: 3 })
    const willRetry: boolean[] = []
    kit.on('sync-error', (e) => willRetry.push(e.willRetry))
    const { operationId } = kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toHaveLength(3)
    expect(willRetry).toEqual([true, true, false])
    const op = kit.getOperation(operationId)!
    expect(op).toMatchObject({ status: 'failed', attempts: 3, nextRetryAt: null })
  })

  it('configure({ retry }) after init() changes the retry engine and keeps the other retry options', async () => {
    const { kit, calls } = await setup(failing([new Error('down')]), { maxAttempts: 5 })
    kit.configure({ retry: { maxAttempts: 2 } })
    expect(kit.getOptions().retry).toMatchObject({
      maxAttempts: 2,
      baseDelay: 100,
      maxDelay: 10_000,
    })
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toHaveLength(2)
  })

  it("retries an error message containing '4000' (1.0.0 treated it as HTTP 400)", async () => {
    const { calls, kit } = await setup(failing([new Error('Request timed out after 4000ms'), null]))
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls).toHaveLength(2)
  })

  it('does not retry client errors; does retry 5xx, 408 and 429', async () => {
    const engine = retryEngine({ maxAttempts: 5 })
    const op = { attempts: 1 } as Operation
    expect(engine.api).toBeUndefined()
    const { kit } = makeKit()
    kits.push(kit)
    engine.install(kit)
    const should = (e: Error) => engine.api.shouldRetry(op, e)
    expect(should(httpError(404))).toBe(false)
    expect(should(httpError(422))).toBe(false)
    expect(should(Object.assign(new Error('x'), { statusCode: 401 }))).toBe(false)
    expect(should(Object.assign(new Error('x'), { response: { status: 403 } }))).toBe(false)
    expect(should(httpError(500))).toBe(true)
    expect(should(httpError(408))).toBe(true)
    expect(should(httpError(429))).toBe(true)
    expect(should(new Error('HTTP 404 Not Found'))).toBe(false)
    expect(should(new Error('network down'))).toBe(true)
    expect(should({} as Error)).toBe(true)
    expect(engine.api.shouldRetry({ attempts: 5 } as Operation, new Error('x'))).toBe(false)
    const custom = retryEngine({ retryOn: (e) => e.message === 'retry me' })
    custom.install(kit)
    expect(custom.api.shouldRetry(op, new Error('retry me'))).toBe(true)
    expect(custom.api.shouldRetry(op, new Error('no'))).toBe(false)
  })

  it('getErrorStatus reads status fields', () => {
    expect(getErrorStatus(null)).toBeUndefined()
    expect(getErrorStatus('x')).toBeUndefined()
    expect(getErrorStatus({ status: '500' })).toBeUndefined()
    expect(getErrorStatus({ response: null, statusCode: 503 })).toBe(503)
  })

  it('does not burn attempts while offline; resumes when back online', async () => {
    const { kit, calls } = await setup(failing([new Error('down'), null]))
    const { operationId } = kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await vi.advanceTimersByTimeAsync(0)
    kit.setOnline(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toHaveLength(1)
    expect(kit.getOperation(operationId)).toMatchObject({ status: 'pending', attempts: 1 })
    kit.setOnline(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toHaveLength(2)
    expect(kit.getQueue()).toEqual([])
  })

  it('waits while paused', async () => {
    const { kit, calls } = await setup(failing([new Error('down'), null]))
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await vi.advanceTimersByTimeAsync(0)
    kit.pause()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toHaveLength(1)
    kit.resume()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toHaveLength(2)
  })

  it('cancels the retry when the operation is removed or the queue cleared', async () => {
    const { kit, calls } = await setup(failing([new Error('down')]))
    const { operationId } = kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await vi.advanceTimersByTimeAsync(0)
    const api = kit.getPlugin<any>('retry-engine')!.api
    expect(api.getRetryTime(operationId)).not.toBeNull()
    expect(api.getRetryAttempt(operationId)).toBe(1)
    kit.remove(operationId)
    expect(api.getRetryTime(operationId)).toBeNull()

    kit.push({ resource: 'a', method: 'POST', payload: 2 })
    await vi.advanceTimersByTimeAsync(0)
    kit.clear()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toHaveLength(2)
  })

  it('a manual retry cancels the scheduled one (no duplicate request)', async () => {
    const { kit, calls } = await setup(failing([new Error('down'), null]))
    const { operationId } = kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await vi.advanceTimersByTimeAsync(0)
    expect((await kit.retry(operationId)).success).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toHaveLength(2)
  })

  it('beforeRetry hooks can veto an automatic retry', async () => {
    const { kit, calls } = await setup(failing([new Error('down')]))
    await kit.register({
      name: 'veto',
      version: '1',
      type: 'optional',
      install() {},
      uninstall() {},
      hooks: { beforeRetry: async () => false },
    })
    const { operationId } = kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toHaveLength(1)
    expect(kit.getOperation(operationId)!.nextRetryAt).toBeNull()
  })

  it('a fired retry for a vanished operation is a no-op', async () => {
    const { kit } = await setup(failing([new Error('down')]))
    const api = kit.getPlugin<any>('retry-engine')!.api
    api.scheduleRetry({ id: 'ghost', attempts: 1 }, 5)
    await vi.advanceTimersByTimeAsync(10)
    expect(api.getRetryTime('ghost')).toBeNull()
    api.cancelAllRetries()
  })

  it('reports errors from a fired retry', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { kit } = await setup(failing([new Error('down')]))
    await kit.register({
      name: 'explode',
      version: '1',
      type: 'optional',
      install() {},
      uninstall() {},
      hooks: {
        beforeRetry: () => {
          throw new Error('hook exploded')
        },
      },
    })
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(error).toHaveBeenCalledWith(
      expect.stringMatching(/Error retrying operation/),
      expect.any(Error)
    )
  })

  it('supports linear, fibonacci, custom backoff and jitter', async () => {
    for (const [backoff, expected] of [
      ['linear', [100, 200, 300]],
      ['fibonacci', [100, 100, 200]],
      [(attempt: number) => attempt * 7, [7, 14, 21]],
    ] as const) {
      const { kit } = await setup(failing([new Error('down')]), { backoff, maxAttempts: 4 })
      const delays: number[] = []
      kit.on('retry', (e) => delays.push(e.nextRetryAt - e.timestamp))
      kit.push({ resource: 'a', method: 'POST', payload: 1 })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(delays).toEqual(expected)
    }
    const { kit } = await setup(failing([new Error('down')]), {
      jitter: true,
      jitterFactor: 0.5,
      maxAttempts: 2,
    })
    const delays: number[] = []
    kit.on('retry', (e) => delays.push(e.nextRetryAt - e.timestamp))
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(delays[0]).toBeGreaterThanOrEqual(50)
    expect(delays[0]).toBeLessThanOrEqual(150)
  })
})
