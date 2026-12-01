/**
 * Svelte adapter for SyncKit.
 * Provides Svelte stores for offline-first data synchronization.
 *
 * @module adapters/svelte
 */

import type { Readable } from 'svelte/store'
import { writable, readable } from './svelte-store'
import {
  createSyncKit as createSyncKitCore,
  type SyncKit,
  type SyncKitConfig,
  type Operation,
  type OperationInput,
  type PushResult,
  type SyncResult,
  type ConflictResolution,
} from '../../index'
import type { QueueManagerAPI } from '../../plugins/core/queue-manager'
import type { NetworkMonitorAPI } from '../../plugins/core/network-monitor'

function queueApi(kernel: SyncKit): QueueManagerAPI | undefined {
  return kernel.getPlugin('queue-manager')?.api as QueueManagerAPI | undefined
}

/** Events after which queue-derived state must be refreshed. */
const QUEUE_EVENTS = ['queue-change', 'status-change', 'push', 'remove', 'clear'] as const

/**
 * Sync status interface.
 */
export interface SyncStatus {
  pending: number
  syncing: number
  failed: number
  total: number
  isIdle: boolean
  hasErrors: boolean
}

/**
 * Queue store interface.
 */
export interface QueueState {
  operations: Operation[]
  pending: Operation[]
  syncing: Operation[]
  failed: Operation[]
}

/**
 * Online status interface.
 */
export interface OnlineState {
  isOnline: boolean
  networkType: string | null
  effectiveType: string | null
}

/**
 * Sync store interface.
 */
export interface SyncStore<TPayload = unknown, TResult = unknown> {
  kernel: SyncKit<TPayload, TResult>
  /** Resolves when the instance is initialized (rejects if init fails). */
  ready: Promise<void>
  push: (input: OperationInput<TPayload>) => PushResult
  remove: (operationId: string) => boolean
  clear: () => void
  sync: () => Promise<SyncResult<TResult>[]>
  retry: (operationId: string) => Promise<SyncResult<TResult>>
  retryAll: () => Promise<SyncResult<TResult>[]>
  resolveConflict: (operationId: string, resolution: ConflictResolution<TPayload>) => boolean
  pause: () => void
  resume: () => void
  isPaused: Readable<boolean>
  /** Destroy the instance (call from onDestroy). */
  destroy: () => Promise<void>
}

/**
 * Create SyncKit Svelte stores.
 */
export function createSyncStore<TPayload = unknown, TResult = unknown>(
  config: SyncKitConfig<TPayload, TResult>
): SyncStore<TPayload, TResult> {
  // Create kernel
  const kernel = createSyncKitCore<TPayload, TResult>(config)

  // Initialize kernel
  const ready = kernel.init()
  ready.catch((error) => {
    console.error('[synckit] Failed to initialize SyncKit:', error)
  })

  // Paused state
  const isPaused = writable(false)
  kernel.on('pause', () => isPaused.set(true))
  kernel.on('resume', () => isPaused.set(false))

  // Push operation
  const push = (input: OperationInput<TPayload>): PushResult => {
    return kernel.push(input)
  }

  // Remove operation
  const remove = (operationId: string): boolean => {
    return kernel.remove(operationId)
  }

  // Clear all operations
  const clear = (): void => {
    kernel.clear()
  }

  // Retry operation
  const retry = async (operationId: string) => {
    return kernel.retry(operationId)
  }

  // Retry all operations
  const retryAll = async () => {
    return kernel.retryAll()
  }

  // Pause sync
  const pause = (): void => {
    kernel.pause()
  }

  // Resume sync
  const resume = (): void => {
    kernel.resume()
  }

  return {
    kernel,
    ready,
    push,
    remove,
    clear,
    sync: () => kernel.sync(),
    retry,
    retryAll,
    resolveConflict: (operationId, resolution) => kernel.resolveConflict(operationId, resolution),
    pause,
    resume,
    isPaused: { subscribe: isPaused.subscribe },
    destroy: () => kernel.destroy(),
  }
}

/**
 * Create status store from SyncKit kernel.
 */
export function createStatusStore<TPayload, TResult>(
  kernel: SyncKit<TPayload, TResult>
): Readable<SyncStatus> {
  return readable<SyncStatus>(
    {
      pending: 0,
      syncing: 0,
      failed: 0,
      total: 0,
      isIdle: true,
      hasErrors: false,
    },
    (set) => {
      const updateStatus = () => {
        const api = queueApi(kernel as SyncKit)
        if (api) {
          const { pending, syncing, failed } = api.countByStatus()
          set({
            pending,
            syncing,
            failed,
            total: api.count(),
            isIdle: pending === 0 && syncing === 0,
            hasErrors: failed > 0,
          })
        }
      }

      // Initial update
      updateStatus()

      // Subscribe to events
      const unsubscribers = QUEUE_EVENTS.map((type) => kernel.on(type, updateStatus))

      // Cleanup
      return () => {
        unsubscribers.forEach((unsub) => unsub())
      }
    }
  )
}

/**
 * Create queue store from SyncKit kernel.
 */
export function createQueueStore<TPayload, TResult>(
  kernel: SyncKit<TPayload, TResult>
): Readable<QueueState> {
  return readable<QueueState>(
    {
      operations: [],
      pending: [],
      syncing: [],
      failed: [],
    },
    (set) => {
      const updateQueue = () => {
        const api = queueApi(kernel as SyncKit)
        if (api) {
          const operations = api.getAll()
          set({
            operations,
            pending: operations.filter((op) => op.status === 'pending'),
            syncing: operations.filter((op) => op.status === 'syncing'),
            failed: operations.filter((op) => op.status === 'failed'),
          })
        }
      }

      // Initial update
      updateQueue()

      // Subscribe to events
      const unsubscribers = QUEUE_EVENTS.map((type) => kernel.on(type, updateQueue))

      // Cleanup
      return () => {
        unsubscribers.forEach((unsub) => unsub())
      }
    }
  )
}

/**
 * Create online status store from SyncKit kernel.
 */
export function createOnlineStore<TPayload, TResult>(
  kernel: SyncKit<TPayload, TResult>
): Readable<OnlineState> {
  return readable<OnlineState>(
    {
      isOnline: kernel.isOnline(),
      networkType: null,
      effectiveType: null,
    },
    (set) => {
      const updateOnlineStatus = () => {
        const api = kernel.getPlugin('network-monitor')?.api as NetworkMonitorAPI | undefined
        set({
          isOnline: kernel.isOnline(),
          networkType: api ? api.getConnectionType() : null,
          effectiveType: api ? api.getEffectiveType() : null,
        })
      }

      // Initial update
      updateOnlineStatus()

      // Subscribe to events
      const unsubscribers = [
        kernel.on('online', updateOnlineStatus),
        kernel.on('offline', updateOnlineStatus),
      ]

      // Cleanup
      return () => {
        unsubscribers.forEach((unsub) => unsub())
      }
    }
  )
}

/**
 * Create a store for a single operation.
 */
export function createOperationStore<TPayload, TResult>(
  kernel: SyncKit<TPayload, TResult>,
  operationId: string
): Readable<Operation | null> {
  return readable<Operation | null>(null, (set) => {
    const updateOperation = () => {
      // getById returns the operation itself (find() returns an array)
      set(queueApi(kernel as SyncKit)?.getById(operationId) ?? null)
    }

    // Initial update
    updateOperation()

    // Subscribe to events
    const unsubscribers = QUEUE_EVENTS.map((type) => kernel.on(type, updateOperation))

    // Cleanup
    return () => {
      unsubscribers.forEach((unsub) => unsub())
    }
  })
}

// Re-export types
export type { SyncKit, SyncKitConfig, Operation, OperationInput, PushResult }
