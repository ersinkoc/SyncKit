/**
 * Svelte store contract (`writable`, `readable`, `get`) without a runtime
 * import of `svelte`, whose builds are ESM-only: importing `svelte/store` made
 * the CommonJS entry fail with ERR_REQUIRE_ESM on Node versions without
 * `require(esm)` (Node 18, Node 20 before 20.19). Behaviour matches
 * `svelte/store`: `start` runs on the first subscriber and its cleanup after
 * the last; objects and functions always count as changed.
 *
 * @module adapters/svelte/svelte-store
 */

import type { Readable, Writable } from 'svelte/store'

type Start<T> = (
  set: (value: T) => void,
  update: (fn: (value: T) => T) => void
) => (() => void) | void

const noop = (): void => {}

function safeNotEqual(a: unknown, b: unknown): boolean {
  return a !== a
    ? b === b
    : a !== b || (a !== null && typeof a === 'object') || typeof a === 'function'
}

export function writable<T>(value: T, start: Start<T> = noop): Writable<T> {
  let current = value
  let stop: (() => void) | null = null
  // One entry per subscribe() call, so the same callback may subscribe twice
  const subscribers = new Set<{ run: (value: T) => void }>()

  const set = (next: T): void => {
    if (!safeNotEqual(current, next)) return
    current = next
    if (stop) for (const subscriber of [...subscribers]) subscriber.run(current)
  }
  const update = (fn: (value: T) => T): void => set(fn(current))

  return {
    set,
    update,
    subscribe(run) {
      const subscriber = { run }
      subscribers.add(subscriber)
      if (subscribers.size === 1) stop = start(set, update) || noop
      run(current)
      return () => {
        subscribers.delete(subscriber)
        if (subscribers.size === 0 && stop) {
          stop()
          stop = null
        }
      }
    },
  }
}

export function readable<T>(value: T, start?: Start<T>): Readable<T> {
  return { subscribe: writable(value, start).subscribe }
}

export function get<T>(store: Readable<T>): T {
  let value!: T
  store.subscribe((v) => (value = v))()
  return value
}
