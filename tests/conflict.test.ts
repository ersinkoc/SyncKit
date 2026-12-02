import { describe, it, expect, afterEach, vi } from 'vitest'
import { conflictResolver } from '../src/index'
import { extractServerData, extractServerTimestamp } from '../src/plugins/core/conflict-resolver'
import type { ConflictData, ConflictEvent, Operation, SyncKitConfig } from '../src/types'
import { httpError, makeKit, waitFor } from './helpers'

const kits: Array<{ destroy(): Promise<void> }> = []
afterEach(async () => {
  await Promise.all(kits.splice(0).map((k) => k.destroy().catch(() => undefined)))
})

type Doc = { title: string; updatedAt?: number }

/** Executor that answers 409 until the client forces the write. */
function conflictingServer(server: Doc) {
  const seen: Operation<Doc>[] = []
  const executor = async (op: Operation<Doc>) => {
    seen.push(op)
    const conflict = op.metadata.conflict as { resolution?: string } | undefined
    if (conflict?.resolution) {
      return { saved: op.payload }
    }
    throw httpError(409, { data: server })
  }
  return { executor, seen }
}

async function setup(config: Partial<SyncKitConfig<Doc, unknown>>) {
  const { kit } = makeKit<Doc, unknown>({ autoSync: false, ...config })
  kits.push(kit)
  const conflicts: ConflictEvent[] = []
  kit.on('conflict', (e) => conflicts.push(e))
  await kit.init()
  return { kit, conflicts }
}

describe('conflict resolution', () => {
  it("'server-wins' finishes the operation with the server data", async () => {
    const server = { title: 'server' }
    const { executor, seen } = conflictingServer(server)
    const onSuccess = vi.fn()
    const { kit, conflicts } = await setup({ conflictStrategy: 'server-wins', executor })
    kit.push({ resource: 'docs/1', method: 'PUT', payload: { title: 'mine' }, onSuccess })
    const [result] = await kit.sync()
    expect(result).toMatchObject({
      success: true,
      conflict: true,
      conflictResolution: 'server',
      result: server,
    })
    expect(onSuccess).toHaveBeenCalledWith(server)
    expect(seen).toHaveLength(1)
    expect(conflicts[0]).toMatchObject({
      serverData: server,
      localData: { title: 'mine' },
      resolution: 'server',
    })
    expect(kit.getQueue()).toEqual([])
  })

  it('configure({ conflictStrategy | onConflict }) after init() changes the strategy', async () => {
    const { executor } = conflictingServer({ title: 'server' })
    const { kit } = await setup({ conflictStrategy: 'server-wins', executor })
    kit.configure({ conflictStrategy: 'manual' })
    const { operationId } = kit.push({
      resource: 'docs/1',
      method: 'PUT',
      payload: { title: 'mine' },
    })
    await kit.sync()
    expect(kit.getOperation(operationId)?.status).toBe('conflict')
    kit.remove(operationId)

    kit.configure({ onConflict: async () => ({ merged: { title: 'merged' } }) })
    kit.push({ resource: 'docs/1', method: 'PUT', payload: { title: 'mine' } })
    const [result] = await kit.sync()
    expect(result!.conflictResolution).toEqual({ merged: { title: 'merged' } })
  })

  it("'client-wins' re-sends once with metadata.conflict.resolution = 'client'", async () => {
    const { executor, seen } = conflictingServer({ title: 'server' })
    const { kit } = await setup({ conflictStrategy: 'client-wins', executor })
    kit.push({ resource: 'docs/1', method: 'PUT', payload: { title: 'mine' } })
    const results = await kit.sync()
    expect(results.map((r) => [r.success, r.conflict, r.conflictResolution])).toEqual([
      [false, true, 'client'],
      [true, false, null],
    ])
    expect(seen).toHaveLength(2)
    expect(seen[1]!.metadata.conflict).toEqual({
      resolution: 'client',
      serverData: { title: 'server' },
    })
    expect(kit.getQueue()).toEqual([])
  })

  it("'custom' merges and re-sends the merged payload", async () => {
    const { executor, seen } = conflictingServer({ title: 'server', updatedAt: 1 })
    const onConflict = vi.fn(async (c: ConflictData<Doc, Doc>) => ({
      merged: { title: `${c.serverData.title}+${c.localData.title}` },
    }))
    // onConflict alone selects the custom strategy
    const { kit } = await setup({ onConflict: onConflict as any, executor })
    kit.push({ resource: 'docs/1', method: 'PUT', payload: { title: 'mine' } })
    await kit.sync()
    expect(onConflict).toHaveBeenCalledTimes(1)
    expect(seen[1]!.payload).toEqual({ title: 'server+mine' })
    expect(seen[1]!.metadata.conflict).toMatchObject({ resolution: 'merged' })
  })

  it("'last-write-wins' compares the server timestamp with the local write time", async () => {
    const future = conflictingServer({ title: 'server', updatedAt: Date.now() + 60_000 })
    const a = await setup({ executor: future.executor })
    a.kit.push({ resource: 'docs/1', method: 'PUT', payload: { title: 'mine' } })
    expect((await a.kit.sync())[0]!.conflictResolution).toBe('server')

    const past = conflictingServer({ title: 'server', updatedAt: 1 })
    const b = await setup({ executor: past.executor })
    b.kit.push({ resource: 'docs/1', method: 'PUT', payload: { title: 'mine' } })
    expect((await b.kit.sync())[0]!.conflictResolution).toBe('client')

    // unknown server time: never overwrite blindly
    const unknown = conflictingServer({ title: 'server' })
    const c = await setup({ executor: unknown.executor })
    c.kit.push({ resource: 'docs/1', method: 'PUT', payload: { title: 'mine' } })
    expect((await c.kit.sync())[0]!.conflictResolution).toBe('server')
  })

  it('gives up when the server still conflicts after the resolution', async () => {
    const { kit } = await setup({
      conflictStrategy: 'client-wins',
      executor: async () => {
        throw httpError(409, { data: { title: 'server' } })
      },
    })
    const { operationId } = kit.push({
      resource: 'docs/1',
      method: 'PUT',
      payload: { title: 'mine' },
    })
    const results = await kit.sync()
    expect(results).toHaveLength(2)
    expect(results[1]!.error!.message).toMatch(/Conflict persisted/)
    // 409 is a client error: no automatic retry loop
    expect(kit.getOperation(operationId)).toMatchObject({ status: 'failed', nextRetryAt: null })
  })

  it("'manual' parks the operation until resolveConflict()", async () => {
    const { executor, seen } = conflictingServer({ title: 'server' })
    const { kit, conflicts } = await setup({ conflictStrategy: 'manual', executor })
    const { operationId } = kit.push({
      resource: 'docs/1',
      method: 'PUT',
      payload: { title: 'mine' },
    })
    kit.push({ resource: 'other', method: 'POST', payload: { title: 'unrelated' } })
    const results = await kit.sync()
    expect(results[0]).toMatchObject({ success: false, conflict: true, conflictResolution: null })
    expect(conflicts[0]).toMatchObject({ resolution: null })
    expect(kit.getOperation(operationId)!.status).toBe('conflict')

    // the documented plugin API also works
    const resolver = kit.getPlugin<any>('conflict-resolver')!
    expect(resolver.api.resolveConflict('nope', 'client')).toBe(false)
    expect(resolver.api.resolveConflict(operationId, { merged: { title: 'merged' } })).toBe(true)
    await waitFor(() => kit.getOperation(operationId) === undefined)
    expect(seen[seen.length - 1]!.payload).toEqual({ title: 'merged' })
    expect(kit.resolveConflict(operationId, 'server')).toBe(false)
  })

  it("'manual' + 'server' resolution completes without another request", async () => {
    const { executor, seen } = conflictingServer({ title: 'server' })
    const { kit } = await setup({ conflictStrategy: 'manual', executor })
    const onSuccess = vi.fn()
    const { operationId } = kit.push({
      resource: 'docs/1',
      method: 'PUT',
      payload: { title: 'mine' },
      onSuccess,
    })
    await kit.sync()
    expect(kit.resolveConflict(operationId, 'server')).toBe(true)
    await waitFor(() => onSuccess.mock.calls.length === 1)
    expect(onSuccess).toHaveBeenCalledWith({ title: 'server' })
    expect(seen).toHaveLength(1)
  })

  it('a parked conflict survives a reload and can be resolved later', async () => {
    const { memoryStorage } = await import('../src/index')
    const storage = memoryStorage()
    const { executor } = conflictingServer({ title: 'server' })
    const first = await setup({ conflictStrategy: 'manual', executor, storage })
    const { operationId } = first.kit.push({
      resource: 'docs/1',
      method: 'PUT',
      payload: { title: 'mine' },
    })
    await first.kit.sync()
    await first.kit.destroy()

    const second = await setup({ conflictStrategy: 'manual', executor, storage })
    expect(second.kit.getOperation(operationId)!.status).toBe('conflict')
    expect(second.kit.requeue(operationId)).toBe(true)
    expect(second.kit.getOperation(operationId)!.status).toBe('pending')
  })

  it('plugin onConflict hooks override the strategy', async () => {
    const { executor } = conflictingServer({ title: 'server' })
    const { kit } = await setup({
      conflictStrategy: 'client-wins',
      executor,
      plugins: [
        {
          name: 'skip',
          version: '1',
          type: 'optional',
          install() {},
          uninstall() {},
          hooks: { onConflict: () => undefined },
        },
        {
          name: 'srv',
          version: '1',
          type: 'optional',
          install() {},
          uninstall() {},
          hooks: { onConflict: async () => 'server' as const },
        },
      ],
    })
    kit.push({ resource: 'docs/1', method: 'PUT', payload: { title: 'mine' } })
    expect((await kit.sync())[0]!.conflictResolution).toBe('server')
  })

  it('invalid resolutions and missing custom resolvers fail the operation', async () => {
    const { executor } = conflictingServer({ title: 'server' })
    const bad = await setup({
      conflictStrategy: 'custom',
      onConflict: async () => 'nonsense' as any,
      executor,
      retry: { maxAttempts: 1 },
    })
    bad.kit.push({ resource: 'docs/1', method: 'PUT', payload: { title: 'mine' } })
    expect((await bad.kit.sync())[0]!.error!.message).toMatch(/Invalid conflict resolution/)

    const missing = await setup({ conflictStrategy: 'custom', executor, retry: { maxAttempts: 1 } })
    missing.kit.push({ resource: 'docs/1', method: 'PUT', payload: { title: 'mine' } })
    expect((await missing.kit.sync())[0]!.error!.message).toMatch(/Custom resolver not provided/)
  })

  it('detects version / etag mismatches in successful responses', async () => {
    const { kit } = await setup({
      conflictStrategy: 'server-wins',
      executor: async () => ({ version: 3, etag: 'b', data: { title: 'server' } }),
    })
    kit.push({
      resource: 'docs/1',
      method: 'PUT',
      payload: { title: 'mine' },
      metadata: { version: 2 },
    })
    expect((await kit.sync())[0]).toMatchObject({ conflict: true, result: { title: 'server' } })
    kit.push({
      resource: 'docs/1',
      method: 'PUT',
      payload: { title: 'mine' },
      metadata: { etag: 'a' },
    })
    expect((await kit.sync())[0]!.conflict).toBe(true)
    kit.push({
      resource: 'docs/1',
      method: 'PUT',
      payload: { title: 'mine' },
      metadata: { version: 3, etag: 'b' },
    })
    expect((await kit.sync())[0]!.conflict).toBe(false)
  })

  it('a throwing custom detector is reported and treated as no conflict', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { kit } = makeKit({ autoSync: false })
    kits.push(kit)
    await kit.unregister('conflict-resolver')
    await kit.register(
      conflictResolver({
        detectConflict: () => {
          throw new Error('detector bug')
        },
      })
    )
    await kit.init()
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    expect((await kit.sync())[0]!.success).toBe(true)
    expect(error).toHaveBeenCalled()
  })

  it('fails conflicts when no resolver plugin is registered', async () => {
    const { kit } = makeKit({
      autoSync: false,
      retry: { maxAttempts: 1 },
      executor: async () => {
        throw httpError(409)
      },
    })
    kits.push(kit)
    await kit.init()
    // detection needs the resolver; without it a 409 is a plain failure
    await kit.unregister('conflict-resolver')
    kit.push({ resource: 'a', method: 'POST', payload: 1 })
    expect((await kit.sync())[0]).toMatchObject({ success: false, conflict: false })
  })
})

describe('conflict resolver API', () => {
  it('resolves strategies directly', async () => {
    const resolver = conflictResolver({ strategy: 'server-wins' })
    resolver.install(undefined as any)
    const data = { operation: { id: 'x' }, serverTimestamp: 1, localTimestamp: 2 } as ConflictData
    expect(await resolver.api.resolve(data)).toBe('server')
    resolver.api.setStrategy('client-wins')
    expect(resolver.api.getStrategy()).toBe('client-wins')
    expect(await resolver.api.resolve(data)).toBe('client')
    resolver.api.setStrategy('bogus' as any)
    expect(await resolver.api.resolve(data)).toBe('server')
    resolver.api.setStrategy('manual')
    const pending = resolver.api.resolve(data)
    expect(resolver.api.resolveConflict('x', 'client')).toBe(true)
    expect(await pending).toBe('client')
    expect(resolver.api.detect({ metadata: {} } as Operation, null)).toBe(false)
    expect(resolver.api.detect({ metadata: {} } as Operation, new Error('x'))).toBe(false)
    resolver.uninstall()
  })

  it('extracts server data and timestamps', () => {
    expect(extractServerData('raw')).toBe('raw')
    expect(extractServerData({ serverData: 1, data: 2 })).toBe(1)
    expect(extractServerData({ body: 3 })).toBe(3)
    expect(extractServerData(new Error('x'))).toBeUndefined()
    expect(extractServerData({ a: 1 })).toEqual({ a: 1 })
    expect(extractServerTimestamp({ serverTimestamp: 5 }, null)).toBe(5)
    expect(extractServerTimestamp({}, { updated_at: '2020-01-01T00:00:00Z' })).toBe(
      Date.UTC(2020, 0, 1)
    )
    expect(extractServerTimestamp({}, { modifiedAt: new Date(7) })).toBe(7)
    expect(extractServerTimestamp({}, { timestamp: 'garbage' })).toBeNaN()
    expect(extractServerTimestamp({}, { updatedAt: ' ' })).toBeNaN()
    expect(extractServerTimestamp(null, 'x')).toBeNaN()
  })
})
