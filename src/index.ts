import type { Plugin, SyncKit, SyncKitConfig } from './types'
import { SyncKitKernel } from './kernel/kernel'
import {
  queueManager,
  networkMonitor,
  indexedDBStorage,
  memoryStorage,
  retryEngine,
  conflictResolver,
} from './plugins/core'
import { localStoragePlugin } from './plugins/optional/storage-localstorage'

/**
 * Create a SyncKit instance with automatic core plugin registration.
 *
 * @param config - Configuration options
 * @returns SyncKit instance
 *
 * @example
 * ```ts
 * const sync = createSyncKit({
 *   name: 'my-app',
 *   storage: 'indexeddb',
 *   executor: async (op) => {
 *     const res = await fetch(`/api/${op.resource}`, {
 *       method: op.method,
 *       body: JSON.stringify(op.payload)
 *     })
 *     return res.json()
 *   },
 *   conflictStrategy: 'last-write-wins',
 *   retry: {
 *     maxAttempts: 5,
 *     backoff: 'exponential'
 *   }
 * })
 *
 * await sync.init()
 * ```
 */
export function createSyncKit<TPayload = unknown, TResult = unknown>(
  config: SyncKitConfig<TPayload, TResult>
): SyncKit<TPayload, TResult> {
  // Create kernel
  const kernel = new SyncKitKernel<TPayload, TResult>(config)

  // Register core plugins synchronously (before init). Their install() is
  // synchronous, so they are usable immediately; failures surface on init().
  const register = (plugin: Plugin) => {
    kernel.register(plugin).catch((error) => {
      console.error(`[synckit] Failed to register core plugin '${plugin.name}':`, error)
    })
  }

  // 1. Queue Manager - manages the operation queue
  register(queueManager())

  // 2. Network Monitor - detects online/offline status
  register(networkMonitor())

  // 3. Storage - IndexedDB by default (custom adapters are used directly)
  const storage = config.storage ?? 'indexeddb'
  if (storage === 'indexeddb') {
    register(indexedDBStorage({ dbName: `synckit-${config.name}` }))
  } else if (storage === 'localstorage') {
    register(localStoragePlugin({ storageKey: `synckit:${config.name}:operations` }))
  } else if (storage === 'memory') {
    register(memoryStorage())
  } else if (typeof storage === 'string') {
    throw new Error(`Unknown storage type: ${String(storage)}`)
  }

  // 4. Retry Engine - automatic retry with backoff
  register(retryEngine(config.retry))

  // 5. Conflict Resolver - conflict detection and resolution
  register(
    conflictResolver({
      strategy: config.conflictStrategy ?? (config.onConflict ? 'custom' : undefined),
      customResolver: config.onConflict,
    })
  )

  return kernel
}

// Re-export types
export * from './types'

// Re-export core plugins (for advanced users who want to customize)
export {
  queueManager,
  networkMonitor,
  indexedDBStorage,
  memoryStorage,
  retryEngine,
  conflictResolver,
} from './plugins/core'
export { SyncKitKernel } from './kernel/kernel'
export { VERSION } from './version'
