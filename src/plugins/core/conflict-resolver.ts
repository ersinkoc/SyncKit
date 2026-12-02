import type {
  Plugin,
  SyncKit,
  Operation,
  ConflictStrategy,
  ConflictData,
  ConflictResolution,
  ConflictHandler,
} from '../../types'
import { getErrorStatus } from './retry-engine'

/**
 * Conflict Resolver API exposed to users.
 */
export interface ConflictResolverAPI {
  /** Whether an executor result or thrown error signals a conflict. */
  detect(operation: Operation, serverResponse: unknown): boolean
  resolve(conflict: ConflictData): Promise<ConflictResolution>
  setStrategy(strategy: ConflictStrategy): void
  getStrategy(): ConflictStrategy
  /** Replace the handler used by the 'custom' strategy. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- handler is generic over payload/result
  setCustomResolver(handler: ConflictHandler<any, any> | undefined): void
  /**
   * Resolve a conflict that is waiting for a manual decision.
   * @returns true if a pending conflict was resolved
   */
  resolveConflict(operationId: string, resolution: ConflictResolution): boolean
}

/**
 * Conflict Resolver options.
 */
export interface ConflictResolverOptions {
  strategy?: ConflictStrategy
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- handler is generic over payload/result
  customResolver?: ConflictHandler<any, any>
  detectConflict?: (operation: Operation, response: unknown) => boolean
}

type Indexable = Record<string, unknown>

function asRecord(value: unknown): Indexable | undefined {
  return value !== null && typeof value === 'object' ? (value as Indexable) : undefined
}

/**
 * Extract the server's version of the data from a conflict response or error
 * (`serverData`, `data` or `body`; a plain response object is used as-is).
 */
export function extractServerData(response: unknown): unknown {
  const record = asRecord(response)
  if (!record) return response
  for (const key of ['serverData', 'data', 'body']) {
    if (key in record && record[key] !== undefined) return record[key]
  }
  return response instanceof Error ? undefined : response
}

function toTimestamp(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value)
    return Number.isNaN(parsed) ? undefined : parsed
  }
  return undefined
}

/**
 * Extract the server-side modification time (`serverTimestamp` on the response, or
 * `updatedAt` / `updated_at` / `modifiedAt` / `timestamp` on the server data).
 * Returns NaN when unknown.
 */
export function extractServerTimestamp(response: unknown, serverData: unknown): number {
  const direct = toTimestamp(asRecord(response)?.serverTimestamp)
  if (direct !== undefined) return direct
  const data = asRecord(serverData)
  if (data) {
    for (const key of ['updatedAt', 'updated_at', 'modifiedAt', 'timestamp']) {
      const ts = toTimestamp(data[key])
      if (ts !== undefined) return ts
    }
  }
  return Number.NaN
}

/**
 * Conflict Resolver Plugin - detects and resolves conflicts.
 * Core plugin (always loaded).
 *
 * The kernel asks `detect()` about every executor outcome. A conflict is an executor
 * error or result with HTTP status 409 (`status`, `statusCode` or `response.status`),
 * or a result whose `version` / `etag` differs from `operation.metadata.version` /
 * `operation.metadata.etag`.
 */
export class ConflictResolverPlugin implements Plugin {
  name = 'conflict-resolver'
  version = '1.0.0'
  type = 'core' as const

  private kernel?: SyncKit
  private strategy: ConflictStrategy
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- handler is generic over payload/result
  private customResolver?: ConflictHandler<any, any>
  private customDetector?: (operation: Operation, response: unknown) => boolean
  private pendingResolutions: Map<string, (resolution: ConflictResolution) => void> = new Map()
  api!: ConflictResolverAPI

  constructor(options: ConflictResolverOptions = {}) {
    this.strategy = options.strategy || (options.customResolver ? 'custom' : 'last-write-wins')
    this.customResolver = options.customResolver
    this.customDetector = options.detectConflict
  }

  install(kernel: SyncKit): void {
    this.kernel = kernel

    // Expose API
    this.api = {
      detect: this.detect.bind(this),
      resolve: this.resolve.bind(this),
      setStrategy: this.setStrategy.bind(this),
      getStrategy: () => this.strategy,
      setCustomResolver: (handler) => {
        this.customResolver = handler
      },
      resolveConflict: this.resolveConflict.bind(this),
    }
  }

  uninstall(): void {
    this.pendingResolutions.clear()
    this.kernel = undefined
  }

  /**
   * Detect if response indicates a conflict.
   */
  private detect(operation: Operation, serverResponse: unknown): boolean {
    // Custom detector
    if (this.customDetector) {
      return this.customDetector(operation, serverResponse)
    }

    // HTTP 409
    if (getErrorStatus(serverResponse) === 409) {
      return true
    }

    const response = asRecord(serverResponse)
    if (!response || serverResponse instanceof Error) {
      return false
    }

    // Check version mismatch
    if (response.version !== undefined && operation.metadata?.version !== undefined) {
      if (response.version !== operation.metadata.version) {
        return true
      }
    }

    // Check ETag mismatch
    if (response.etag !== undefined && operation.metadata?.etag !== undefined) {
      if (response.etag !== operation.metadata.etag) {
        return true
      }
    }

    return false
  }

  /**
   * Resolve a conflict using the configured strategy.
   */
  private async resolve(conflict: ConflictData): Promise<ConflictResolution> {
    switch (this.strategy) {
      case 'last-write-wins':
        return this.lastWriteWins(conflict)

      case 'server-wins':
        return 'server'

      case 'client-wins':
        return 'client'

      case 'manual':
        return this.waitForManualResolution(conflict)

      case 'custom':
        if (this.customResolver) {
          return await this.customResolver(conflict)
        }
        throw new Error('Custom resolver not provided')

      default:
        // Safe default
        return 'server'
    }
  }

  /**
   * Last-write-wins strategy - compare timestamps. When the server timestamp is
   * unknown the server wins (never silently overwrite data we cannot date).
   * @private
   */
  private lastWriteWins(conflict: ConflictData): ConflictResolution {
    if (!Number.isFinite(conflict.serverTimestamp) || !Number.isFinite(conflict.localTimestamp)) {
      return 'server'
    }
    return conflict.localTimestamp > conflict.serverTimestamp ? 'client' : 'server'
  }

  /**
   * Wait for manual resolution from user (standalone use of `api.resolve`).
   * @private
   */
  private async waitForManualResolution(conflict: ConflictData): Promise<ConflictResolution> {
    return new Promise((resolve) => {
      this.pendingResolutions.set(conflict.operation.id, resolve)
    })
  }

  /**
   * Manually resolve a conflict (called by UI or user code).
   */
  private resolveConflict(operationId: string, resolution: ConflictResolution): boolean {
    let handled = false
    const resolve = this.pendingResolutions.get(operationId)
    if (resolve) {
      this.pendingResolutions.delete(operationId)
      resolve(resolution)
      handled = true
    }
    if (this.kernel && typeof this.kernel.resolveConflict === 'function') {
      handled = this.kernel.resolveConflict(operationId, resolution) || handled
    }
    return handled
  }

  /**
   * Set conflict resolution strategy.
   * @private
   */
  private setStrategy(strategy: ConflictStrategy): void {
    this.strategy = strategy
  }
}

/**
 * Create conflict resolver plugin instance.
 */
export function conflictResolver(options?: ConflictResolverOptions): ConflictResolverPlugin {
  return new ConflictResolverPlugin(options)
}
