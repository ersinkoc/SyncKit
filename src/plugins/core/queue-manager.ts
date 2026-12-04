import type { Plugin, SyncKit, Operation, OperationStatus, Priority } from '../../types'
import { PriorityQueue } from '../../utils/priority-queue'

/**
 * Queue Manager API exposed to users.
 */
export interface QueueManagerAPI {
  enqueue(operation: Operation): void
  dequeue(): Operation | undefined
  peek(): Operation | undefined
  remove(id: string): boolean
  update(id: string, updates: Partial<Operation>): boolean
  clear(): void
  /** All operations in sync order (priority, then FIFO). */
  getAll(): Operation[]
  getById(id: string): Operation | undefined
  getByStatus(status: OperationStatus): Operation[]
  getByPriority(priority: Priority): Operation[]
  getByResource(resource: string): Operation[]
  getBatch(batchId: string): Operation[]
  find(predicate: (op: Operation) => boolean): Operation[]
  count(): number
  countByStatus(): Record<OperationStatus, number>
}

const PRIORITY_RANK: Record<Priority, number> = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
}

/** Own keys only: `'toString' in PRIORITY_RANK` would accept inherited names. */
const isPriority = (priority: unknown): priority is Priority =>
  typeof priority === 'string' && Object.prototype.hasOwnProperty.call(PRIORITY_RANK, priority)

/**
 * Queue Manager Plugin - manages the operation queue with priority support.
 * Core plugin (always loaded).
 */
export class QueueManagerPlugin implements Plugin {
  name = 'queue-manager'
  version = '1.0.0'
  type = 'core' as const

  private queue: PriorityQueue<Operation>
  private operationsMap: Map<string, Operation>
  private order: Map<string, number> = new Map()
  private counter = 0
  private kernel?: SyncKit
  api!: QueueManagerAPI

  constructor() {
    this.queue = new PriorityQueue<Operation>()
    this.operationsMap = new Map()
  }

  install(kernel: SyncKit): void {
    this.kernel = kernel

    // Expose API
    this.api = {
      enqueue: this.enqueue.bind(this),
      dequeue: this.dequeue.bind(this),
      peek: this.peek.bind(this),
      remove: this.remove.bind(this),
      update: this.update.bind(this),
      clear: this.clear.bind(this),
      getAll: this.getAll.bind(this),
      getById: (id: string) => this.operationsMap.get(id),
      getByStatus: this.getByStatus.bind(this),
      getByPriority: this.getByPriority.bind(this),
      getByResource: this.getByResource.bind(this),
      getBatch: this.getBatch.bind(this),
      find: this.find.bind(this),
      count: this.count.bind(this),
      countByStatus: this.countByStatus.bind(this),
    }
  }

  uninstall(): void {
    this.queue.clear()
    this.operationsMap.clear()
    this.order.clear()
    this.kernel = undefined
  }

  /**
   * Add operation to queue. An operation with an ID that is already queued replaces
   * the queued one (no duplicates).
   */
  private enqueue(operation: Operation): void {
    if (!isPriority(operation.priority)) {
      throw new Error(`Invalid priority '${String(operation.priority)}'`)
    }
    const existing = this.operationsMap.get(operation.id)
    if (existing) {
      this.queue.remove((item) => item.id === operation.id)
    }

    this.counter++
    const order =
      typeof operation.seq === 'number' && Number.isFinite(operation.seq)
        ? operation.seq
        : this.counter
    this.order.set(operation.id, order)
    this.queue.enqueue(operation, operation.priority, order)
    this.operationsMap.set(operation.id, operation)
    this.emitQueueChange(existing ? [] : [operation], [], existing ? [operation] : [])
  }

  /**
   * Remove and return highest priority operation.
   */
  private dequeue(): Operation | undefined {
    const op = this.queue.dequeue()
    if (op) {
      this.operationsMap.delete(op.id)
      this.order.delete(op.id)
      this.emitQueueChange([], [op], [])
    }
    return op
  }

  /**
   * Get highest priority operation without removing.
   */
  private peek(): Operation | undefined {
    return this.queue.peek()
  }

  /**
   * Remove operation by ID.
   */
  private remove(id: string): boolean {
    const op = this.operationsMap.get(id)
    if (!op) {
      return false
    }

    this.queue.remove((item) => item.id === id)
    this.operationsMap.delete(id)
    this.order.delete(id)
    this.emitQueueChange([], [op], [])
    return true
  }

  /**
   * Update operation.
   */
  private update(id: string, updates: Partial<Operation>): boolean {
    const op = this.operationsMap.get(id)
    if (!op) {
      return false
    }

    const priorityChanged = updates.priority !== undefined && updates.priority !== op.priority
    if (priorityChanged && !isPriority(updates.priority)) {
      throw new Error(`Invalid priority '${String(updates.priority)}'`)
    }

    // Update operation (identity is immutable)
    Object.assign(op, updates, { id })
    op.updatedAt = Date.now()

    if (priorityChanged) {
      this.queue.remove((item) => item.id === id)
      this.queue.enqueue(op, op.priority, this.order.get(id))
    }

    this.emitQueueChange([], [], [op])
    return true
  }

  /**
   * Clear all operations.
   */
  private clear(): void {
    const removed = this.getAll()
    this.queue.clear()
    this.operationsMap.clear()
    this.order.clear()
    this.emitQueueChange([], removed, [])
  }

  /**
   * Get all operations in sync order: priority first, then FIFO.
   */
  private getAll(): Operation[] {
    return Array.from(this.operationsMap.values()).sort(
      (a, b) =>
        PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
        (this.order.get(a.id) ?? 0) - (this.order.get(b.id) ?? 0)
    )
  }

  /**
   * Get operations by status.
   */
  private getByStatus(status: OperationStatus): Operation[] {
    return this.getAll().filter((op) => op.status === status)
  }

  /**
   * Get operations by priority.
   */
  private getByPriority(priority: Priority): Operation[] {
    return this.getAll().filter((op) => op.priority === priority)
  }

  /**
   * Get operations by resource.
   */
  private getByResource(resource: string): Operation[] {
    return this.getAll().filter((op) => op.resource === resource)
  }

  /**
   * Get operations by batch ID.
   */
  private getBatch(batchId: string): Operation[] {
    return this.getAll().filter((op) => op.batchId === batchId)
  }

  /**
   * Find operations matching predicate.
   */
  private find(predicate: (op: Operation) => boolean): Operation[] {
    return this.getAll().filter(predicate)
  }

  /**
   * Get total count.
   */
  private count(): number {
    return this.operationsMap.size
  }

  /**
   * Count operations by status.
   */
  private countByStatus(): Record<OperationStatus, number> {
    const counts: Record<OperationStatus, number> = {
      pending: 0,
      syncing: 0,
      success: 0,
      failed: 0,
      conflict: 0,
      cancelled: 0,
    }

    for (const op of this.operationsMap.values()) {
      counts[op.status] = (counts[op.status] || 0) + 1
    }

    return counts
  }

  /**
   * Emit queue change event.
   * @private
   */
  private emitQueueChange(added: Operation[], removed: Operation[], updated: Operation[]): void {
    if (this.kernel) {
      this.kernel.emit({
        type: 'queue-change',
        timestamp: Date.now(),
        queue: this.getAll(),
        added,
        removed,
        updated,
      })
    }
  }
}

/**
 * Create queue manager plugin instance.
 */
export function queueManager(): QueueManagerPlugin {
  return new QueueManagerPlugin()
}
