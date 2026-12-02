// Runs against the installed package (scripts/check-package.mjs).
import assert from 'node:assert/strict'
import { createSyncKit, memoryStorage, VERSION } from '@oxog/synckit'
import { batchingPlugin } from '@oxog/synckit/plugins'
import { generateServiceWorker, setupSWHandlers } from '@oxog/synckit/sw'
import { createSyncStore } from '@oxog/synckit/svelte'
import { SyncKitProvider } from '@oxog/synckit/react'
import { useSync } from '@oxog/synckit/vue'
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(
  readFileSync(new URL('./node_modules/@oxog/synckit/package.json', import.meta.url), 'utf8')
)
assert.equal(VERSION, pkg.version)

// Node.js >= 21 exposes navigator without onLine: must still count as online.
const sent = []
const kit = createSyncKit({
  name: 'smoke',
  storage: 'memory',
  autoSync: false,
  executor: async (op) => {
    sent.push(op.payload)
    return 'ok'
  },
})
await kit.init()
kit.push({ resource: 'a', method: 'POST', payload: 1, priority: 'low' })
kit.push({ resource: 'a', method: 'POST', payload: 2, priority: 'critical' })
kit.push({ id: 'same', resource: 'a', method: 'POST', payload: 3 })
kit.push({ id: 'same', resource: 'a', method: 'POST', payload: 3 })
const results = await kit.sync()
assert.deepEqual(sent, [2, 3, 1])
assert.equal(results.length, 3)
await kit.destroy()

// Shared storage adapter: replay after "reload" + batching plugin from the subpath.
const storage = memoryStorage()
const batches = []
const a = createSyncKit({ name: 'b', storage, autoSync: false, executor: async () => 'single' })
await a.init()
a.push({ resource: 'x', method: 'POST', payload: 1 })
a.push({ resource: 'x', method: 'POST', payload: 2 })
await new Promise((r) => setTimeout(r, 10))
await a.destroy()
const b = createSyncKit({
  name: 'b',
  storage,
  autoSync: false,
  executor: async () => 'single',
  plugins: [
    batchingPlugin({
      batchExecutor: async (ops) => (batches.push(ops.length), ops.map(() => 'ok')),
    }),
  ],
})
await b.init()
await b.sync()
assert.deepEqual(batches, [2])
await b.destroy()

assert.match(generateServiceWorker({ dbName: 'synckit-app' }), /createDefaultSyncHandler/)
for (const fn of [setupSWHandlers, createSyncStore, SyncKitProvider, useSync])
  assert.equal(typeof fn, 'function')
console.log('ESM smoke ok')
