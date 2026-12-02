import assert from 'node:assert/strict'
import { SyncKitKernel } from '@oxog/synckit'
import { createSyncStore } from '@oxog/synckit/svelte'
import * as vue from '@oxog/synckit/vue'

const store = createSyncStore({ name: 'x', storage: 'memory', executor: async () => 1 })
assert.ok(store.kernel instanceof SyncKitKernel, 'svelte entry must use the shared kernel')
const plugin = vue.createSyncKit({
  name: 'y',
  storage: 'memory',
  autoInit: false,
  executor: async () => 1,
})
assert.ok(plugin.kernel instanceof SyncKitKernel, 'vue entry must use the shared kernel')
await store.ready
await store.destroy()
console.log('ESM cross-entry ok')
