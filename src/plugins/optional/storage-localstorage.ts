import type { Plugin, SyncKit, StorageAdapter, Operation } from '../../types'

/**
 * LocalStorage storage options.
 */
export interface LocalStorageOptions {
  storageKey?: string
}

function getLocalStorage(): Storage {
  let storage: Storage | undefined
  try {
    storage = typeof localStorage !== 'undefined' ? localStorage : undefined
  } catch {
    // Accessing localStorage throws when storage is blocked (e.g. sandboxed iframes)
    storage = undefined
  }
  if (!storage) {
    throw new Error(
      "localStorage is not available in this environment. Use storage: 'memory' or a custom adapter."
    )
  }
  return storage
}

/**
 * LocalStorage Storage Plugin - persists queue to localStorage.
 * Optional plugin (user must register manually).
 */
export class LocalStoragePlugin implements Plugin, StorageAdapter {
  name = 'storage-localstorage'
  version = '1.0.0'
  type = 'optional' as const

  private storageKey: string
  api!: StorageAdapter

  constructor(options: LocalStorageOptions = {}) {
    this.storageKey = options.storageKey || 'synckit:operations'
  }

  install(_kernel: SyncKit): void {
    // Expose self as API (implements StorageAdapter)
    this.api = this
  }

  async uninstall(): Promise<void> {
    // No cleanup needed
  }

  /**
   * Initialize: fails fast when localStorage is unavailable.
   */
  async init(): Promise<void> {
    getLocalStorage()
  }

  /**
   * Get operation by ID.
   */
  async get(key: string): Promise<Operation | undefined> {
    const operations = await this.getAll()
    return operations.find((op) => op.id === key)
  }

  /**
   * Get all operations.
   */
  async getAll(): Promise<Operation[]> {
    const data = getLocalStorage().getItem(this.storageKey)
    if (!data) {
      return []
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch (error) {
      // Do not silently drop (and later overwrite) the stored queue
      throw new Error(
        `Stored queue under '${this.storageKey}' is not valid JSON: ${(error as Error).message}`,
        { cause: error }
      )
    }
    return Array.isArray(parsed) ? (parsed as Operation[]) : []
  }

  /**
   * Save single operation.
   */
  async set(_key: string, value: Operation): Promise<void> {
    const operations = await this.getAll()
    const index = operations.findIndex((op) => op.id === value.id)

    if (index >= 0) {
      operations[index] = value
    } else {
      operations.push(value)
    }

    await this.setAll(operations)
  }

  /**
   * Save all operations (replace entire queue).
   */
  async setAll(operations: Operation[]): Promise<void> {
    try {
      const data = JSON.stringify(operations)
      getLocalStorage().setItem(this.storageKey, data)
    } catch (error) {
      // Handle quota exceeded error
      if ((error as Error)?.name === 'QuotaExceededError') {
        throw new Error(
          'localStorage quota exceeded. Consider using IndexedDB or clearing old operations.',
          { cause: error }
        )
      }
      throw error
    }
  }

  /**
   * Remove operation by ID.
   */
  async remove(key: string): Promise<void> {
    const operations = await this.getAll()
    const filtered = operations.filter((op) => op.id !== key)
    await this.setAll(filtered)
  }

  /**
   * Clear all operations.
   */
  async clear(): Promise<void> {
    getLocalStorage().removeItem(this.storageKey)
  }

  /**
   * Get count of operations.
   */
  async count(): Promise<number> {
    const operations = await this.getAll()
    return operations.length
  }

  /**
   * Close (no-op for localStorage).
   */
  async close(): Promise<void> {
    // No cleanup needed for localStorage
  }
}

/**
 * Create localStorage storage plugin instance.
 */
export function localStoragePlugin(options?: LocalStorageOptions): LocalStoragePlugin {
  return new LocalStoragePlugin(options)
}
