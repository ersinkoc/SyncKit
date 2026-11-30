import type { Plugin, SyncKit, Operation } from '../../types'

/**
 * Batching options.
 */
export interface BatchingOptions {
  /**
   * Maximum number of operations per batch.
   * @default 10
   */
  maxBatchSize?: number

  /**
   * Time window (ms) to collect operations after a `push()` before the automatic
   * sync starts. 0 syncs immediately.
   * @default 1000
   */
  batchWindow?: number

  /**
   * Only batch operations for the same resource together.
   * @default true
   */
  groupByResource?: boolean

  /**
   * Send a batch in one request. Resolve with one result per operation (in the same
   * order); an `Error` instance marks that operation as failed. If not provided, the
   * operations of a batch are sent one by one with the regular executor.
   */
  batchExecutor?: (operations: Operation[]) => Promise<unknown[]>

  /**
   * Error handling strategy:
   * - 'all-or-nothing': if any operation of a batch fails, all of them fail
   * - 'partial': each operation succeeds or fails on its own
   * @default 'partial'
   */
  errorStrategy?: 'all-or-nothing' | 'partial'
}

/**
 * Batching API exposed to users.
 */
export interface BatchingAPI {
  /**
   * Sync all pending operations now (ignoring the batch window).
   */
  flush(): Promise<void>

  /**
   * Number of pending operations waiting to be sent.
   */
  getPendingBatchCount(): number
}

/**
 * Batching Plugin - groups pending operations into batches.
 * Optional plugin (user must register manually).
 *
 * The kernel asks the plugin to group pending operations (in queue order) and sends
 * each group through `batchExecutor`; retries, conflicts and events work per
 * operation exactly as without batching. 'batch-start' / 'batch-complete' events
 * are emitted for every batch.
 */
export class BatchingPlugin implements Plugin {
  name = 'batching'
  version = '1.0.0'
  type = 'optional' as const

  private kernel?: SyncKit
  private options: Required<Omit<BatchingOptions, 'batchExecutor'>> &
    Pick<BatchingOptions, 'batchExecutor'>
  api!: BatchingAPI

  constructor(options: BatchingOptions = {}) {
    const maxBatchSize = options.maxBatchSize ?? 10
    if (!Number.isInteger(maxBatchSize) || maxBatchSize < 1) {
      throw new RangeError('maxBatchSize must be a positive integer')
    }
    this.options = {
      maxBatchSize,
      batchWindow: Math.max(0, options.batchWindow ?? 1000),
      groupByResource: options.groupByResource ?? true,
      batchExecutor: options.batchExecutor,
      errorStrategy: options.errorStrategy || 'partial',
    }
  }

  install(kernel: SyncKit): void {
    this.kernel = kernel

    // Expose API
    this.api = {
      flush: this.flush.bind(this),
      getPendingBatchCount: this.getPendingBatchCount.bind(this),
    }
  }

  async uninstall(): Promise<void> {
    this.kernel = undefined
  }

  /**
   * Plugin hooks.
   */
  hooks = {
    syncDelay: (): number => this.options.batchWindow,

    groupForSync: (operations: Operation[]): Operation[][] => {
      const groups: Operation[][] = []
      const open = new Map<string, Operation[]>()
      for (const op of operations) {
        const key = this.options.groupByResource ? `r:${op.resource}` : 'all'
        let group = open.get(key)
        if (!group || group.length >= this.options.maxBatchSize) {
          group = []
          open.set(key, group)
          groups.push(group)
        }
        group.push(op)
      }
      return groups
    },

    executeBatch: async (operations: Operation[]): Promise<unknown[] | undefined> => {
      if (!this.options.batchExecutor) {
        return undefined
      }
      const results = await this.options.batchExecutor(operations)
      if (!Array.isArray(results) || results.length !== operations.length) {
        throw new Error(
          `batchExecutor must resolve with ${operations.length} results (got ${
            Array.isArray(results) ? results.length : typeof results
          })`
        )
      }
      if (this.options.errorStrategy === 'all-or-nothing') {
        const failure = results.find((r) => r instanceof Error)
        if (failure) {
          return operations.map(() => failure)
        }
      }
      return results
    },
  }

  /**
   * Sync pending operations now.
   * @private
   */
  private async flush(): Promise<void> {
    if (this.kernel) {
      await this.kernel.sync()
    }
  }

  /**
   * Get pending operation count.
   * @private
   */
  private getPendingBatchCount(): number {
    try {
      return this.kernel ? this.kernel.getStatus().pending : 0
    } catch {
      return 0 // kernel not initialized
    }
  }
}

/**
 * Create batching plugin instance.
 */
export function batchingPlugin(options?: BatchingOptions): BatchingPlugin {
  return new BatchingPlugin(options)
}
