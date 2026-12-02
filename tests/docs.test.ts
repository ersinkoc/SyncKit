import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as swModule from '../src/sw/index'
import { httpError, makeKit, waitFor } from './helpers'

const root = join(__dirname, '..')
const read = (file: string) => readFileSync(join(root, file), 'utf8')

/** Source of every `onError: ...` property value in the fenced code blocks of a Markdown file. */
function onErrorHandlers(markdown: string): string[] {
  const blocks = markdown.match(/```[\s\S]*?```/g) ?? []
  const handlers: string[] = []
  for (const block of blocks) {
    let from = 0
    for (;;) {
      const start = block.indexOf('onError:', from)
      if (start === -1) break
      let depth = 0
      let end = start + 'onError:'.length
      for (; end < block.length; end++) {
        const ch = block[end]
        if (ch === '(' || ch === '{' || ch === '[') depth++
        else if (ch === ')' || ch === '}' || ch === ']') {
          if (depth === 0) break
          depth--
        } else if (ch === ',' && depth === 0) break
      }
      handlers.push(block.slice(start, end))
      from = end
    }
  }
  return handlers
}

const kits: Array<{ destroy(): Promise<void> }> = []
afterEach(async () => {
  await Promise.all(kits.splice(0).map((k) => k.destroy().catch(() => undefined)))
})

describe('documentation', () => {
  it.each(['README.md', 'LLMS.md'])(
    '%s never calls rollback() from onError (onError runs for every attempt)',
    (file) => {
      const handlers = onErrorHandlers(read(file))
      expect(handlers.length).toBeGreaterThan(0)
      for (const handler of handlers) {
        expect(handler).not.toMatch(/rollback\s*\(/)
      }
    }
  )

  it('README rollback pattern keeps retrying and rolls back only after the final attempt', async () => {
    const run = async (failures: number) => {
      let calls = 0
      const { kit } = makeKit({
        executor: async () => {
          calls++
          if (calls <= failures) throw httpError(503)
          return 'ok'
        },
        retry: { maxAttempts: 3, baseDelay: 5, maxDelay: 5, jitter: false },
      })
      kits.push(kit)
      await kit.init()

      let outcome = 'pending'
      // Same shape as the README Quick Start
      const { operationId, rollback } = kit.push({
        resource: 'posts',
        method: 'POST',
        payload: {},
        optimistic: true,
        onSuccess: () => {
          outcome = 'synced'
        },
      })
      const off = kit.on('sync-error', (event) => {
        if (event.operation.id !== operationId || event.willRetry) return
        off()
        rollback()
        outcome = 'rolled back'
      })
      await kit.sync()
      await waitFor(() => outcome !== 'pending')
      return { outcome, calls, queued: kit.getQueue().length }
    }

    expect(await run(2)).toEqual({ outcome: 'synced', calls: 3, queued: 0 })
    expect(await run(99)).toEqual({ outcome: 'rolled back', calls: 3, queued: 0 })
  })
})

describe('examples/service-worker', () => {
  it('sw.js is a module worker importing names that @oxog/synckit/sw exports', () => {
    const sw = read('examples/service-worker/sw.js')
    expect(sw).not.toMatch(/^\s*importScripts\s*\(/m)
    const imports = [...sw.matchAll(/^import\s*\{([^}]+)\}\s*from\s*'([^']+)'/gm)]
    expect(imports).toHaveLength(1)
    const [, names, specifier] = imports[0]!
    expect(specifier).toMatch(/@oxog\/synckit@1\/dist\/sw\/index\.js$/)
    for (const name of names!.split(',').map((n) => n.trim())) {
      expect(typeof (swModule as Record<string, unknown>)[name]).toBe('function')
    }
  })

  it('index.html registers sw.js as a module service worker', () => {
    expect(read('examples/service-worker/index.html')).toMatch(
      /serviceWorker\.register\('\/sw\.js',\s*\{\s*type:\s*'module'/
    )
  })
})
