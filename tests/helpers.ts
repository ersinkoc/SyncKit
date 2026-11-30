import { vi } from 'vitest'
import { createSyncKit } from '../src/index'
import type { Operation, SyncKit, SyncKitConfig } from '../src/types'

/** Let pending promise callbacks and zero-delay timers run (real timers). */
export const flush = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Wait until a condition holds (real timers). */
export async function waitFor(condition: () => boolean, timeout = 2000): Promise<void> {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error('waitFor: timed out')
    await flush(2)
  }
}

export interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

export function deferred<T = unknown>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Error carrying an HTTP status, like most fetch wrappers throw. */
export function httpError(status: number, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(`HTTP ${status}`), { status }, extra)
}

let counter = 0

/** Create a SyncKit instance (memory storage by default) with a recording executor. */
export function makeKit<P = unknown, R = unknown>(
  config: Partial<SyncKitConfig<P, R>> = {}
): { kit: SyncKit<P, R>; calls: Operation<P>[] } {
  const calls: Operation<P>[] = []
  const executor =
    config.executor ??
    (vi.fn(async (op: Operation<P>) => {
      return { ok: true, id: op.id } as unknown as R
    }) as unknown as SyncKitConfig<P, R>['executor'])
  const kit = createSyncKit<P, R>({
    name: `test-${++counter}`,
    storage: 'memory',
    ...config,
    executor: async (op) => {
      calls.push(op)
      return executor(op)
    },
  } as SyncKitConfig<P, R>)
  return { kit, calls }
}
