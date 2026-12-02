const assert = require('node:assert/strict')
const { createSyncKit, SyncKitKernel } = require('@oxog/synckit')
const { createSyncStore } = require('@oxog/synckit/svelte')

// Subpath entries share the core chunk (one kernel class across entries).
const store = createSyncStore({ name: 'cjs', storage: 'memory', executor: async () => 1 })
assert.ok(store.kernel instanceof SyncKitKernel)

;(async () => {
  await store.ready
  const kit = createSyncKit({
    name: 'cjs2',
    storage: 'memory',
    autoSync: false,
    executor: async () => 'ok',
  })
  await kit.init()
  kit.push({ resource: 'a', method: 'POST', payload: 1 })
  const [result] = await kit.sync()
  assert.equal(result.success, true)
  await kit.destroy()
  await store.destroy()
  console.log('CJS smoke ok')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
