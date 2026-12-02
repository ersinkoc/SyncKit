import type { Plugin, SyncKit, StorageAdapter, Operation } from '../../types'

/**
 * IndexedDB storage options.
 */
export interface IndexedDBStorageOptions {
  dbName?: string
  storeName?: string
  version?: number
}

/**
 * IndexedDB Storage Plugin - persists queue to IndexedDB.
 * Core plugin (always loaded when using 'indexeddb' storage).
 */
export class IndexedDBStoragePlugin implements Plugin, StorageAdapter {
  name = 'storage-indexeddb'
  version = '1.0.0'
  type = 'core' as const

  private db: IDBDatabase | null = null
  private opening: Promise<void> | null = null
  private dbName: string
  private storeName: string
  private dbVersion: number
  api!: StorageAdapter

  constructor(options: IndexedDBStorageOptions = {}) {
    this.dbName = options.dbName || 'synckit'
    this.storeName = options.storeName || 'operations'
    this.dbVersion = options.version || 1
  }

  install(_kernel: SyncKit): void {
    // Expose self as API (implements StorageAdapter)
    this.api = this
  }

  async uninstall(): Promise<void> {
    await this.close()
  }

  /**
   * Initialize IndexedDB. Concurrent calls share one open request.
   */
  async init(): Promise<void> {
    if (this.db) {
      return // Already initialized
    }
    if (!this.opening) {
      this.opening = this.open().finally(() => {
        this.opening = null
      })
    }
    return this.opening
  }

  private open(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined' || indexedDB === null) {
        reject(
          new Error(
            "IndexedDB is not available in this environment. Use storage: 'localstorage', 'memory' or a custom adapter."
          )
        )
        return
      }

      try {
        const request = indexedDB.open(this.dbName, this.dbVersion)

        request.onerror = () => {
          reject(new Error(`Failed to open IndexedDB: ${request.error?.message}`))
        }

        request.onsuccess = () => {
          const db = request.result
          // Let other tabs upgrade the database instead of blocking them forever.
          db.onversionchange = () => {
            db.close()
            if (this.db === db) {
              this.db = null
            }
          }
          this.db = db
          resolve()
        }

        request.onupgradeneeded = () => {
          const db = request.result

          // Create object store if it doesn't exist
          if (!db.objectStoreNames.contains(this.storeName)) {
            const store = db.createObjectStore(this.storeName, {
              keyPath: 'id',
            })

            // Create indexes for efficient queries
            store.createIndex('status', 'status', { unique: false })
            store.createIndex('priority', 'priority', { unique: false })
            store.createIndex('createdAt', 'createdAt', { unique: false })
            store.createIndex('resource', 'resource', { unique: false })
            store.createIndex('batchId', 'batchId', { unique: false })
          }
        }
      } catch (error) {
        // Safari private mode throws SecurityError
        if ((error as Error).name === 'SecurityError') {
          reject(
            new Error(
              'IndexedDB not available (private browsing mode?). Use localStorage fallback.'
            )
          )
        } else {
          reject(error)
        }
      }
    })
  }

  private getDb(): IDBDatabase {
    if (!this.db) {
      throw new Error('IndexedDB not initialized')
    }
    return this.db
  }

  /**
   * Run a request in its own transaction. Read requests resolve with the request
   * result; write requests resolve only once the transaction has committed.
   */
  private run<T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore) => IDBRequest<T> | void
  ): Promise<T | undefined> {
    const db = this.getDb()
    return new Promise((resolve, reject) => {
      let result: T | undefined
      let settled = false
      const fail = (error: unknown) => {
        if (!settled) {
          settled = true
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      }

      let transaction: IDBTransaction
      try {
        transaction = db.transaction(this.storeName, mode)
      } catch (error) {
        fail(error)
        return
      }

      transaction.oncomplete = () => {
        if (!settled) {
          settled = true
          resolve(result)
        }
      }
      transaction.onerror = () =>
        fail(transaction.error ?? new Error('IndexedDB transaction failed'))
      transaction.onabort = () =>
        fail(transaction.error ?? new Error('IndexedDB transaction aborted'))

      try {
        const request = action(transaction.objectStore(this.storeName))
        if (request) {
          request.onsuccess = () => {
            result = request.result
          }
        }
      } catch (error) {
        // e.g. DataCloneError for values that cannot be stored
        try {
          transaction.abort()
        } catch {
          // already finished
        }
        fail(error)
      }
    })
  }

  /**
   * Get operation by ID.
   */
  async get(key: string): Promise<Operation | undefined> {
    return this.run<Operation>('readonly', (store) => store.get(key))
  }

  /**
   * Get all operations.
   */
  async getAll(): Promise<Operation[]> {
    return (await this.run<Operation[]>('readonly', (store) => store.getAll())) ?? []
  }

  /**
   * Save single operation.
   */
  async set(_key: string, value: Operation): Promise<void> {
    await this.run('readwrite', (store) => {
      store.put(value)
    })
  }

  /**
   * Save all operations (replace entire queue) atomically.
   */
  async setAll(operations: Operation[]): Promise<void> {
    await this.run('readwrite', (store) => {
      store.clear()
      for (const op of operations) {
        store.put(op)
      }
    })
  }

  /**
   * Remove operation by ID.
   */
  async remove(key: string): Promise<void> {
    await this.run('readwrite', (store) => {
      store.delete(key)
    })
  }

  /**
   * Clear all operations.
   */
  async clear(): Promise<void> {
    await this.run('readwrite', (store) => {
      store.clear()
    })
  }

  /**
   * Get count of operations.
   */
  async count(): Promise<number> {
    return (await this.run<number>('readonly', (store) => store.count())) ?? 0
  }

  /**
   * Close database connection.
   */
  async close(): Promise<void> {
    if (this.opening) {
      await this.opening.catch(() => undefined)
    }
    if (this.db) {
      this.db.close()
      this.db = null
    }
  }
}

/**
 * Create IndexedDB storage plugin instance.
 */
export function indexedDBStorage(options?: IndexedDBStorageOptions): IndexedDBStoragePlugin {
  return new IndexedDBStoragePlugin(options)
}
