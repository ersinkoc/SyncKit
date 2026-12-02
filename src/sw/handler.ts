import { isRetryableError } from '../plugins/core/retry-engine'

/**
 * Service Worker Event Handlers.
 * Provides utilities for handling sync events in service workers.
 *
 * These helpers only use structural types, so they compile with the DOM library
 * and run inside a ServiceWorkerGlobalScope.
 */

/**
 * Message types for communication between main thread and service worker.
 */
export type SWMessage =
  | { type: 'SKIP_WAITING' }
  | { type: 'CLAIM_CLIENTS' }
  | { type: 'SYNC_NOW'; payload?: unknown }
  | { type: 'SYNC_COMPLETE'; success: boolean; result?: unknown; operationIds?: string[] }
  | { type: 'SYNC_ERROR'; error: string }
  | { type: 'GET_QUEUE' }
  | { type: 'QUEUE_RESPONSE'; operations: unknown[] }

/**
 * Minimal ExtendableEvent shape (service worker events).
 */
export interface ExtendableEventLike extends Event {
  waitUntil(promise: Promise<unknown>): void
}

/**
 * Sync event interface (Background Sync API).
 */
export interface SyncEvent extends ExtendableEventLike {
  tag: string
  lastChance: boolean
}

/**
 * Periodic sync event interface (Periodic Background Sync API).
 */
export interface PeriodicSyncEvent extends ExtendableEventLike {
  tag: string
}

/**
 * Message event received by a service worker.
 */
export interface ExtendableMessageEventLike extends ExtendableEventLike {
  data: unknown
}

/**
 * Sync event handler function.
 */
export type SyncEventHandler = (event: SyncEvent) => Promise<void> | void

/**
 * Periodic sync event handler function.
 */
export type PeriodicSyncEventHandler = (event: PeriodicSyncEvent) => Promise<void> | void

/**
 * Message event handler function.
 */
export type MessageEventHandler = (event: ExtendableMessageEventLike) => Promise<void> | void

interface WindowClientLike {
  id: string
  postMessage(message: unknown): void
}

interface ServiceWorkerScopeLike {
  addEventListener(type: string, listener: (event: Event) => void): void
  skipWaiting(): Promise<void>
  clients: {
    claim(): Promise<void>
    matchAll(options?: {
      includeUncontrolled?: boolean
      type?: string
    }): Promise<WindowClientLike[]>
    get(id: string): Promise<WindowClientLike | undefined>
  }
}

function getScope(): ServiceWorkerScopeLike {
  return self as unknown as ServiceWorkerScopeLike
}

/**
 * Service worker handler options.
 */
export interface SWHandlerOptions {
  /**
   * Tag prefix for sync events.
   * @default 'synckit-sync'
   */
  tagPrefix?: string

  /**
   * Custom sync handler.
   * Called when a sync event is triggered. If it rejects, the browser schedules
   * another attempt (unless `event.lastChance`).
   */
  onSync?: SyncEventHandler

  /**
   * Custom periodic sync handler.
   * Called when a periodic sync event is triggered.
   */
  onPeriodicSync?: PeriodicSyncEventHandler

  /**
   * Custom message handler.
   * Called when a message is received from the main thread.
   */
  onMessage?: MessageEventHandler

  /**
   * Enable logging.
   * @default false
   */
  enableLogging?: boolean
}

/**
 * Set up service worker event handlers.
 * Call this in your service worker file.
 */
export function setupSWHandlers(options: SWHandlerOptions = {}): void {
  const {
    tagPrefix = 'synckit-sync',
    onSync,
    onPeriodicSync,
    onMessage,
    enableLogging = false,
  } = options
  const scope = getScope()

  const log = (...args: unknown[]) => {
    if (enableLogging) {
      console.log('[SyncKit SW]', ...args)
    }
  }

  // Handle sync events
  scope.addEventListener('sync', (event: Event) => {
    const syncEvent = event as SyncEvent
    log('Sync event triggered:', syncEvent.tag)

    // Only handle our sync events
    if (!syncEvent.tag.startsWith(tagPrefix)) {
      return
    }

    if (onSync) {
      // A rejection tells the browser the sync failed so it retries later.
      syncEvent.waitUntil(
        Promise.resolve()
          .then(() => onSync(syncEvent))
          .catch((error) => {
            console.error('[SyncKit SW] Sync handler error:', error)
            throw error
          })
      )
    }
  })

  // Handle periodic sync events
  scope.addEventListener('periodicsync', (event: Event) => {
    const periodicSyncEvent = event as PeriodicSyncEvent
    log('Periodic sync event triggered:', periodicSyncEvent.tag)

    // Only handle our sync events
    if (!periodicSyncEvent.tag.startsWith(tagPrefix)) {
      return
    }

    if (onPeriodicSync) {
      periodicSyncEvent.waitUntil(
        Promise.resolve()
          .then(() => onPeriodicSync(periodicSyncEvent))
          .catch((error) => {
            console.error('[SyncKit SW] Periodic sync handler error:', error)
          })
      )
    }
  })

  // Handle messages from main thread
  scope.addEventListener('message', (event: Event) => {
    const messageEvent = event as ExtendableMessageEventLike
    const message = messageEvent.data as SWMessage | null | undefined
    log('Message received:', message?.type)

    // Handle built-in messages
    if (message?.type === 'SKIP_WAITING') {
      void scope.skipWaiting()
      return
    }

    if (message?.type === 'CLAIM_CLIENTS') {
      messageEvent.waitUntil(
        scope.clients.claim().catch((error: unknown) => {
          console.error('[SyncKit SW] Claim clients error:', error)
        })
      )
      return
    }

    // Handle custom messages
    if (onMessage) {
      messageEvent.waitUntil(
        Promise.resolve()
          .then(() => onMessage(messageEvent))
          .catch((error) => {
            console.error('[SyncKit SW] Message handler error:', error)
          })
      )
    }
  })
}

/**
 * Send a message to all clients.
 */
export async function messageAllClients(message: SWMessage): Promise<void> {
  const clients = await getScope().clients.matchAll({
    includeUncontrolled: true,
    type: 'window',
  })

  for (const client of clients) {
    client.postMessage(message)
  }
}

/**
 * Send a message to a specific client.
 */
export async function messageClient(clientId: string, message: SWMessage): Promise<void> {
  const client = await getScope().clients.get(clientId)

  if (client) {
    client.postMessage(message)
  }
}

/**
 * Options for the default sync handler.
 */
export interface DefaultSyncHandlerOptions {
  /**
   * IndexedDB database name. `createSyncKit({ name })` stores its queue in
   * `synckit-<name>`.
   * @default 'synckit'
   */
  dbName?: string
  /**
   * Object store name.
   * @default 'operations'
   */
  storeName?: string
  /**
   * IndexedDB version, as passed to `indexedDBStorage({ version })`. By default the
   * database is opened at its current version.
   */
  version?: number
  /**
   * Total attempts per operation, as `retry.maxAttempts` on the page. An operation
   * that has used them up (or failed with a non-retryable error) stays `'failed'`
   * without a scheduled retry, exactly as the page's retry engine leaves it.
   * @default 5
   */
  maxAttempts?: number
  /** Custom retry condition, as `retry.retryOn` on the page. */
  retryOn?: (error: Error) => boolean
  /**
   * When a page is open, ask it to sync (it owns the in-memory queue) instead of
   * sending the operations from the service worker. Prevents duplicate submissions.
   * @default true
   */
  deferToOpenClients?: boolean
}

interface StoredOperation {
  id: string
  status?: string
  priority?: string
  seq?: number
  createdAt?: number
  attempts?: number
  nextRetryAt?: number | null
  lastError?: string | null
  lastAttempt?: number | null
}

const PRIORITY_RANK: Record<string, number> = { critical: 0, high: 1, normal: 2, low: 3 }

/**
 * Create a sync handler that sends the queued operations stored by the IndexedDB
 * storage plugin. `executor` receives the operations in queue order and resolves
 * with one result per operation; an `Error` result keeps that operation queued.
 * Note: payloads persisted through the encryption/compression plugins are stored
 * in encoded form.
 */
export function createDefaultSyncHandler(
  executor: (operations: unknown[]) => Promise<unknown[]>,
  options: DefaultSyncHandlerOptions = {}
): SyncEventHandler {
  return async (event: SyncEvent) => {
    try {
      const result = await processSyncQueue(executor, options)
      await messageAllClients({
        type: 'SYNC_COMPLETE',
        success: true,
        result: result.results,
        operationIds: result.synced,
      })
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      console.error('[SyncKit SW] Sync failed:', errorMessage)

      await messageAllClients({
        type: 'SYNC_ERROR',
        error: errorMessage,
      }).catch(() => undefined)

      // Rethrow so the browser retries the sync later; give up on the last chance.
      if (!event.lastChance) {
        throw error
      }
    }
  }
}

/**
 * Result of {@link processSyncQueue}.
 */
export interface ProcessSyncQueueResult {
  /** Whether an open page was asked to sync instead. */
  deferred: boolean
  /** IDs of operations that were sent successfully and removed. */
  synced: string[]
  /** IDs of operations that failed and were kept. */
  failed: string[]
  /** Raw executor results. */
  results: unknown[]
}

/**
 * Send the queued operations stored in IndexedDB (service worker side).
 */
export async function processSyncQueue(
  executor: (operations: unknown[]) => Promise<unknown[]>,
  options: DefaultSyncHandlerOptions = {}
): Promise<ProcessSyncQueueResult> {
  const {
    dbName = 'synckit',
    storeName = 'operations',
    deferToOpenClients = true,
    version,
    maxAttempts = 5,
    retryOn,
  } = options

  if (deferToOpenClients) {
    const clients = await getScope().clients.matchAll({ includeUncontrolled: true, type: 'window' })
    if (clients.length > 0) {
      for (const client of clients) {
        client.postMessage({ type: 'SYNC_NOW' } satisfies SWMessage)
      }
      return { deferred: true, synced: [], failed: [], results: [] }
    }
  }

  const db = await openDatabase(dbName, storeName, version)
  try {
    const operations = (await getOperationsFromDB(db, storeName)).filter(
      (op) =>
        op.status === 'pending' ||
        op.status === 'syncing' ||
        (op.status === 'failed' && typeof op.nextRetryAt === 'number')
    )
    operations.sort(
      (a, b) =>
        (PRIORITY_RANK[a.priority ?? 'normal'] ?? 2) -
          (PRIORITY_RANK[b.priority ?? 'normal'] ?? 2) ||
        (a.seq ?? Number.POSITIVE_INFINITY) - (b.seq ?? Number.POSITIVE_INFINITY) ||
        (a.createdAt ?? 0) - (b.createdAt ?? 0)
    )

    if (operations.length === 0) {
      return { deferred: false, synced: [], failed: [], results: [] }
    }

    const results = await executor(operations)
    if (!Array.isArray(results) || results.length !== operations.length) {
      throw new Error(`Executor must resolve with ${operations.length} results`)
    }

    const synced: StoredOperation[] = []
    const failed: StoredOperation[] = []
    operations.forEach((op, i) => (results[i] instanceof Error ? failed : synced).push(op))

    await updateOperationsInDB(
      db,
      storeName,
      synced,
      failed,
      results,
      operations,
      (op, error) => (op.attempts ?? 0) + 1 < maxAttempts && isRetryableError(error, retryOn)
    )
    return {
      deferred: false,
      synced: synced.map((op) => op.id),
      failed: failed.map((op) => op.id),
      results,
    }
  } finally {
    db.close()
  }
}

/**
 * Helper: Open IndexedDB database (same schema as the IndexedDB storage plugin).
 * @private
 */
async function openDatabase(
  dbName: string,
  storeName: string,
  version: number | undefined
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = version === undefined ? indexedDB.open(dbName) : indexedDB.open(dbName, version)

    request.onerror = () => {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the IndexedDB error as reported (DOMException or null)
      reject(request.error)
    }

    request.onsuccess = () => {
      resolve(request.result)
    }

    request.onupgradeneeded = () => {
      const db = request.result

      if (!db.objectStoreNames.contains(storeName)) {
        const store = db.createObjectStore(storeName, { keyPath: 'id' })
        store.createIndex('status', 'status', { unique: false })
        store.createIndex('priority', 'priority', { unique: false })
        store.createIndex('createdAt', 'createdAt', { unique: false })
        store.createIndex('resource', 'resource', { unique: false })
        store.createIndex('batchId', 'batchId', { unique: false })
      }
    }
  })
}

/**
 * Helper: Get all operations from IndexedDB.
 * @private
 */
async function getOperationsFromDB(db: IDBDatabase, storeName: string): Promise<StoredOperation[]> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readonly')
    const request = transaction.objectStore(storeName).getAll()

    request.onerror = () => {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the IndexedDB error as reported (DOMException or null)
      reject(request.error)
    }

    request.onsuccess = () => {
      resolve((request.result || []) as StoredOperation[])
    }
  })
}

/**
 * Helper: Delete synced operations and record failures.
 * @private
 */
async function updateOperationsInDB(
  db: IDBDatabase,
  storeName: string,
  synced: StoredOperation[],
  failed: StoredOperation[],
  results: unknown[],
  operations: StoredOperation[],
  willRetry: (op: StoredOperation, error: Error) => boolean
): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite')
    const store = transaction.objectStore(storeName)
    const now = Date.now()

    for (const op of synced) {
      store.delete(op.id)
    }
    for (const op of failed) {
      const error = results[operations.indexOf(op)] as Error
      store.put({
        ...op,
        status: 'failed',
        attempts: (op.attempts ?? 0) + 1,
        lastAttempt: now,
        lastError: error.message,
        // null: given up (the page shows it as failed and does not retry it either)
        nextRetryAt: willRetry(op, error) ? now : null,
        updatedAt: now,
      })
    }

    transaction.onerror = () => {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the IndexedDB error as reported (DOMException or null)
      reject(transaction.error)
    }

    transaction.onabort = () => {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the IndexedDB error as reported (DOMException or null)
      reject(transaction.error)
    }

    transaction.oncomplete = () => {
      resolve()
    }
  })
}
