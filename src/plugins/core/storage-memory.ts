import type { Plugin, SyncKit, StorageAdapter, Operation } from '../../types'

/**
 * In-memory storage plugin. Nothing survives a reload; useful for SSR, tests and
 * environments without IndexedDB or localStorage.
 */
export class MemoryStoragePlugin implements Plugin, StorageAdapter {
  name = 'storage-memory'
  version = '1.0.0'
  type = 'core' as const

  private operations: Map<string, Operation> = new Map()
  api!: StorageAdapter

  install(_kernel: SyncKit): void {
    this.api = this
  }

  uninstall(): void {
    // Keep data: a re-created kernel sharing this adapter can reload it.
  }

  async init(): Promise<void> {}

  async get(key: string): Promise<Operation | undefined> {
    const op = this.operations.get(key)
    return op ? clone(op) : undefined
  }

  async getAll(): Promise<Operation[]> {
    return Array.from(this.operations.values(), clone)
  }

  async set(_key: string, value: Operation): Promise<void> {
    this.operations.set(value.id, clone(value))
  }

  async setAll(operations: Operation[]): Promise<void> {
    this.operations = new Map(operations.map((op) => [op.id, clone(op)]))
  }

  async remove(key: string): Promise<void> {
    this.operations.delete(key)
  }

  async clear(): Promise<void> {
    this.operations.clear()
  }

  async count(): Promise<number> {
    return this.operations.size
  }

  async close(): Promise<void> {}
}

function clone(op: Operation): Operation {
  return typeof structuredClone === 'function'
    ? structuredClone(op)
    : { ...op, metadata: { ...op.metadata } }
}

/**
 * Create an in-memory storage adapter.
 */
export function memoryStorage(): MemoryStoragePlugin {
  return new MemoryStoragePlugin()
}
