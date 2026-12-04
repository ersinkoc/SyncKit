import type {
  SyncKit,
  KernelOptions,
  Operation,
  OperationInput,
  PushResult,
  QueueStatus,
  SyncResult,
  Plugin,
  PluginHooks,
  PluginInfo,
  EventType,
  EventHandler,
  Unsubscribe,
  KernelEvent,
  StorageAdapter,
  ConflictData,
  ConflictResolution,
  Priority,
} from '../types'
import { EventBus } from './event-bus'
import { PluginRegistry } from './plugin-registry'
import { generateId } from '../utils/uid'
import type { QueueManagerAPI } from '../plugins/core/queue-manager'
import type { NetworkMonitorAPI } from '../plugins/core/network-monitor'
import { timerDelay } from '../utils/timer'
import { callSafely } from '../utils/call-safely'
import type { RetryEngineAPI } from '../plugins/core/retry-engine'
import {
  extractServerData,
  extractServerTimestamp,
  type ConflictResolverAPI,
} from '../plugins/core/conflict-resolver'

/**
 * Default kernel options.
 */
const DEFAULT_OPTIONS: Partial<KernelOptions> = {
  storage: 'indexeddb',
  conflictStrategy: 'last-write-wins',
  autoSync: true,
  syncInterval: 0,
  retry: {
    maxAttempts: 5,
    backoff: 'exponential',
    baseDelay: 1000,
    maxDelay: 30000,
    jitter: false,
    jitterFactor: 0.1,
  },
}

const PRIORITIES: readonly Priority[] = ['critical', 'high', 'normal', 'low']

/** Safety valve: attempts of one operation within a single sync run. */
const MAX_ATTEMPTS_PER_RUN = 10

/** Built-in storage type → plugin name. */
const STORAGE_PLUGINS: Record<string, string> = {
  indexeddb: 'storage-indexeddb',
  localstorage: 'storage-localstorage',
  memory: 'storage-memory',
}

interface Callbacks {
  onSuccess?: (result: unknown) => void
  onError?: (error: Error) => void
}

type Outcome = { ok: true; value: unknown } | { ok: false; error: Error }

/** Conflict bookkeeping stored on `operation.metadata.conflict`. */
interface ConflictMeta {
  resolution: 'client' | 'merged' | null
  serverData: unknown
}

function toError(error: unknown): Error {
  if (error instanceof Error) return error
  const wrapped = new Error(typeof error === 'string' ? error : 'Non-error value thrown')
  ;(wrapped as Error & { cause?: unknown }).cause = error
  return wrapped
}

/** Copy of `options` without undefined-valued keys, so they fall back to the defaults. */
function withoutUndefined<T extends object>(options: T | undefined): Partial<T> {
  const result: Partial<T> = {}
  for (const key of Object.keys(options ?? {}) as (keyof T)[]) {
    if (options![key] !== undefined) result[key] = options![key]
  }
  return result
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

function copyOperation<T>(op: Operation<T>): Operation<T> {
  return { ...op, metadata: { ...op.metadata } }
}

/**
 * SyncKit Kernel - micro-kernel implementation.
 * Coordinates plugins and delegates most work to them.
 */
export class SyncKitKernel<TPayload = unknown, TResult = unknown> implements SyncKit<
  TPayload,
  TResult
> {
  private eventBus: EventBus
  private pluginRegistry: PluginRegistry
  private options: KernelOptions<TPayload, TResult>
  private initialized: boolean = false
  private initializing: Promise<void> | null = null
  private destroyed: boolean = false
  private paused: boolean = false
  private online: boolean = true
  private syncIntervalTimer: ReturnType<typeof setInterval> | null = null
  private autoSyncTimer: ReturnType<typeof setTimeout> | null = null
  private currentlyProcessing: boolean = false
  private syncPromise: Promise<SyncResult<TResult>[]> | null = null
  private inFlight: Map<string, Promise<SyncResult<TResult>>> = new Map()
  private callbacks: Map<string, Callbacks> = new Map()
  private storage: StorageAdapter | null = null
  private persistChain: Promise<void> = Promise.resolve()
  private seqCounter = 0
  private lastStatus: QueueStatus | null = null
  private internalUnsubscribes: Unsubscribe[] = []

  constructor(options: KernelOptions<TPayload, TResult>) {
    this.options = this.mergeOptions(options)
    this.eventBus = new EventBus()
    this.pluginRegistry = new PluginRegistry(this as unknown as SyncKit)
  }

  // ===== Lifecycle =====

  async init(): Promise<void> {
    if (this.destroyed) {
      throw new Error('Kernel has been destroyed; create a new instance')
    }
    if (this.initialized) {
      throw new Error('Kernel already initialized')
    }
    if (this.initializing) {
      throw new Error('Kernel initialization already in progress')
    }
    this.initializing = this.doInit()
    try {
      await this.initializing
    } finally {
      this.initializing = null
    }
  }

  private async doInit(): Promise<void> {
    // Register user plugins (skipping ones already registered, so a failed init can be retried)
    if (this.options.plugins) {
      for (const plugin of this.options.plugins) {
        if (this.pluginRegistry.getPlugin(plugin.name) !== plugin) {
          await this.register(plugin)
        }
      }
    }

    // Load queue from storage
    const storage = this.resolveStorageAdapter()
    await storage.init()
    const stored = await storage.getAll()
    const operations = await this.restoreOperations(Array.isArray(stored) ? stored : [])
    this.storage = storage

    const queueManager = this.getQueueManager()
    let normalized = false
    for (const op of operations) {
      if (op.status === 'syncing') {
        // The page was closed mid-request: the outcome is unknown, so replay it.
        op.status = 'pending'
        normalized = true
      }
      if (op.status === 'success') {
        // Completed but not yet removed when the page closed
        normalized = true
        continue
      }
      queueManager.enqueue(op)
    }

    // Resume retries that were scheduled before the reload
    const retryEngine = this.getPluginApi<RetryEngineAPI>('retry-engine')
    if (retryEngine) {
      const now = Date.now()
      for (const op of queueManager.getByStatus('failed')) {
        if (typeof op.nextRetryAt === 'number') {
          retryEngine.scheduleRetry(op, Math.max(0, op.nextRetryAt - now))
        }
      }
    }

    // Set up network monitoring
    const networkMonitor = this.getPluginApi<NetworkMonitorAPI>('network-monitor')
    this.online = networkMonitor ? networkMonitor.isOnline() !== false : true

    // Subscribe to network events
    this.internalUnsubscribes.push(
      this.on('online', () => {
        this.online = true
        this.emitStatusChange()
        if (this.options.autoSync && !this.paused) {
          this.requestSync()
        }
      }),
      this.on('offline', () => {
        this.online = false
        this.emitStatusChange()
      }),
      this.on('queue-change', () => this.emitStatusChange())
    )

    // Start sync interval if configured
    this.startSyncInterval()

    this.initialized = true

    if (normalized) {
      void this.persistQueue()
    }
    this.emitStatusChange()

    // Auto-sync if online
    if (this.online && this.options.autoSync) {
      this.requestSync()
    }
  }

  /**
   * Decode persisted operations (afterLoad hooks) and restore their replay order.
   * @private
   */
  private async restoreOperations(stored: Operation[]): Promise<Operation<TPayload>[]> {
    const hooks = this.collectHooks('afterLoad').reverse()
    const restored: Operation<TPayload>[] = []
    for (const raw of stored) {
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') continue
      let op = copyOperation(raw as Operation<TPayload>)
      for (const hook of hooks) {
        op = (await hook(op)) as Operation<TPayload>
      }
      if (!PRIORITIES.includes(op.priority)) op.priority = 'normal'
      restored.push(op)
    }

    // Replay order: persisted sequence; legacy records fall back to creation time.
    const indexed = restored.map((op, index) => ({ op, index }))
    indexed.sort((a, b) => {
      const sa = typeof a.op.seq === 'number' ? a.op.seq : Number.POSITIVE_INFINITY
      const sb = typeof b.op.seq === 'number' ? b.op.seq : Number.POSITIVE_INFINITY
      if (sa !== sb) return sa - sb
      return (a.op.createdAt ?? 0) - (b.op.createdAt ?? 0) || a.index - b.index
    })
    for (const { op } of indexed) {
      op.seq = ++this.seqCounter
    }
    return indexed.map(({ op }) => op)
  }

  async destroy(): Promise<void> {
    if (this.destroyed) {
      return
    }
    if (this.initializing) {
      await this.initializing.catch(() => undefined)
    }
    this.destroyed = true
    this.initialized = false

    // Stop timers
    if (this.syncIntervalTimer) {
      clearInterval(this.syncIntervalTimer)
      this.syncIntervalTimer = null
    }
    if (this.autoSyncTimer) {
      clearTimeout(this.autoSyncTimer)
      this.autoSyncTimer = null
    }

    this.internalUnsubscribes.forEach((unsub) => unsub())
    this.internalUnsubscribes = []

    // Let queued writes finish before storage goes away
    await this.persistChain

    // Unregister all plugins (cancels retries, removes window listeners, ...)
    await this.pluginRegistry.clear()

    // Close storage (also covers custom adapters that are not plugins)
    const storage = this.storage
    this.storage = null
    if (storage) {
      try {
        await storage.close()
      } catch (error) {
        console.error('[synckit] Error closing storage:', error)
      }
    }

    this.callbacks.clear()
    this.eventBus.clear()
  }

  // ===== Queue Operations =====

  push(operation: OperationInput<TPayload>): PushResult {
    return this.pushOperation(operation, null)
  }

  private pushOperation(operation: OperationInput<TPayload>, batchId: string | null): PushResult {
    this.ensureInitialized()

    const queueManager = this.getQueueManager()

    // Run beforePush hooks (synchronous: push() itself is synchronous)
    let modifiedOp = operation
    for (const plugin of this.getPlugins()) {
      const hook = plugin.hooks?.beforePush
      if (!hook) continue
      const result = hook(modifiedOp)
      if (isThenable(result)) {
        // push() reports the misuse; a rejection of the ignored promise is logged
        callSafely(`[synckit] Error in beforePush hook of plugin '${plugin.name}':`, () => result)
        throw new TypeError(
          `Plugin '${plugin.name}': beforePush must be synchronous (push() is synchronous)`
        )
      }
      if (result === false) {
        throw new Error(`Operation rejected by plugin '${plugin.name}'`)
      }
      if (result) {
        modifiedOp = result as OperationInput<TPayload>
      }
    }

    if (
      !modifiedOp ||
      typeof modifiedOp.resource !== 'string' ||
      typeof modifiedOp.method !== 'string'
    ) {
      throw new TypeError('Operation requires string `resource` and `method`')
    }
    const priority = modifiedOp.priority || 'normal'
    if (!PRIORITIES.includes(priority)) {
      throw new TypeError(`Invalid priority '${String(priority)}'`)
    }

    const optimisticId = modifiedOp.optimistic ? generateId('opt') : null

    // Idempotency: an explicit id that is already queued is not queued twice
    if (modifiedOp.id) {
      const existing = queueManager.getById(modifiedOp.id)
      if (existing) {
        const existingId = existing.id
        return {
          operationId: existingId,
          optimisticId,
          rollback: () => {
            this.remove(existingId)
          },
        }
      }
    }

    // Create operation
    const now = Date.now()
    const op: Operation<TPayload> = {
      id: modifiedOp.id || generateId('op'),
      resource: modifiedOp.resource,
      method: modifiedOp.method,
      payload: modifiedOp.payload,
      priority,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
      attempts: 0,
      lastAttempt: null,
      lastError: null,
      batchId,
      metadata: { ...(modifiedOp.metadata || {}) },
      seq: ++this.seqCounter,
      nextRetryAt: null,
    }

    // Callbacks live in memory only: functions cannot be persisted
    if (modifiedOp.onSuccess || modifiedOp.onError) {
      this.callbacks.set(op.id, { onSuccess: modifiedOp.onSuccess, onError: modifiedOp.onError })
    }

    // Add to queue and persist
    queueManager.enqueue(op)
    void this.persistQueue()

    // Run afterPush hooks
    for (const plugin of this.getPlugins()) {
      const hook = plugin.hooks?.afterPush
      if (hook) {
        this.runHookSafely(plugin.name, 'afterPush', () => hook(op))
      }
    }

    // Emit push event
    this.emit({
      type: 'push',
      timestamp: Date.now(),
      operation: op,
      optimistic: modifiedOp.optimistic || false,
    })

    // Trigger sync if online and not paused
    if (this.online && !this.paused && this.options.autoSync) {
      this.scheduleAutoSync()
    }

    return {
      operationId: op.id,
      optimisticId,
      rollback: () => {
        this.remove(op.id)
      },
    }
  }

  remove(operationId: string): boolean {
    this.ensureInitialized()

    const removed = this.getQueueManager().remove(operationId)

    if (removed) {
      this.callbacks.delete(operationId)
      void this.persistQueue()
      this.emit({
        type: 'remove',
        timestamp: Date.now(),
        operationId,
      })
    }

    return removed
  }

  clear(): void {
    this.ensureInitialized()

    this.getQueueManager().clear()
    this.callbacks.clear()

    void this.persistQueue()

    this.emit({
      type: 'clear',
      timestamp: Date.now(),
    })
  }

  getQueue(): Operation<TPayload>[] {
    this.ensureInitialized()
    return this.getQueueManager().getAll() as Operation<TPayload>[]
  }

  getOperation(id: string): Operation<TPayload> | undefined {
    this.ensureInitialized()
    return this.getQueueManager().getById(id) as Operation<TPayload> | undefined
  }

  // ===== Queue Status =====

  getStatus(): QueueStatus {
    this.ensureInitialized()
    return this.computeStatus()
  }

  private computeStatus(): QueueStatus {
    const queueManager = this.getQueueManager()
    const counts = queueManager.countByStatus()

    return {
      pending: counts.pending || 0,
      syncing: counts.syncing || 0,
      failed: counts.failed || 0,
      total: queueManager.count(),
      isProcessing: this.currentlyProcessing,
      isPaused: this.paused,
      isOnline: this.online,
    }
  }

  isPending(operationId: string): boolean {
    const op = this.getOperation(operationId)
    return op?.status === 'pending'
  }

  // ===== Sync Control =====

  /**
   * Sync pending operations in queue order (priority, then FIFO). Only one sync runs
   * at a time: concurrent callers share the in-flight run, which keeps going until no
   * pending operation is left (so operations pushed meanwhile are included).
   */
  async sync(): Promise<SyncResult<TResult>[]> {
    this.ensureInitialized()

    if (this.syncPromise) {
      return this.syncPromise
    }

    if (this.paused || !this.online) {
      return []
    }

    const run = this.runSyncLoop()
    this.syncPromise = run
    try {
      return await run
    } finally {
      if (this.syncPromise === run) {
        this.syncPromise = null
      }
    }
  }

  private async runSyncLoop(): Promise<SyncResult<TResult>[]> {
    this.currentlyProcessing = true
    this.emitStatusChange()

    const results: SyncResult<TResult>[] = []
    const attempts = new Map<string, number>()
    let capped = false
    try {
      while (!this.destroyed && !this.paused && this.online) {
        const candidates = this.getQueueManager()
          .getByStatus('pending')
          .filter((op) => !this.inFlight.has(op.id))
        const pending = candidates.filter((op) => (attempts.get(op.id) ?? 0) < MAX_ATTEMPTS_PER_RUN)
        capped = pending.length < candidates.length
        if (pending.length === 0) {
          break
        }

        const { group, grouped } = this.nextGroup(pending as Operation<TPayload>[])
        for (const op of group) {
          attempts.set(op.id, (attempts.get(op.id) ?? 0) + 1)
        }

        if (grouped) {
          results.push(...(await this.syncGroup(group)))
        } else {
          results.push(await this.syncOperation(group[0]!))
        }
      }
    } finally {
      this.currentlyProcessing = false
      if (!this.destroyed) {
        this.emitStatusChange()
        if (capped) {
          // Operations re-queued many times during this run continue in a fresh run.
          setTimeout(() => this.requestSync(), 0)
        }
      }
    }

    return results
  }

  /**
   * Pick the next group of operations to sync (one operation unless a plugin groups them).
   * @private
   */
  private nextGroup(pending: Operation<TPayload>[]): {
    group: Operation<TPayload>[]
    grouped: boolean
  } {
    for (const plugin of this.getPlugins()) {
      const hook = plugin.hooks?.groupForSync
      if (!hook) continue
      try {
        const groups = hook(pending)
        const allowed = new Set(pending.map((op) => op.id))
        const first = groups?.find((g) => Array.isArray(g) && g.length > 0)
        const group = first?.filter((op) => allowed.has(op.id)) ?? []
        if (group.length > 0) {
          return { group: group as Operation<TPayload>[], grouped: true }
        }
      } catch (error) {
        console.error(`[synckit] Error in groupForSync hook of plugin '${plugin.name}':`, error)
      }
      break
    }
    return { group: [pending[0]!], grouped: false }
  }

  pause(): void {
    this.paused = true
    if (this.autoSyncTimer) {
      clearTimeout(this.autoSyncTimer)
      this.autoSyncTimer = null
    }
    this.emit({
      type: 'pause',
      timestamp: Date.now(),
    })
    this.emitStatusChange()
  }

  resume(): void {
    this.paused = false
    this.emit({
      type: 'resume',
      timestamp: Date.now(),
    })
    this.emitStatusChange()

    // Trigger sync if online
    if (this.initialized && this.online && this.options.autoSync) {
      this.requestSync()
    }
  }

  isPaused(): boolean {
    return this.paused
  }

  async retry(operationId: string): Promise<SyncResult<TResult>> {
    this.ensureInitialized()

    const op = this.getOperation(operationId)
    if (!op) {
      throw new Error(`Operation '${operationId}' not found`)
    }

    return this.syncOperation(op)
  }

  async retryAll(): Promise<SyncResult<TResult>[]> {
    this.ensureInitialized()

    const failed = this.getQueueManager().getByStatus('failed') as Operation<TPayload>[]

    const results: SyncResult<TResult>[] = []
    for (const op of failed) {
      if (this.getQueueManager().getById(op.id) !== op) continue
      results.push(await this.syncOperation(op))
    }

    return results
  }

  requeue(operationId: string): boolean {
    this.ensureInitialized()
    const op = this.getQueueManager().getById(operationId)
    if (!op || (op.status !== 'failed' && op.status !== 'cancelled' && op.status !== 'conflict')) {
      return false
    }
    this.getPluginApi<RetryEngineAPI>('retry-engine')?.cancelRetry(operationId)
    this.getQueueManager().update(operationId, { status: 'pending', nextRetryAt: null })
    void this.persistQueue()
    return true
  }

  resolveConflict(operationId: string, resolution: ConflictResolution<TPayload>): boolean {
    this.ensureInitialized()
    const op = this.getQueueManager().getById(operationId) as Operation<TPayload> | undefined
    if (!op || op.status !== 'conflict' || this.inFlight.has(operationId)) {
      return false
    }
    const meta = op.metadata.conflict as ConflictMeta | undefined
    const serverData = meta?.serverData
    const start = Date.now()
    const done = this.applyConflictResolution(op, start, resolution, serverData)
    void this.trackInFlight(op.id, done)
    void done.then(() => {
      if (this.online && !this.paused && !this.destroyed) {
        this.requestSync()
      }
    })
    return true
  }

  // ===== Network Status =====

  isOnline(): boolean {
    return this.online
  }

  setOnline(online: boolean): void {
    const wasOnline = this.online
    this.online = online

    if (online && !wasOnline) {
      this.emit({ type: 'online', timestamp: Date.now() })
    } else if (!online && wasOnline) {
      this.emit({ type: 'offline', timestamp: Date.now() })
    }
  }

  // ===== Batch Operations =====

  batch(batchId: string, operations: OperationInput<TPayload>[]): string {
    this.ensureInitialized()

    for (const op of operations) {
      this.pushOperation(op, batchId)
    }

    return batchId
  }

  // ===== Plugin Management =====

  async register(plugin: Plugin): Promise<void> {
    await this.pluginRegistry.register(plugin)
  }

  async unregister(pluginName: string): Promise<void> {
    await this.pluginRegistry.unregister(pluginName)
  }

  getPlugin<P extends Plugin>(name: string): P | undefined {
    return this.pluginRegistry.getPlugin<P>(name)
  }

  listPlugins(): PluginInfo[] {
    return this.pluginRegistry.listPlugins()
  }

  // ===== Event System =====

  on<E extends EventType>(eventType: E, handler: EventHandler<E>): Unsubscribe {
    return this.eventBus.on(eventType, handler)
  }

  onAny(handler: (event: KernelEvent) => void): Unsubscribe {
    return this.eventBus.onAny(handler)
  }

  off<E extends EventType>(eventType: E, handler: EventHandler<E>): void {
    this.eventBus.off(eventType, handler)
  }

  emit(event: KernelEvent): void {
    this.eventBus.emit(event)
  }

  // ===== Configuration =====

  configure(options: Partial<KernelOptions<TPayload, TResult>>): void {
    const previousInterval = this.options.syncInterval
    this.options = this.mergeOptions({
      ...this.options,
      ...withoutUndefined(options),
      // A partial `retry` updates the current retry options instead of resetting the rest
      retry: { ...this.options.retry, ...withoutUndefined(options.retry) },
    })
    if (this.initialized && this.options.syncInterval !== previousInterval) {
      this.startSyncInterval()
    }

    // Forward to the plugins that own these settings
    if (options.retry) {
      this.getPluginApi<RetryEngineAPI>('retry-engine')?.setOptions?.(options.retry)
    }
    const resolver = this.getPluginApi<ConflictResolverAPI>('conflict-resolver')
    if (resolver) {
      if ('onConflict' in options) {
        resolver.setCustomResolver?.(options.onConflict)
      }
      if (options.conflictStrategy) {
        resolver.setStrategy(options.conflictStrategy)
      } else if (options.onConflict) {
        // Like createSyncKit(): a handler given without a strategy selects 'custom'
        resolver.setStrategy('custom')
      }
    }
  }

  getOptions(): KernelOptions<TPayload, TResult> {
    return { ...this.options }
  }

  // ===== Private Methods =====

  /**
   * Start a background sync, reporting (not throwing) failures.
   * @private
   */
  private requestSync(): void {
    if (!this.initialized || this.destroyed) return
    void this.sync().catch((error) => {
      console.error('[synckit] Sync failed:', error)
    })
  }

  /**
   * (Re)start the periodic sync timer for the current `syncInterval` (none if <= 0).
   * @private
   */
  private startSyncInterval(): void {
    if (this.syncIntervalTimer) {
      clearInterval(this.syncIntervalTimer)
      this.syncIntervalTimer = null
    }
    // Infinity means "never"; finite values above the timer limit are capped (they would fire after ~1 ms)
    const interval = timerDelay(this.options.syncInterval)
    if (interval !== null) {
      this.syncIntervalTimer = setInterval(() => {
        if (this.online && !this.paused) {
          this.requestSync()
        }
      }, interval)
    }
  }

  /**
   * Auto-sync after push, optionally delayed by plugins (e.g. a batching window).
   * @private
   */
  private scheduleAutoSync(): void {
    let delay = 0
    for (const plugin of this.getPlugins()) {
      const hook = plugin.hooks?.syncDelay
      if (hook) {
        const value = Number(hook())
        if (Number.isFinite(value) && value > delay) delay = value
      }
    }
    if (delay <= 0) {
      this.requestSync()
      return
    }
    if (this.autoSyncTimer) {
      return // keep the window opened by the first push
    }
    this.autoSyncTimer = setTimeout(() => {
      this.autoSyncTimer = null
      if (this.online && !this.paused) {
        this.requestSync()
      }
    }, delay)
  }

  /**
   * Sync a single operation. Concurrent calls for the same operation share one
   * execution, so the executor never runs twice in parallel for an operation.
   * @private
   */
  private syncOperation(op: Operation<TPayload>): Promise<SyncResult<TResult>> {
    const existing = this.inFlight.get(op.id)
    if (existing) {
      return existing
    }
    return this.trackInFlight(op.id, this.runOperation(op))
  }

  private trackInFlight(
    id: string,
    promise: Promise<SyncResult<TResult>>
  ): Promise<SyncResult<TResult>> {
    this.inFlight.set(id, promise)
    const cleanup = () => {
      if (this.inFlight.get(id) === promise) {
        this.inFlight.delete(id)
      }
    }
    promise.then(cleanup, cleanup)
    return promise
  }

  private async runOperation(op: Operation<TPayload>): Promise<SyncResult<TResult>> {
    const startTime = Date.now()

    const proceed = await this.beginOperation(op)
    if (proceed !== true) {
      return proceed
    }

    let outcome: Outcome
    try {
      const prepared = await this.prepareExecution(op)
      outcome = { ok: true, value: await this.options.executor(prepared) }
    } catch (error) {
      outcome = { ok: false, error: toError(error) }
    }

    return this.completeOperation(op, startTime, outcome)
  }

  /**
   * Execute a group of operations through a plugin's `executeBatch` hook (falling back
   * to one executor call per operation).
   * @private
   */
  private async syncGroup(group: Operation<TPayload>[]): Promise<SyncResult<TResult>[]> {
    const settle = new Map<string, (result: SyncResult<TResult>) => void>()
    try {
      return await this.runGroup(group, settle)
    } catch (error) {
      // Never leave in-flight entries dangling
      const err = toError(error)
      for (const [id, resolve] of settle) {
        resolve({
          operationId: id,
          success: false,
          result: null,
          error: err,
          duration: 0,
          attempts: 0,
          conflict: false,
          conflictResolution: null,
        })
      }
      throw err
    }
  }

  private async runGroup(
    group: Operation<TPayload>[],
    settle: Map<string, (result: SyncResult<TResult>) => void>
  ): Promise<SyncResult<TResult>[]> {
    const batchId = generateId('batch')
    const results: SyncResult<TResult>[] = []
    const ready: { op: Operation<TPayload>; start: number }[] = []
    const finish = (id: string, result: SyncResult<TResult>) => {
      settle.get(id)?.(result)
      settle.delete(id)
    }

    // Mark the whole group in flight before the first await, so a retry() of a later
    // member meanwhile shares this execution instead of sending the operation again.
    for (const op of group) {
      let resolveResult!: (result: SyncResult<TResult>) => void
      void this.trackInFlight(op.id, new Promise((resolve) => (resolveResult = resolve)))
      settle.set(op.id, resolveResult)
    }

    for (const op of group) {
      const start = Date.now()
      const proceed = await this.beginOperation(op)
      if (proceed === true) {
        ready.push({ op, start })
      } else {
        results.push(proceed)
        finish(op.id, proceed)
      }
    }

    if (ready.length === 0) {
      return results
    }

    this.emit({
      type: 'batch-start',
      timestamp: Date.now(),
      batchId,
      operations: ready.map((r) => r.op as Operation),
    })

    let outcomes: Outcome[] | undefined
    try {
      const prepared: Operation<TPayload>[] = []
      for (const { op } of ready) {
        prepared.push(await this.prepareExecution(op))
      }
      const hookPlugin = this.getPlugins().find((p) => p.hooks?.executeBatch)
      const values = hookPlugin ? await hookPlugin.hooks!.executeBatch!(prepared) : undefined
      if (values !== undefined) {
        if (!Array.isArray(values) || values.length !== ready.length) {
          throw new Error(
            `executeBatch must resolve with ${ready.length} results (got ${
              Array.isArray(values) ? values.length : typeof values
            })`
          )
        }
        outcomes = values.map((value) =>
          value instanceof Error ? { ok: false, error: value } : { ok: true, value }
        )
      }
    } catch (error) {
      const err = toError(error)
      outcomes = ready.map(() => ({ ok: false, error: err }))
    }

    const batchResults: SyncResult<TResult>[] = []
    for (let i = 0; i < ready.length; i++) {
      const { op, start } = ready[i]!
      let outcome = outcomes?.[i]
      if (!outcome) {
        // No batch executor: run the regular executor for this operation
        try {
          outcome = {
            ok: true,
            value: await this.options.executor(await this.prepareExecution(op)),
          }
        } catch (error) {
          outcome = { ok: false, error: toError(error) }
        }
      }
      const result = await this.completeOperation(op, start, outcome)
      batchResults.push(result)
      finish(op.id, result)
    }

    this.emit({
      type: 'batch-complete',
      timestamp: Date.now(),
      batchId,
      results: batchResults,
      allSuccessful: batchResults.every((r) => r.success),
    })

    return [...results, ...batchResults]
  }

  /**
   * Mark an operation as syncing and run beforeSync hooks.
   * @returns true to proceed, or the result for a cancelled/failed operation
   * @private
   */
  private async beginOperation(op: Operation<TPayload>): Promise<true | SyncResult<TResult>> {
    const startTime = Date.now()
    this.setOperationStatus(op, { status: 'syncing', nextRetryAt: null })
    this.getPluginApi<RetryEngineAPI>('retry-engine')?.cancelRetry(op.id)
    void this.persistQueue()

    this.emit({
      type: 'sync-start',
      timestamp: Date.now(),
      operation: op,
    })

    for (const plugin of this.getPlugins()) {
      const hook = plugin.hooks?.beforeSync
      if (!hook) continue
      let shouldContinue: boolean
      try {
        shouldContinue = await hook(op)
      } catch (error) {
        return this.completeOperation(op, startTime, { ok: false, error: toError(error) })
      }
      if (!shouldContinue) {
        this.setOperationStatus(op, { status: 'cancelled' })
        void this.persistQueue()
        return {
          operationId: op.id,
          success: false,
          result: null,
          error: new Error(`Sync cancelled by plugin '${plugin.name}'`),
          duration: Date.now() - startTime,
          attempts: op.attempts,
          conflict: false,
          conflictResolution: null,
        }
      }
    }
    return true
  }

  /**
   * Build the copy of an operation that is handed to the executor.
   * @private
   */
  private async prepareExecution(op: Operation<TPayload>): Promise<Operation<TPayload>> {
    let prepared = copyOperation(op)
    for (const plugin of this.getPlugins()) {
      const hook = plugin.hooks?.beforeExecute
      if (hook) {
        prepared = (await hook(prepared)) as Operation<TPayload>
      }
    }
    return prepared
  }

  /**
   * Record the outcome of an executor call: conflict handling, success or failure.
   * @private
   */
  private async completeOperation(
    op: Operation<TPayload>,
    startTime: number,
    outcome: Outcome
  ): Promise<SyncResult<TResult>> {
    if (!this.destroyed) {
      const resolver = this.getPluginApi<ConflictResolverAPI>('conflict-resolver')
      let isConflict = false
      if (resolver) {
        try {
          isConflict = resolver.detect(op, outcome.ok ? outcome.value : outcome.error)
        } catch (error) {
          console.error('[synckit] Error detecting conflict:', error)
        }
      }
      if (isConflict) {
        return this.handleConflict(op, startTime, outcome.ok ? outcome.value : outcome.error)
      }
    }

    if (outcome.ok) {
      return this.completeSuccess(op, startTime, outcome.value as TResult, null)
    }
    return this.completeFailure(op, startTime, outcome.error, false)
  }

  private async completeSuccess(
    op: Operation<TPayload>,
    startTime: number,
    result: TResult,
    conflictResolution: ConflictResolution | null
  ): Promise<SyncResult<TResult>> {
    const now = Date.now()
    op.status = 'success'
    op.updatedAt = now
    op.attempts++
    op.lastAttempt = now
    op.nextRetryAt = null

    const syncResult: SyncResult<TResult> = {
      operationId: op.id,
      success: true,
      result,
      error: null,
      duration: now - startTime,
      attempts: op.attempts,
      conflict: conflictResolution !== null,
      conflictResolution,
    }

    if (this.destroyed) {
      return syncResult
    }

    // Remove from queue. If the operation was removed while in flight, its id (and
    // callbacks) may now belong to a new operation pushed with the same id: leave it.
    const stillQueued = this.getQueueManager().getById(op.id) === op
    let callbacks: Callbacks | undefined
    if (stillQueued) {
      this.getQueueManager().remove(op.id)
      void this.persistQueue()
      callbacks = this.callbacks.get(op.id)
      this.callbacks.delete(op.id)
    }
    const onSuccess = callbacks?.onSuccess
    if (onSuccess) {
      callSafely('[synckit] Error in onSuccess callback:', () => onSuccess(result))
    }

    await this.runAfterSync(op, syncResult)

    this.emit({
      type: 'sync-success',
      timestamp: Date.now(),
      operation: op,
      result,
      duration: Date.now() - startTime,
    })

    return syncResult
  }

  private async completeFailure(
    op: Operation<TPayload>,
    startTime: number,
    error: Error,
    conflict: boolean
  ): Promise<SyncResult<TResult>> {
    const now = Date.now()
    const syncResult: SyncResult<TResult> = {
      operationId: op.id,
      success: false,
      result: null,
      error,
      duration: now - startTime,
      attempts: op.attempts + 1,
      conflict,
      conflictResolution: null,
    }

    op.attempts++
    op.lastAttempt = now
    op.lastError = error.message

    if (this.destroyed) {
      op.status = 'failed'
      return syncResult
    }

    const stillQueued = this.getQueueManager().getById(op.id) === op
    if (stillQueued) {
      this.setOperationStatus(op, { status: 'failed', nextRetryAt: null })
    } else {
      op.status = 'failed'
    }

    const callbacks = stillQueued ? this.callbacks.get(op.id) : undefined
    const onError = callbacks?.onError
    if (onError) {
      callSafely('[synckit] Error in onError callback:', () => onError(error))
    }

    // Run afterSync hooks (retry engine schedules the retry here and sets nextRetryAt)
    await this.runAfterSync(op, syncResult)

    if (stillQueued) {
      void this.persistQueue()
    }

    this.emit({
      type: 'sync-error',
      timestamp: Date.now(),
      operation: op,
      error,
      willRetry: typeof op.nextRetryAt === 'number',
      attempt: op.attempts,
    })

    return syncResult
  }

  /**
   * Resolve a detected conflict with plugin hooks / the configured strategy.
   * @private
   */
  private async handleConflict(
    op: Operation<TPayload>,
    startTime: number,
    response: unknown
  ): Promise<SyncResult<TResult>> {
    const serverData = extractServerData(response)
    const prior = op.metadata.conflict as ConflictMeta | undefined

    // A resolution was already applied and the server still reports a conflict:
    // give up instead of looping.
    if (prior?.resolution) {
      const error = Object.assign(new Error('Conflict persisted after applying resolution'), {
        status: 409,
        serverData,
      })
      return this.completeFailure(op, startTime, error, true)
    }

    const conflict: ConflictData = {
      operation: op,
      serverData,
      localData: op.payload,
      serverTimestamp: extractServerTimestamp(response, serverData),
      localTimestamp: op.createdAt,
    }

    let resolution: ConflictResolution | undefined
    try {
      for (const plugin of this.getPlugins()) {
        const hook = plugin.hooks?.onConflict
        if (hook) {
          resolution = await hook(conflict)
          if (resolution !== undefined) break
        }
      }

      const resolver = this.getPluginApi<ConflictResolverAPI>('conflict-resolver')
      if (resolution === undefined) {
        const strategy = resolver?.getStrategy() ?? this.options.conflictStrategy
        if (strategy === 'manual') {
          return this.parkConflict(op, startTime, conflict)
        }
        if (!resolver) {
          throw new Error('No conflict resolver registered')
        }
        resolution = await resolver.resolve(conflict)
      }
    } catch (error) {
      return this.completeFailure(op, startTime, toError(error), true)
    }

    if (!this.isValidResolution(resolution)) {
      return this.completeFailure(
        op,
        startTime,
        new Error(`Invalid conflict resolution: ${JSON.stringify(resolution)}`),
        true
      )
    }

    this.emit({
      type: 'conflict',
      timestamp: Date.now(),
      operation: op,
      serverData,
      localData: op.payload,
      resolution,
    })

    return this.applyConflictResolution(
      op,
      startTime,
      resolution as ConflictResolution<TPayload>,
      serverData
    )
  }

  private isValidResolution(resolution: unknown): resolution is ConflictResolution {
    return (
      resolution === 'server' ||
      resolution === 'client' ||
      (resolution !== null && typeof resolution === 'object' && 'merged' in resolution)
    )
  }

  /**
   * Manual strategy: keep the operation (status 'conflict') until resolveConflict().
   * @private
   */
  private parkConflict(
    op: Operation<TPayload>,
    startTime: number,
    conflict: ConflictData
  ): SyncResult<TResult> {
    const now = Date.now()
    op.attempts++
    op.lastAttempt = now
    op.lastError = 'Conflict: waiting for manual resolution'
    op.metadata.conflict = {
      resolution: null,
      serverData: conflict.serverData,
    } satisfies ConflictMeta
    this.setOperationStatus(op, { status: 'conflict', nextRetryAt: null })
    void this.persistQueue()

    this.emit({
      type: 'conflict',
      timestamp: now,
      operation: op,
      serverData: conflict.serverData,
      localData: conflict.localData,
      resolution: null,
    })

    return {
      operationId: op.id,
      success: false,
      result: null,
      error: null,
      duration: now - startTime,
      attempts: op.attempts,
      conflict: true,
      conflictResolution: null,
    }
  }

  /**
   * 'server': accept the server data and finish the operation.
   * 'client' / `{ merged }`: re-send once (the executor sees
   * `operation.metadata.conflict.resolution`), with the merged payload if given.
   * @private
   */
  private async applyConflictResolution(
    op: Operation<TPayload>,
    startTime: number,
    resolution: ConflictResolution<TPayload>,
    serverData: unknown
  ): Promise<SyncResult<TResult>> {
    if (resolution === 'server') {
      if (op.status === 'conflict') {
        // manual resolution: the attempt was already counted when it was parked
        op.attempts--
      }
      return this.completeSuccess(op, startTime, serverData as TResult, 'server')
    }

    const merged = typeof resolution === 'object'
    if (merged) {
      op.payload = resolution.merged
    }
    if (op.status !== 'conflict') {
      op.attempts++
      op.lastAttempt = Date.now()
    }
    op.lastError = null
    op.metadata.conflict = {
      resolution: merged ? 'merged' : 'client',
      serverData,
    } satisfies ConflictMeta
    if (this.getQueueManager().getById(op.id) === op) {
      this.setOperationStatus(op, { status: 'pending', nextRetryAt: null })
      void this.persistQueue()
    }

    return {
      operationId: op.id,
      success: false,
      result: null,
      error: null,
      duration: Date.now() - startTime,
      attempts: op.attempts,
      conflict: true,
      conflictResolution: resolution as ConflictResolution,
    }
  }

  private async runAfterSync(op: Operation<TPayload>, result: SyncResult<TResult>): Promise<void> {
    for (const plugin of this.getPlugins()) {
      const hook = plugin.hooks?.afterSync
      if (hook) {
        try {
          await hook(op, result)
        } catch (error) {
          console.error(`[synckit] Error in afterSync hook of plugin '${plugin.name}':`, error)
        }
      }
    }
  }

  private runHookSafely(pluginName: string, hookName: string, fn: () => unknown): void {
    try {
      const result = fn()
      if (isThenable(result)) {
        Promise.resolve(result).catch((error) => {
          console.error(`[synckit] Error in ${hookName} hook of plugin '${pluginName}':`, error)
        })
      }
    } catch (error) {
      console.error(`[synckit] Error in ${hookName} hook of plugin '${pluginName}':`, error)
    }
  }

  private setOperationStatus(op: Operation<TPayload>, updates: Partial<Operation>): void {
    const queueManager = this.getQueueManager()
    if (queueManager.getById(op.id) === op) {
      queueManager.update(op.id, updates)
    } else {
      Object.assign(op, updates)
      op.updatedAt = Date.now()
    }
  }

  /**
   * Persist the queue. Writes are serialized (a slow write can never overwrite a
   * newer snapshot) and run through plugins' beforePersist hooks. Failures are
   * reported with a 'storage-error' event.
   * @private
   */
  private persistQueue(): Promise<void> {
    if (this.destroyed || !this.storage) {
      return this.persistChain
    }
    const storage = this.storage
    const snapshot = this.getQueueManager()
      .getAll()
      .map((op) => copyOperation(op))
    const hooks = this.collectHooks('beforePersist')

    this.persistChain = this.persistChain
      .then(async () => {
        let stored = snapshot
        for (const hook of hooks) {
          const next: Operation[] = []
          for (const op of stored) {
            next.push(await hook(copyOperation(op)))
          }
          stored = next
        }
        await storage.setAll(stored)
      })
      .catch((error) => {
        const err = toError(error)
        console.error('[synckit] Error persisting queue:', err)
        this.emit({ type: 'storage-error', timestamp: Date.now(), error: err })
      })
    return this.persistChain
  }

  private collectHooks<K extends 'beforePersist' | 'afterLoad'>(
    name: K
  ): NonNullable<PluginHooks[K]>[] {
    const hooks: NonNullable<PluginHooks[K]>[] = []
    for (const plugin of this.getPlugins()) {
      const hook = plugin.hooks?.[name]
      if (hook) hooks.push(hook)
    }
    return hooks
  }

  /**
   * Emit 'status-change' when the queue status differs from the last one emitted.
   * @private
   */
  private emitStatusChange(): void {
    if (this.destroyed || !this.getPlugin('queue-manager')) return
    const status = this.computeStatus()
    const previous = this.lastStatus
    if (
      previous &&
      (Object.keys(status) as (keyof QueueStatus)[]).every((key) => status[key] === previous[key])
    ) {
      return
    }
    this.lastStatus = status
    this.emit({
      type: 'status-change',
      timestamp: Date.now(),
      status,
      previousStatus: previous ?? status,
    })
  }

  private getPlugins(): Plugin[] {
    const plugins: Plugin[] = []
    for (const info of this.pluginRegistry.listPlugins()) {
      const plugin = this.pluginRegistry.getPlugin(info.name)
      if (plugin) plugins.push(plugin)
    }
    return plugins
  }

  /**
   * Resolve the configured storage adapter (built-in plugin or custom adapter).
   * @private
   */
  private resolveStorageAdapter(): StorageAdapter {
    const storage = this.options.storage ?? 'indexeddb'
    if (typeof storage !== 'string') {
      return storage
    }
    const pluginName = STORAGE_PLUGINS[storage]
    if (!pluginName) {
      throw new Error(`Unknown storage type: ${storage}`)
    }
    const plugin = this.getPlugin(pluginName)
    if (!plugin || !plugin.api) {
      throw new Error(`Storage plugin '${pluginName}' not registered`)
    }
    return plugin.api as StorageAdapter
  }

  private getPluginApi<T>(name: string): T | undefined {
    return this.getPlugin(name)?.api as T | undefined
  }

  /**
   * Get queue manager API (required).
   * @private
   */
  private getQueueManager(): QueueManagerAPI {
    const api = this.getPluginApi<QueueManagerAPI>('queue-manager')
    if (!api) {
      throw new Error('Queue manager plugin not registered')
    }
    return api
  }

  /**
   * Ensure kernel is initialized.
   * @private
   */
  private ensureInitialized(): void {
    if (!this.initialized) {
      throw new Error(
        this.destroyed ? 'Kernel has been destroyed' : 'Kernel not initialized. Call init() first.'
      )
    }
  }

  /**
   * Merge options with defaults.
   * @private
   */
  private mergeOptions(
    options: KernelOptions<TPayload, TResult>
  ): KernelOptions<TPayload, TResult> {
    if (typeof options?.executor !== 'function') {
      throw new TypeError('SyncKit requires an `executor` function')
    }
    return {
      ...DEFAULT_OPTIONS,
      ...withoutUndefined(options),
      retry: {
        ...DEFAULT_OPTIONS.retry,
        ...withoutUndefined(options.retry),
      },
    } as KernelOptions<TPayload, TResult>
  }
}
