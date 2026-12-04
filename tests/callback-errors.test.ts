/**
 * Errors from user callbacks (event handlers, operation callbacks, plugin
 * hooks) are logged with a `[synckit]` prefix, never left as unhandled
 * rejections. Each test failed on 1.3.4.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flush, makeKit } from './helpers'
import type { Plugin } from '../src/types'

function trackUnhandled() {
  const reasons: unknown[] = []
  const probe = (reason: unknown) => reasons.push(reason)
  process.on('unhandledRejection', probe)
  return { reasons, stop: () => process.off('unhandledRejection', probe) }
}

const boom = async (): Promise<void> => {
  throw new Error('boom')
}

let unhandled: ReturnType<typeof trackUnhandled>
afterEach(() => {
  unhandled?.stop()
})

describe('errors from user callbacks', () => {
  it('logs rejecting async event handlers and operation callbacks', async () => {
    unhandled = trackUnhandled()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { kit } = makeKit({ autoSync: false })
    await kit.init()
    kit.on('push', boom)
    kit.onAny((event) => (event.type === 'push' ? boom() : undefined))
    // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async on purpose
    kit.push({ resource: 'r', method: 'POST', payload: 1, onSuccess: boom })
    await kit.sync()
    await flush(10)

    expect(unhandled.reasons).toEqual([])
    expect(log.mock.calls.map((call) => call[0])).toEqual([
      "[synckit] Error in event handler for 'push':",
      "[synckit] Error in 'any' event handler:",
      '[synckit] Error in onSuccess callback:',
    ])
    await kit.destroy()
  })

  it('logs a rejecting async onError callback', async () => {
    unhandled = trackUnhandled()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { kit } = makeKit({
      autoSync: false,
      retry: { maxAttempts: 1 },
      executor: async () => {
        throw new Error('fail')
      },
    })
    await kit.init()
    // eslint-disable-next-line @typescript-eslint/no-misused-promises -- async on purpose
    kit.push({ resource: 'r', method: 'POST', payload: 1, onError: boom })
    await kit.sync()
    await flush(10)

    expect(unhandled.reasons).toEqual([])
    expect(log).toHaveBeenCalledWith('[synckit] Error in onError callback:', expect.any(Error))
    await kit.destroy()
  })

  it('logs the rejection of an (unsupported) async beforePush hook', async () => {
    unhandled = trackUnhandled()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const plugin: Plugin = {
      name: 'async-hook',
      version: '1.0.0',
      type: 'optional',
      install() {},
      uninstall() {},
      hooks: { beforePush: boom as never },
    }
    const { kit } = makeKit({ autoSync: false, plugins: [plugin] })
    await kit.init()
    expect(() => kit.push({ resource: 'r', method: 'POST', payload: 1 })).toThrow(TypeError)
    await flush(10)

    expect(unhandled.reasons).toEqual([])
    expect(log).toHaveBeenCalledWith(
      "[synckit] Error in beforePush hook of plugin 'async-hook':",
      expect.any(Error)
    )
    await kit.destroy()
  })
})
