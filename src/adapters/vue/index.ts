/**
 * Vue adapter for SyncKit.
 * Provides Vue 3 composables and plugin for offline-first data synchronization.
 *
 * @module adapters/vue
 */

import {
  ref,
  computed,
  watch,
  onMounted,
  onUnmounted,
  inject,
  getCurrentInstance,
  type App,
  type InjectionKey,
  type Ref,
  type ComputedRef,
} from 'vue'
import {
  createSyncKit as createSyncKitCore,
  type SyncKit,
  type SyncKitConfig,
  type Operation,
  type OperationInput,
  type Unsubscribe,
  type PushResult,
  type ConflictResolution,
} from '../../index'
import type { QueueManagerAPI } from '../../plugins/core/queue-manager'
import type { NetworkMonitorAPI } from '../../plugins/core/network-monitor'

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the injected instance is shared by all payload types
type AnySyncKit = SyncKit<any, any>

function queueApi(kernel: AnySyncKit): QueueManagerAPI | undefined {
  return kernel.getPlugin('queue-manager')?.api as QueueManagerAPI | undefined
}

function navigatorOnline(): boolean {
  return typeof navigator === 'undefined' || navigator === null
    ? true
    : (navigator as { onLine?: unknown }).onLine !== false
}

/** Events after which queue-derived state must be refreshed. */
const QUEUE_EVENTS = ['queue-change', 'status-change', 'push', 'remove', 'clear'] as const

/**
 * Injection key for SyncKit instance.
 */
export const SyncKitKey: InjectionKey<AnySyncKit> = Symbol('SyncKit')

/**
 * Vue plugin options.
 */
export interface SyncKitPluginOptions<TPayload = unknown, TResult = unknown> extends SyncKitConfig<TPayload, TResult> {
  /**
   * Auto-initialize the kernel.
   * @default true
   */
  autoInit?: boolean
}

/**
 * Create and install SyncKit Vue plugin.
 */
export function createSyncKit<TPayload = unknown, TResult = unknown>(options: SyncKitPluginOptions<TPayload, TResult>) {
  const { autoInit = true, ...syncKitOptions } = options
  const kernel = createSyncKitCore<TPayload, TResult>(syncKitOptions)

  return {
    install(app: App) {
      // Initialize kernel if auto-init is enabled
      if (autoInit) {
        kernel.init().catch((error) => {
          console.error('Failed to initialize SyncKit:', error)
        })
      }

      // Provide kernel to all components
      app.provide(SyncKitKey, kernel as AnySyncKit)

      // Clean up on unmount
      app.config.globalProperties.$synckit = kernel

      // Handle app unmount
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called below with the app as `this`
      const originalUnmount = app.unmount
      app.unmount = function () {
        kernel.destroy().catch((error) => {
          console.error('Failed to destroy SyncKit:', error)
        })
        originalUnmount.call(this)
      }
    },
    kernel,
  }
}

/**
 * Main composable for sync operations.
 */
export function useSync<TPayload = unknown, TResult = unknown>() {
  const kernel = inject(SyncKitKey)

  if (!kernel) {
    throw new Error('SyncKit not provided. Did you install the plugin?')
  }

  const isPaused = ref(kernel.isPaused())
  const offPause = kernel.on('pause', () => (isPaused.value = true))
  const offResume = kernel.on('resume', () => (isPaused.value = false))
  if (getCurrentInstance()) {
    onUnmounted(() => {
      offPause()
      offResume()
    })
  }

  /**
   * Push an operation to the sync queue.
   */
  const push = (input: OperationInput<TPayload>): PushResult => {
    return (kernel as SyncKit<TPayload, TResult>).push(input)
  }

  /**
   * Remove an operation from the queue.
   */
  const remove = (operationId: string): boolean => {
    return kernel.remove(operationId)
  }

  /**
   * Clear all operations.
   */
  const clear = (): void => {
    return kernel.clear()
  }

  /**
   * Retry a failed operation.
   */
  const retry = async (operationId: string) => {
    return (kernel as SyncKit<TPayload, TResult>).retry(operationId)
  }

  /**
   * Retry all failed operations.
   */
  const retryAll = async () => {
    return (kernel as SyncKit<TPayload, TResult>).retryAll()
  }

  /**
   * Pause sync operations.
   */
  const pause = (): void => {
    kernel.pause()
  }

  /**
   * Resume sync operations.
   */
  const resume = (): void => {
    kernel.resume()
  }

  /**
   * Sync pending operations now.
   */
  const sync = () => (kernel as SyncKit<TPayload, TResult>).sync()

  /**
   * Resolve a conflict waiting for a manual decision.
   */
  const resolveConflict = (operationId: string, resolution: ConflictResolution<TPayload>) =>
    (kernel as SyncKit<TPayload, TResult>).resolveConflict(operationId, resolution)

  return {
    kernel,
    push,
    remove,
    clear,
    retry,
    retryAll,
    sync,
    resolveConflict,
    pause,
    resume,
    isPaused,
  }
}

/**
 * Queue status composable.
 */
export function useSyncStatus() {
  const kernel = inject(SyncKitKey)

  if (!kernel) {
    throw new Error('SyncKit not provided. Did you install the plugin?')
  }

  const pending = ref(0)
  const syncing = ref(0)
  const failed = ref(0)
  const total = ref(0)

  const updateStatus = () => {
    const api = queueApi(kernel)
    if (api) {
      const counts = api.countByStatus()
      pending.value = counts.pending
      syncing.value = counts.syncing
      failed.value = counts.failed
      total.value = api.count()
    }
  }

  const isIdle = computed(() => pending.value === 0 && syncing.value === 0)
  const hasErrors = computed(() => failed.value > 0)

  let unsubscribers: Unsubscribe[] = []

  onMounted(() => {
    updateStatus()

    // Subscribe to events
    unsubscribers = QUEUE_EVENTS.map((type) => kernel.on(type, updateStatus))
  })

  onUnmounted(() => {
    unsubscribers.forEach((unsub) => unsub())
  })

  return {
    pending,
    syncing,
    failed,
    total,
    isIdle,
    hasErrors,
  }
}

/**
 * Queue operations composable.
 */
export function useSyncQueue(): {
  operations: Ref<Operation[]>
  pendingOperations: ComputedRef<Operation[]>
  syncingOperations: ComputedRef<Operation[]>
  failedOperations: ComputedRef<Operation[]>
} {
  const kernel = inject(SyncKitKey)

  if (!kernel) {
    throw new Error('SyncKit not provided. Did you install the plugin?')
  }

  const operations = ref<Operation[]>([])

  const updateOperations = () => {
    const api = queueApi(kernel)
    if (api) {
      operations.value = api.getAll()
    }
  }

  const pendingOperations = computed(() =>
    operations.value.filter((op) => op.status === 'pending')
  )
  const syncingOperations = computed(() =>
    operations.value.filter((op) => op.status === 'syncing')
  )
  const failedOperations = computed(() =>
    operations.value.filter((op) => op.status === 'failed')
  )

  let unsubscribers: Unsubscribe[] = []

  onMounted(() => {
    updateOperations()

    // Subscribe to events
    unsubscribers = QUEUE_EVENTS.map((type) => kernel.on(type, updateOperations))
  })

  onUnmounted(() => {
    unsubscribers.forEach((unsub) => unsub())
  })

  return {
    operations,
    pendingOperations,
    syncingOperations,
    failedOperations,
  }
}

/**
 * Online status composable.
 */
export function useOnline() {
  const kernel = inject(SyncKitKey)

  if (!kernel) {
    throw new Error('SyncKit not provided. Did you install the plugin?')
  }

  const isOnline = ref(navigatorOnline())
  const networkType = ref<string | null>(null)
  const effectiveType = ref<string | null>(null)

  const updateNetworkInfo = () => {
    const api = kernel.getPlugin('network-monitor')?.api as NetworkMonitorAPI | undefined
    isOnline.value = kernel.isOnline()
    if (api) {
      networkType.value = api.getConnectionType()
      effectiveType.value = api.getEffectiveType()
    }
  }

  let unsubscribers: Unsubscribe[] = []

  onMounted(() => {
    updateNetworkInfo()

    // Subscribe to events
    unsubscribers = [
      kernel.on('online', updateNetworkInfo),
      kernel.on('offline', updateNetworkInfo),
    ]
  })

  onUnmounted(() => {
    unsubscribers.forEach((unsub) => unsub())
  })

  return {
    isOnline,
    networkType,
    effectiveType,
  }
}

/**
 * Single operation composable.
 */
export function useSyncOperation(operationId: Ref<string | null> | string) {
  const kernel = inject(SyncKitKey)

  if (!kernel) {
    throw new Error('SyncKit not provided. Did you install the plugin?')
  }

  const operation = ref<Operation | null>(null)
  const isLoading = computed(() => operation.value?.status === 'syncing')
  const hasError = computed(() => operation.value?.status === 'failed')
  const isSuccess = computed(() => operation.value?.status === 'success')

  const updateOperation = () => {
    const id = typeof operationId === 'string' ? operationId : operationId.value

    if (!id) {
      operation.value = null
      return
    }

    // getById returns the operation itself (find() returns an array)
    operation.value = queueApi(kernel)?.getById(id) ?? null
  }

  let unsubscribers: Unsubscribe[] = []

  onMounted(() => {
    updateOperation()

    // Subscribe to events
    unsubscribers = QUEUE_EVENTS.map((type) => kernel.on(type, updateOperation))
    if (typeof operationId !== 'string') {
      unsubscribers.push(watch(operationId, updateOperation))
    }
  })

  onUnmounted(() => {
    unsubscribers.forEach((unsub) => unsub())
  })

  return {
    operation,
    isLoading,
    hasError,
    isSuccess,
  }
}

// Re-export types
export type { SyncKit, SyncKitConfig, Operation, OperationInput, PushResult }
