import { useState, useEffect, useRef, useCallback } from 'react'
import { createSyncKit, type SyncKit, type Operation, type QueueStatus } from '@oxog/synckit'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Play, RotateCcw, Wifi, WifiOff, Trash2 } from 'lucide-react'

// The playground runs the real @oxog/synckit in your browser. The "server" is an
// in-memory function with artificial latency, and storage is 'memory'.

type Logger = { log: (...args: unknown[]) => void }

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

interface Example {
  title: string
  hint: string
  code: string
  run: (console: Logger) => Promise<SyncKit>
}

const examples: Record<string, Example> = {
  basic: {
    title: 'Basic Usage',
    hint: 'The first push is sent right away; the two that wait behind it are sent by priority.',
    code: `import { createSyncKit } from '@oxog/synckit'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const sync = createSyncKit({
  name: 'playground-basic',
  storage: 'memory',
  executor: async (operation) => {
    await sleep(500) // fake network latency
    return { id: operation.id, ...(operation.payload as object) }
  }
})

sync.on('sync-success', (e) => {
  console.log(\`synced \${e.operation.resource} in \${e.duration} ms: \${JSON.stringify(e.result)}\`)
})

await sync.init()

sync.push({ resource: 'todos', method: 'POST', payload: { title: 'Buy groceries' } }) // sent right away
sync.push({ resource: 'analytics', method: 'POST', payload: { event: 'click' }, priority: 'low' })
sync.push({ resource: 'alerts', method: 'POST', payload: { level: 'urgent' }, priority: 'high' })
// -> todos, then alerts (high), then analytics (low)`,
    run: async (console) => {
      const sync = createSyncKit({
        name: 'playground-basic',
        storage: 'memory',
        executor: async (operation) => {
          await sleep(500)
          return { id: operation.id, ...(operation.payload as object) }
        }
      })
      sync.on('sync-success', (e) => {
        console.log(`synced ${e.operation.resource} in ${e.duration} ms: ${JSON.stringify(e.result)}`)
      })
      await sync.init()
      sync.push({ resource: 'todos', method: 'POST', payload: { title: 'Buy groceries' } })
      sync.push({ resource: 'analytics', method: 'POST', payload: { event: 'click' }, priority: 'low' })
      sync.push({ resource: 'alerts', method: 'POST', payload: { level: 'urgent' }, priority: 'high' })
      return sync
    }
  },
  offline: {
    title: 'Offline Support',
    hint: 'The instance is switched offline before pushing. Click "Go Online" to send the queue.',
    code: `import { createSyncKit } from '@oxog/synckit'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const sync = createSyncKit({
  name: 'playground-offline',
  storage: 'memory',
  executor: async () => {
    await sleep(300)
    return { ok: true }
  }
})

sync.on('offline', () => console.log('offline: operations stay queued'))
sync.on('online', () => console.log('online: sending queued operations'))
sync.on('sync-success', (e) => console.log(\`synced \${(e.operation.payload as { name: string }).name}\`))

await sync.init()

// Simulate losing the connection (normally driven by the browser's online/offline events)
sync.setOnline(false)

sync.push({ resource: 'items', method: 'POST', payload: { name: 'Item 1' } })
sync.push({ resource: 'items', method: 'POST', payload: { name: 'Item 2' } })
console.log(\`\${sync.getStatus().pending} pending\`) // 2 pending

// "Go Online" calls sync.setOnline(true): both items are sent, in order`,
    run: async (console) => {
      const sync = createSyncKit({
        name: 'playground-offline',
        storage: 'memory',
        executor: async () => {
          await sleep(300)
          return { ok: true }
        }
      })
      sync.on('offline', () => console.log('offline: operations stay queued'))
      sync.on('online', () => console.log('online: sending queued operations'))
      sync.on('sync-success', (e) => console.log(`synced ${(e.operation.payload as { name: string }).name}`))
      await sync.init()
      sync.setOnline(false)
      sync.push({ resource: 'items', method: 'POST', payload: { name: 'Item 1' } })
      sync.push({ resource: 'items', method: 'POST', payload: { name: 'Item 2' } })
      console.log(`${sync.getStatus().pending} pending`)
      return sync
    }
  },
  retry: {
    title: 'Retry Logic',
    hint: 'The fake server answers 503 twice, then succeeds.',
    code: `import { createSyncKit } from '@oxog/synckit'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

let failuresLeft = 2

const sync = createSyncKit({
  name: 'playground-retry',
  storage: 'memory',
  retry: { maxAttempts: 5, backoff: 'exponential', baseDelay: 500 },
  executor: async () => {
    await sleep(200)
    if (failuresLeft-- > 0) {
      // 5xx (and network errors) are retried; most 4xx are not
      throw Object.assign(new Error('HTTP 503'), { status: 503 })
    }
    return { saved: true }
  }
})

sync.on('sync-error', (e) => {
  console.log(\`attempt \${e.attempt} failed: \${e.error.message} (will retry: \${e.willRetry})\`)
})
sync.on('retry', (e) => {
  console.log(\`attempt \${e.attempt} scheduled at \${new Date(e.nextRetryAt).toLocaleTimeString()}\`)
})
sync.on('sync-success', (e) => console.log(\`synced after \${e.operation.attempts} attempts\`))

await sync.init()

sync.push({ resource: 'orders', method: 'POST', payload: { total: 42 } })
// Waits 500 ms before the 1st retry and 1000 ms before the 2nd (exponential)`,
    run: async (console) => {
      let failuresLeft = 2
      const sync = createSyncKit({
        name: 'playground-retry',
        storage: 'memory',
        retry: { maxAttempts: 5, backoff: 'exponential', baseDelay: 500 },
        executor: async () => {
          await sleep(200)
          if (failuresLeft-- > 0) {
            throw Object.assign(new Error('HTTP 503'), { status: 503 })
          }
          return { saved: true }
        }
      })
      sync.on('sync-error', (e) => {
        console.log(`attempt ${e.attempt} failed: ${e.error.message} (will retry: ${e.willRetry})`)
      })
      sync.on('retry', (e) => {
        console.log(`attempt ${e.attempt} scheduled at ${new Date(e.nextRetryAt).toLocaleTimeString()}`)
      })
      sync.on('sync-success', (e) => console.log(`synced after ${e.operation.attempts} attempts`))
      await sync.init()
      sync.push({ resource: 'orders', method: 'POST', payload: { total: 42 } })
      return sync
    }
  },
  conflict: {
    title: 'Conflict Resolution',
    hint: 'An offline edit meets a newer server version (HTTP 409); last-write-wins keeps the server version.',
    code: `import { createSyncKit } from '@oxog/synckit'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Fake server holding one note
const server = { text: 'Original', version: 1, updatedAt: 0 }

const sync = createSyncKit({
  name: 'playground-conflict',
  storage: 'memory',
  conflictStrategy: 'last-write-wins', // try 'client-wins' or 'server-wins'
  executor: async (op) => {
    await sleep(300)
    const edit = op.payload as { text: string; baseVersion: number }
    const force = op.metadata.conflict !== undefined // re-send after a 'client' resolution
    if (!force && edit.baseVersion !== server.version) {
      throw Object.assign(new Error('HTTP 409'), { status: 409, data: { ...server } })
    }
    Object.assign(server, { text: edit.text, version: server.version + 1, updatedAt: Date.now() })
    return { ...server }
  }
})

sync.on('conflict', (e) => console.log(\`conflict on \${e.operation.id}, resolution: \${JSON.stringify(e.resolution)}\`))
sync.on('sync-success', (e) => {
  console.log(\`\${e.operation.id} finished, server text: "\${(e.result as typeof server).text}"\`)
})

await sync.init()

// 1. We edit the note while offline
sync.setOnline(false)
sync.push({ id: 'my-edit', resource: 'notes/1', method: 'PUT', payload: { text: 'My offline edit', baseVersion: 1 } })

// 2. A moment later, another device saves a newer version on the server
await sleep(10)
Object.assign(server, { text: 'Edited on another device', version: 2, updatedAt: Date.now() })

// 3. Reconnect: the server answers 409, the server version is newer -> 'server'
sync.setOnline(true)`,
    run: async (console) => {
      const server = { text: 'Original', version: 1, updatedAt: 0 }
      const sync = createSyncKit({
        name: 'playground-conflict',
        storage: 'memory',
        conflictStrategy: 'last-write-wins',
        executor: async (op) => {
          await sleep(300)
          const edit = op.payload as { text: string; baseVersion: number }
          const force = op.metadata.conflict !== undefined
          if (!force && edit.baseVersion !== server.version) {
            throw Object.assign(new Error('HTTP 409'), { status: 409, data: { ...server } })
          }
          Object.assign(server, { text: edit.text, version: server.version + 1, updatedAt: Date.now() })
          return { ...server }
        }
      })
      sync.on('conflict', (e) => console.log(`conflict on ${e.operation.id}, resolution: ${JSON.stringify(e.resolution)}`))
      sync.on('sync-success', (e) => {
        console.log(`${e.operation.id} finished, server text: "${(e.result as typeof server).text}"`)
      })
      await sync.init()
      sync.setOnline(false)
      sync.push({ id: 'my-edit', resource: 'notes/1', method: 'PUT', payload: { text: 'My offline edit', baseVersion: 1 } })
      await sleep(10)
      Object.assign(server, { text: 'Edited on another device', version: 2, updatedAt: Date.now() })
      sync.setOnline(true)
      return sync
    }
  }
}

interface Snapshot {
  online: boolean
  queue: Operation[]
  status: QueueStatus | null
  synced: number
}

const emptySnapshot: Snapshot = { online: true, queue: [], status: null, synced: 0 }

export function Playground() {
  const [selectedExample, setSelectedExample] = useState('basic')
  const [logs, setLogs] = useState<string[]>([])
  const [snapshot, setSnapshot] = useState<Snapshot>(emptySnapshot)
  const [running, setRunning] = useState(false)
  const instance = useRef<SyncKit | null>(null)
  const synced = useRef(0)

  const addLog = useCallback((message: string) => {
    setLogs(prev => [...prev, `[${new Date().toLocaleTimeString()}] ${message}`])
  }, [])

  const refresh = useCallback(() => {
    const sync = instance.current
    if (!sync) {
      setSnapshot(emptySnapshot)
      return
    }
    setSnapshot({
      online: sync.isOnline(),
      queue: sync.getQueue().map((op) => ({ ...op })),
      status: sync.getStatus(),
      synced: synced.current
    })
  }, [])

  const destroyInstance = useCallback(async () => {
    const sync = instance.current
    instance.current = null
    synced.current = 0
    if (sync) await sync.destroy()
  }, [])

  // Poll the live instance so the queue view follows every status change
  useEffect(() => {
    const timer = setInterval(refresh, 100)
    return () => {
      clearInterval(timer)
      void destroyInstance()
    }
  }, [refresh, destroyInstance])

  const runExample = async () => {
    setRunning(true)
    try {
      await destroyInstance()
      const example = examples[selectedExample]
      addLog(`Running "${example.title}"`)
      const logger: Logger = {
        log: (...args) => addLog(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
      }
      const sync = await example.run(logger)
      sync.on('sync-success', () => {
        synced.current++
      })
      instance.current = sync
      refresh()
    } catch (error) {
      addLog(`Error: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setRunning(false)
    }
  }

  const toggleOnline = () => {
    const sync = instance.current
    if (!sync) return
    sync.setOnline(!sync.isOnline())
    refresh()
  }

  const clearQueue = () => {
    const sync = instance.current
    if (!sync) return
    sync.clear()
    addLog('sync.clear(): queue cleared')
    refresh()
  }

  const reset = async () => {
    await destroyInstance()
    setLogs([])
    refresh()
  }

  const example = examples[selectedExample]
  const hasInstance = instance.current !== null

  return (
    <div className="container py-8">
      <div className="mx-auto max-w-[1400px]">
        <div className="mb-8">
          <h1 className="text-4xl font-bold mb-4">Interactive Playground</h1>
          <p className="text-lg text-muted-foreground">
            Runs the real <code className="font-mono">@oxog/synckit</code> in your browser against an in-memory fake server.
          </p>
        </div>

        <div className="grid gap-6 lg:grid-cols-[1fr_400px]">
          {/* Code */}
          <div className="space-y-4">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle>Example</CardTitle>
                    <CardDescription>{example.hint}</CardDescription>
                  </div>
                  <div className="flex gap-2">
                    <select
                      className="px-3 py-2 border rounded-md text-sm"
                      value={selectedExample}
                      onChange={(e) => setSelectedExample(e.target.value)}
                    >
                      {Object.entries(examples).map(([key, ex]) => (
                        <option key={key} value={key}>
                          {ex.title}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <div className="terminal-window mb-4">
                  <div className="p-4">
                    <pre className="text-sm overflow-x-auto max-h-[500px]">
                      <code>{example.code}</code>
                    </pre>
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button onClick={() => void runExample()} className="flex-1" disabled={running}>
                    <Play className="mr-2 h-4 w-4" />
                    Run Example
                  </Button>
                  <Button variant="outline" onClick={() => void reset()}>
                    <RotateCcw className="mr-2 h-4 w-4" />
                    Reset
                  </Button>
                </div>
              </CardContent>
            </Card>

            {/* Console Logs */}
            <Card>
              <CardHeader>
                <CardTitle>Console</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="terminal-window">
                  <div className="p-4 font-mono text-sm max-h-[300px] overflow-y-auto">
                  {logs.length === 0 ? (
                    <div className="text-zinc-500">No logs yet. Run an example to see output.</div>
                  ) : (
                    logs.map((log, i) => (
                      <div key={i} className="mb-1">
                        {log}
                      </div>
                    ))
                  )}
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Controls & Status */}
          <div className="space-y-4">
            {/* Network Control */}
            <Card>
              <CardHeader>
                <CardTitle>Network Simulator</CardTitle>
                <CardDescription>Calls <code className="font-mono">sync.setOnline()</code> on the running instance</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Status</span>
                  <Badge variant={snapshot.online ? 'default' : 'secondary'} className="gap-2">
                    {snapshot.online ? (
                      <>
                        <Wifi className="h-3 w-3" />
                        Online
                      </>
                    ) : (
                      <>
                        <WifiOff className="h-3 w-3" />
                        Offline
                      </>
                    )}
                  </Badge>
                </div>
                <Button
                  variant={snapshot.online ? 'destructive' : 'default'}
                  className="w-full"
                  onClick={toggleOnline}
                  disabled={!hasInstance}
                >
                  {snapshot.online ? (
                    <>
                      <WifiOff className="mr-2 h-4 w-4" />
                      Go Offline
                    </>
                  ) : (
                    <>
                      <Wifi className="mr-2 h-4 w-4" />
                      Go Online
                    </>
                  )}
                </Button>
                {!hasInstance && (
                  <p className="text-xs text-muted-foreground">Run an example first.</p>
                )}
              </CardContent>
            </Card>

            {/* Queue Status */}
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle>Sync Queue</CardTitle>
                    <CardDescription>
                      <code className="font-mono">sync.getQueue()</code>: {snapshot.queue.length} operations (synced ones leave the queue)
                    </CardDescription>
                  </div>
                  <Button variant="ghost" size="icon" onClick={clearQueue} disabled={!hasInstance}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {snapshot.queue.length === 0 ? (
                    <div className="text-sm text-muted-foreground text-center py-8">
                      No operations in queue
                    </div>
                  ) : (
                    snapshot.queue.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between p-3 border rounded-lg"
                      >
                        <div className="flex-1">
                          <div className="text-sm font-medium">
                            {item.method} {item.resource}
                            {item.priority !== 'normal' && <span className="text-muted-foreground"> ({item.priority})</span>}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {item.id} · attempts: {item.attempts}
                          </div>
                        </div>
                        <Badge
                          variant={
                            item.status === 'failed' || item.status === 'conflict'
                              ? 'destructive'
                              : 'secondary'
                          }
                        >
                          {item.status}
                        </Badge>
                      </div>
                    ))
                  )}
                </div>
              </CardContent>
            </Card>

            {/* Stats */}
            <Card>
              <CardHeader>
                <CardTitle>Statistics</CardTitle>
                <CardDescription><code className="font-mono">sync.getStatus()</code> and sync-success events</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="space-y-3">
                  <div className="flex justify-between">
                    <span className="text-sm text-muted-foreground">In queue</span>
                    <span className="font-semibold">{snapshot.status?.total ?? 0}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-sm text-muted-foreground">Pending</span>
                    <span className="font-semibold text-yellow-600">{snapshot.status?.pending ?? 0}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-sm text-muted-foreground">Syncing</span>
                    <span className="font-semibold text-blue-600">{snapshot.status?.syncing ?? 0}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-sm text-muted-foreground">Failed</span>
                    <span className="font-semibold text-red-600">{snapshot.status?.failed ?? 0}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-sm text-muted-foreground">Synced</span>
                    <span className="font-semibold text-green-600">{snapshot.synced}</span>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    </div>
  )
}
