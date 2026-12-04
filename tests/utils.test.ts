import { describe, it, expect, vi } from 'vitest'
import {
  addJitter,
  calculateBackoff,
  exponentialBackoff,
  fibonacci,
  fibonacciBackoff,
  linearBackoff,
} from '../src/utils/backoff'
import { PriorityQueue } from '../src/utils/priority-queue'
import { extractTimestamp, generateId, isValidId } from '../src/utils/uid'
import { base64ToBytes, bytesToBase64 } from '../src/utils/base64'
import { queueManager } from '../src/index'
import type { Operation } from '../src/types'

describe('backoff', () => {
  it('computes documented sequences', () => {
    expect([1, 2, 3, 10].map((a) => exponentialBackoff(a, 1000, 30000))).toEqual([
      1000, 2000, 4000, 30000,
    ])
    expect([1, 2, 3].map((a) => linearBackoff(a, 1000, 2500))).toEqual([1000, 2000, 2500])
    // 1.0.0 returned 1, 2, 3, 5, 8 (shifted by one) despite documenting 1, 1, 2, 3, 5
    expect([0, 1, 2, 3, 4, 5, 6].map(fibonacci)).toEqual([1, 1, 1, 2, 3, 5, 8])
    expect([1, 2, 3, 4, 5].map((a) => fibonacciBackoff(a, 1000, 30000))).toEqual([
      1000, 1000, 2000, 3000, 5000,
    ])
    expect(calculateBackoff(3, 1000, 30000, 'linear')).toBe(3000)
    expect(calculateBackoff(3, 1000, 30000, 'unknown' as any)).toBe(1000)
    expect(calculateBackoff(3, 1000, 5000, (a, b) => a * b * 10)).toBe(5000)
  })

  it('adds bounded jitter', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    expect(addJitter(1000)).toBe(900)
    expect(calculateBackoff(1, 1000, 30000, 'exponential', true, 0.5)).toBe(500)
    vi.spyOn(Math, 'random').mockReturnValue(1)
    expect(addJitter(1000, 2)).toBe(3000)
    vi.spyOn(Math, 'random').mockReturnValue(0)
    expect(addJitter(1000, 2)).toBe(0)
  })
})

describe('PriorityQueue', () => {
  it('dequeues by priority, FIFO within a priority, even within one millisecond', () => {
    const q = new PriorityQueue<number>()
    expect(q.isEmpty).toBe(true)
    expect(q.dequeue()).toBeUndefined()
    expect(q.peek()).toBeUndefined()
    for (let i = 0; i < 50; i++) q.enqueue(i, i % 2 ? 'low' : 'normal')
    q.enqueue(100, 'critical')
    expect(q.size).toBe(51)
    expect(q.peek()).toBe(100)
    const out: number[] = []
    while (!q.isEmpty) out.push(q.dequeue()!)
    expect(out).toEqual([
      100,
      ...Array.from({ length: 25 }, (_, i) => i * 2),
      ...Array.from({ length: 25 }, (_, i) => i * 2 + 1),
    ])
  })

  it('removes items and honours explicit order keys', () => {
    const q = new PriorityQueue<string>()
    q.enqueue('c', 'high', 3)
    q.enqueue('a', 'high', 1)
    q.enqueue('d', 'high', 4)
    q.enqueue('b', 'high', 2)
    q.enqueue('e', 'high', 0)
    expect(q.remove((x) => x === 'e')).toBe(true)
    expect(q.remove((x) => x === 'c')).toBe(true)
    expect(q.remove((x) => x === 'zz')).toBe(false)
    expect(q.toArray().sort()).toEqual(['a', 'b', 'd'])
    expect([q.dequeue(), q.dequeue(), q.dequeue()]).toEqual(['a', 'b', 'd'])
    q.enqueue('x', 'low')
    q.clear()
    expect(q.size).toBe(0)
    expect(() => q.enqueue('y', 'urgent' as any)).toThrow(/Invalid priority/)
  })

  it('stays a valid heap under random removals', () => {
    const q = new PriorityQueue<number>()
    const values = Array.from({ length: 200 }, (_, i) => i)
    values.forEach((v) => q.enqueue(v, 'normal', (v * 7919) % 200))
    for (const v of values.filter((v) => v % 3 === 0)) q.remove((x) => x === v)
    const out: number[] = []
    while (!q.isEmpty) out.push(q.dequeue()!)
    const keys = out.map((v) => (v * 7919) % 200)
    expect(keys).toEqual([...keys].sort((a, b) => a - b))
  })
})

describe('ids', () => {
  it('generates and validates ids', () => {
    const id = generateId('batch')
    expect(isValidId(id)).toBe(true)
    expect(Math.abs(extractTimestamp(id)! - Date.now())).toBeLessThan(1000)
    expect(extractTimestamp('nope')).toBeNull()
    expect(extractTimestamp('a_!!_b')).toBeNull()
    expect(isValidId('a_b')).toBe(false)
    expect(isValidId('_x_y')).toBe(false)
    expect(isValidId('a_!!_y')).toBe(false)
    expect(isValidId('a_1_Y!')).toBe(false)
    expect(generateId()).toMatch(/^op_/)
  })
})

describe('base64', () => {
  it('round-trips large binary data', () => {
    const bytes = new Uint8Array(100_000).map((_, i) => i % 256)
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes)
  })
})

describe('queue manager', () => {
  const op = (id: string, extra: Partial<Operation> = {}): Operation => ({
    id,
    resource: 'r',
    method: 'POST',
    payload: null,
    priority: 'normal',
    status: 'pending',
    createdAt: 1,
    updatedAt: 1,
    attempts: 0,
    lastAttempt: null,
    lastError: null,
    batchId: null,
    metadata: {},
    ...extra,
  })

  it('supports the full API and reports changes', () => {
    const qm = queueManager()
    const events: any[] = []
    qm.install({ emit: (e: any) => events.push(e) } as any)
    const { api } = qm
    api.enqueue(op('a'))
    api.enqueue(op('b', { priority: 'high', resource: 'x', batchId: 'B' }))
    api.enqueue(op('a', { payload: 'replaced' }))
    expect(api.count()).toBe(2)
    expect(api.getById('a')!.payload).toBe('replaced')
    expect(events[2]).toMatchObject({ added: [], updated: [expect.objectContaining({ id: 'a' })] })
    expect(api.peek()!.id).toBe('b')
    expect(api.getByPriority('high')).toHaveLength(1)
    expect(api.getByResource('x')).toHaveLength(1)
    expect(api.getBatch('B')).toHaveLength(1)
    expect(api.find((o) => o.id === 'a')).toHaveLength(1)
    expect(api.update('a', { priority: 'critical', id: 'hijack' } as any)).toBe(true)
    expect(api.getById('a')!.id).toBe('a')
    expect(api.peek()!.id).toBe('a')
    expect(api.update('zz', {})).toBe(false)
    expect(() => api.update('a', { priority: 'bogus' as any })).toThrow(/Invalid priority/)
    expect(() => api.enqueue(op('c', { priority: 'bogus' as any }))).toThrow(/Invalid priority/)
    expect(api.countByStatus()).toMatchObject({ pending: 2 })
    expect(api.dequeue()!.id).toBe('a')
    expect(api.remove('nope')).toBe(false)
    api.clear()
    expect(api.dequeue()).toBeUndefined()
    expect(events[events.length - 1]).toMatchObject({
      removed: [expect.objectContaining({ id: 'b' })],
    })
    qm.uninstall()
  })

  it('rejects Object.prototype names as priorities without corrupting the queued operation', () => {
    const qm = queueManager()
    qm.install({ emit: () => {} } as any)
    const { api } = qm
    api.enqueue(op('a', { priority: 'low' }))
    for (const priority of ['toString', 'constructor', 'hasOwnProperty']) {
      expect(() => api.update('a', { priority } as any)).toThrow(/Invalid priority/)
      expect(() => api.enqueue(op('a', { priority } as any))).toThrow(/Invalid priority/)
    }
    expect(api.getById('a')!.priority).toBe('low')
    expect(api.count()).toBe(1)
    expect(api.dequeue()!.id).toBe('a')
    qm.uninstall()
  })
})
