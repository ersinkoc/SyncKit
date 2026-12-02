import type { Plugin, SyncKit, Operation, SyncResult, RetryOptions, Unsubscribe } from '../../types'
import { calculateBackoff } from '../../utils/backoff'

/**
 * Retry Engine API exposed to users.
 */
export interface RetryEngineAPI {
  /** Schedule a retry (delay defaults to the configured backoff). */
  scheduleRetry(operation: Operation, delay?: number): void
  cancelRetry(operationId: string): void
  cancelAllRetries(): void
  getRetryTime(operationId: string): number | null
  getRetryAttempt(operationId: string): number
  /** Whether a failed operation would be retried automatically. */
  shouldRetry(operation: Operation, error: Error): boolean
  /** Change retry options at runtime (merged into the current ones). */
  setOptions(options: Partial<RetryOptions>): void
}

/**
 * Extract an HTTP status code from an error thrown by an executor
 * (`error.status`, `error.statusCode` or `error.response.status`).
 */
export function getErrorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') {
    return undefined
  }
  const candidate = error as {
    status?: unknown
    statusCode?: unknown
    response?: { status?: unknown } | null
  }
  for (const value of [candidate.status, candidate.statusCode, candidate.response?.status]) {
    if (typeof value === 'number' && Number.isInteger(value)) {
      return value
    }
  }
  return undefined
}

/** Client errors that are not worth retrying when only a message is available. */
const NON_RETRYABLE_MESSAGE = /\b(400|401|403|404|422)\b/

/**
 * Whether a failed attempt is worth retrying (ignoring the attempt count): `retryOn`
 * if given, else 5xx, 408 and 429 are retried and other 4xx are not.
 */
export function isRetryableError(error: Error, retryOn?: (error: Error) => boolean): boolean {
  if (retryOn) {
    return retryOn(error)
  }

  // Prefer a structured HTTP status: retry 5xx, 408 and 429; not other 4xx.
  const status = getErrorStatus(error)
  if (status !== undefined) {
    if (status === 408 || status === 429) return true
    return !(status >= 400 && status < 500)
  }

  // Fall back to the message ("HTTP 404"), matching whole numbers only so that
  // e.g. "timed out after 4000ms" is still retried.
  return !NON_RETRYABLE_MESSAGE.test(String(error?.message ?? ''))
}

/**
 * Retry Engine Plugin - automatic retry with backoff strategies.
 * Core plugin (always loaded).
 */
export class RetryEnginePlugin implements Plugin {
  name = 'retry-engine'
  version = '1.0.0'
  type = 'core' as const

  private kernel?: SyncKit
  private retryTimers: Map<string, ReturnType<typeof setTimeout>> = new Map()
  private retryTimes: Map<string, number> = new Map()
  private unsubscribes: Unsubscribe[] = []
  private options: Omit<Required<RetryOptions>, 'retryOn'> & Pick<RetryOptions, 'retryOn'>
  api!: RetryEngineAPI

  constructor(options: Partial<RetryOptions> = {}) {
    this.options = {
      maxAttempts: options.maxAttempts ?? 5,
      backoff: options.backoff ?? 'exponential',
      baseDelay: options.baseDelay ?? 1000,
      maxDelay: options.maxDelay ?? 30000,
      jitter: options.jitter ?? false,
      jitterFactor: options.jitterFactor ?? 0.1,
      retryOn: options.retryOn,
    }
  }

  install(kernel: SyncKit): void {
    this.kernel = kernel

    // A removed or cleared operation must never be retried.
    this.unsubscribes.push(
      kernel.on('remove', (event) => this.cancelRetry(event.operationId)),
      kernel.on('clear', () => this.cancelAllRetries())
    )

    // Expose API
    this.api = {
      scheduleRetry: this.scheduleRetry.bind(this),
      cancelRetry: this.cancelRetry.bind(this),
      cancelAllRetries: this.cancelAllRetries.bind(this),
      getRetryTime: this.getRetryTime.bind(this),
      getRetryAttempt: this.getRetryAttempt.bind(this),
      shouldRetry: this.shouldRetry.bind(this),
      setOptions: this.setOptions.bind(this),
    }
  }

  /**
   * Merge new retry options (undefined values are ignored). Applies to retries
   * scheduled from now on.
   * @private
   */
  private setOptions(options: Partial<RetryOptions>): void {
    for (const [key, value] of Object.entries(options ?? {})) {
      if (value !== undefined) {
        ;(this.options as Record<string, unknown>)[key] = value
      }
    }
  }

  uninstall(): void {
    this.cancelAllRetries()
    this.unsubscribes.forEach((unsub) => unsub())
    this.unsubscribes = []
    this.kernel = undefined
  }

  /**
   * Plugin hooks.
   */
  hooks = {
    /**
     * After sync completes (success or failure).
     * Schedule retry if needed.
     */
    afterSync: (operation: Operation, result: SyncResult) => {
      if (result.success || !result.error) {
        this.cancelRetry(operation.id)
        return
      }
      // Removed (e.g. rolled back) while the request was in flight.
      if (this.kernel && this.kernel.getOperation(operation.id) !== operation) {
        this.cancelRetry(operation.id)
        return
      }
      if (this.shouldRetry(operation, result.error)) {
        this.scheduleRetry(operation)
      } else {
        this.cancelRetry(operation.id)
        operation.nextRetryAt = null
      }
    },
  }

  /**
   * Check if operation should be retried.
   * @private
   */
  private shouldRetry(operation: Operation, error: Error): boolean {
    // Check max attempts
    if (operation.attempts >= this.options.maxAttempts) {
      return false
    }

    return isRetryableError(error, this.options.retryOn)
  }

  /**
   * Schedule a retry for an operation.
   * @private
   */
  private scheduleRetry(operation: Operation, delayOverride?: number): void {
    const failures = Math.max(1, operation.attempts)

    // First retry waits baseDelay, then backs off
    const delay =
      delayOverride ??
      calculateBackoff(
        failures,
        this.options.baseDelay,
        this.options.maxDelay,
        this.options.backoff,
        this.options.jitter,
        this.options.jitterFactor
      )

    // Cancel existing retry if any
    this.cancelRetry(operation.id)

    // Schedule retry
    const retryTime = Date.now() + Math.max(0, delay)
    this.retryTimes.set(operation.id, retryTime)
    operation.nextRetryAt = retryTime

    const timer = setTimeout(
      () => {
        this.retryTimers.delete(operation.id)
        this.retryTimes.delete(operation.id)
        void this.fireRetry(operation.id).catch((error) => {
          console.error(`[synckit] Error retrying operation ${operation.id}:`, error)
        })
      },
      Math.max(0, delay)
    )

    this.retryTimers.set(operation.id, timer)

    // Emit retry event
    if (this.kernel) {
      this.kernel.emit({
        type: 'retry',
        timestamp: Date.now(),
        operation,
        attempt: operation.attempts + 1,
        nextRetryAt: retryTime,
      })
    }
  }

  /**
   * Hand a due retry back to the kernel. The operation is re-queued as 'pending' and
   * goes through the normal (ordered, single-flight) sync loop; while offline or
   * paused it simply waits for the next sync instead of burning attempts.
   * @private
   */
  private async fireRetry(operationId: string): Promise<void> {
    const kernel = this.kernel
    if (!kernel) return

    const op = kernel.getOperation(operationId)
    if (!op || op.status !== 'failed') return

    for (const info of kernel.listPlugins()) {
      const plugin = kernel.getPlugin(info.name)
      if (plugin?.hooks?.beforeRetry) {
        const proceed = await plugin.hooks.beforeRetry(op, op.attempts + 1)
        if (proceed === false) {
          op.nextRetryAt = null
          return
        }
      }
    }

    if (!this.kernel || kernel.getOperation(operationId) !== op || op.status !== 'failed') return
    kernel.requeue(operationId)
    if (kernel.isOnline() && !kernel.isPaused()) {
      await kernel.sync()
    }
  }

  /**
   * Cancel retry for an operation.
   * @private
   */
  private cancelRetry(operationId: string): void {
    const timer = this.retryTimers.get(operationId)
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    this.retryTimers.delete(operationId)
    this.retryTimes.delete(operationId)
  }

  /**
   * Cancel all pending retries.
   * @private
   */
  private cancelAllRetries(): void {
    this.retryTimers.forEach((timer) => clearTimeout(timer))
    this.retryTimers.clear()
    this.retryTimes.clear()
  }

  /**
   * Get scheduled retry time for an operation.
   * @private
   */
  private getRetryTime(operationId: string): number | null {
    return this.retryTimes.get(operationId) ?? null
  }

  /**
   * Get retry attempt number for an operation.
   * @private
   */
  private getRetryAttempt(operationId: string): number {
    return this.kernel?.getOperation(operationId)?.attempts ?? 0
  }
}

/**
 * Create retry engine plugin instance.
 */
export function retryEngine(options?: Partial<RetryOptions>): RetryEnginePlugin {
  return new RetryEnginePlugin(options)
}
