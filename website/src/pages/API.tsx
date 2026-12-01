import { useState } from 'react'
import { Input } from '@/components/ui/input'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { Search, Package, Blocks, Code, Zap } from 'lucide-react'

export function API() {
  const [searchQuery, setSearchQuery] = useState('')

  return (
    <div className="container py-8">
      <div className="mx-auto max-w-[1200px]">
        <div className="mb-8">
          <h1 className="text-4xl font-bold mb-4">API Reference</h1>
          <p className="text-lg text-muted-foreground mb-6">
            Complete API documentation for SyncKit
          </p>
          <div className="relative">
            <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search API..."
              className="pl-10"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        <Tabs defaultValue="core" className="w-full">
          <TabsList className="grid w-full grid-cols-4">
            <TabsTrigger value="core">Core</TabsTrigger>
            <TabsTrigger value="plugins">Plugins</TabsTrigger>
            <TabsTrigger value="adapters">Adapters</TabsTrigger>
            <TabsTrigger value="service-worker">Service Worker</TabsTrigger>
          </TabsList>

          <TabsContent value="core" className="space-y-6 mt-6">
            <CoreAPIContent searchQuery={searchQuery} />
          </TabsContent>

          <TabsContent value="plugins" className="space-y-6 mt-6">
            <PluginsAPIContent searchQuery={searchQuery} />
          </TabsContent>

          <TabsContent value="adapters" className="space-y-6 mt-6">
            <AdaptersAPIContent searchQuery={searchQuery} />
          </TabsContent>

          <TabsContent value="service-worker" className="space-y-6 mt-6">
            <ServiceWorkerAPIContent searchQuery={searchQuery} />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  )
}

function CoreAPIContent({ searchQuery }: { searchQuery: string }) {
  const apis = [
    {
      name: 'createSyncKit',
      category: 'Function',
      description: 'Creates a SyncKit instance and registers the core plugins. Call init() before using it.',
      signature: 'createSyncKit<TPayload = unknown, TResult = unknown>(config: SyncKitConfig<TPayload, TResult>): SyncKit<TPayload, TResult>',
      params: [
        { name: 'config', type: 'SyncKitConfig<TPayload, TResult>', desc: 'Configuration object (see SyncKitConfig)' },
      ],
      returns: 'SyncKit instance (not yet initialized)',
      example: `import { createSyncKit } from '@oxog/synckit'

const sync = createSyncKit({
  name: 'my-app',
  storage: 'indexeddb',
  executor: async (op) => {
    const res = await fetch(\`/api/\${op.resource}\`, {
      method: op.method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(op.payload)
    })
    if (!res.ok) throw Object.assign(new Error(\`HTTP \${res.status}\`), { status: res.status })
    return res.json()
  }
})

await sync.init()`
    },
    {
      name: 'SyncKit',
      category: 'Interface',
      description: 'The instance returned by createSyncKit (implemented by SyncKitKernel)',
      signature: 'interface SyncKit<TPayload = unknown, TResult = unknown>',
      methods: [
        { name: 'init()', returns: 'Promise<void>', desc: 'Load the queue from storage and start network monitoring. Required before push().' },
        { name: 'destroy()', returns: 'Promise<void>', desc: 'Stop timers and listeners, wait for pending writes and close storage' },
        { name: 'push(operation)', returns: 'PushResult', desc: 'Queue an operation; returns { operationId, optimisticId, rollback }' },
        { name: 'batch(batchId, operations)', returns: 'string', desc: 'Queue several operations with the same batchId' },
        { name: 'remove(operationId)', returns: 'boolean', desc: 'Remove an operation; false if it was not queued' },
        { name: 'clear()', returns: 'void', desc: 'Remove all operations' },
        { name: 'getQueue()', returns: 'Operation[]', desc: 'Operations still in the queue (successful ones are removed)' },
        { name: 'getOperation(id)', returns: 'Operation | undefined', desc: 'Get one queued operation' },
        { name: 'getStatus()', returns: 'QueueStatus', desc: '{ pending, syncing, failed, total, isProcessing, isPaused, isOnline }' },
        { name: 'isPending(operationId)', returns: 'boolean', desc: 'Whether the operation has status pending' },
        { name: 'sync()', returns: 'Promise<SyncResult[]>', desc: 'Send pending operations now; concurrent calls share one run' },
        { name: 'retry(operationId)', returns: 'Promise<SyncResult>', desc: 'Send one queued operation now (rejects if it is not queued)' },
        { name: 'retryAll()', returns: 'Promise<SyncResult[]>', desc: 'Send all failed operations now' },
        { name: 'requeue(operationId)', returns: 'boolean', desc: 'Move a failed, cancelled or conflict operation back to pending' },
        { name: 'resolveConflict(operationId, resolution)', returns: 'boolean', desc: "Resolve an operation waiting for a manual decision ('server', 'client' or { merged })" },
        { name: 'pause() / resume()', returns: 'void', desc: 'Stop / restart sending; push() keeps queueing while paused' },
        { name: 'isPaused() / isOnline()', returns: 'boolean', desc: 'Current state' },
        { name: 'setOnline(online)', returns: 'void', desc: 'Override the network state (emits online/offline; useful in tests)' },
        { name: 'on(event, handler)', returns: 'Unsubscribe', desc: 'Subscribe to one event type' },
        { name: 'onAny(handler)', returns: 'Unsubscribe', desc: 'Subscribe to all events' },
        { name: 'off(event, handler)', returns: 'void', desc: 'Unsubscribe a handler' },
        { name: 'register(plugin) / unregister(name)', returns: 'Promise<void>', desc: 'Add or remove a plugin at runtime' },
        { name: 'getPlugin(name) / listPlugins()', returns: 'Plugin | undefined / PluginInfo[]', desc: 'Inspect registered plugins' },
        { name: 'configure(options) / getOptions()', returns: 'void / SyncKitConfig', desc: 'Update or read the configuration at runtime' },
      ],
      example: `// after await sync.init()
const { operationId } = sync.push({
  resource: 'todos',
  method: 'POST',
  payload: { title: 'Buy groceries' }
})

sync.on('sync-success', (event) => {
  console.log('Synced', event.operation.id, event.result)
})

const results = await sync.sync()
console.log(results.map((r) => \`\${r.operationId}: \${r.success}\`))`
    },
    {
      name: 'SyncKitConfig',
      category: 'Interface',
      description: 'Configuration options for creating a SyncKit instance',
      signature: 'interface SyncKitConfig<TPayload = unknown, TResult = unknown>',
      properties: [
        { name: 'name', type: 'string', required: true, desc: 'Instance name; namespaces the stored queue (IndexedDB database synckit-<name>)' },
        { name: 'executor', type: '(operation: Operation<TPayload>) => Promise<TResult>', required: true, desc: 'Sends one operation. Throw (ideally with a status) on failure.' },
        { name: 'storage', type: "'indexeddb' | 'localstorage' | 'memory' | StorageAdapter", required: false, desc: "Queue storage (default: 'indexeddb')" },
        { name: 'retry', type: 'Partial<RetryOptions>', required: false, desc: "{ maxAttempts: 5, backoff: 'exponential', baseDelay: 1000, maxDelay: 30000, jitter: false, jitterFactor: 0.1, retryOn? } (defaults shown)" },
        { name: 'conflictStrategy', type: "'last-write-wins' | 'server-wins' | 'client-wins' | 'manual' | 'custom'", required: false, desc: "Conflict resolution strategy (default: 'last-write-wins')" },
        { name: 'onConflict', type: '(conflict: ConflictData) => Promise<ConflictResolution>', required: false, desc: "Custom resolver; given alone it selects the 'custom' strategy" },
        { name: 'plugins', type: 'Plugin[]', required: false, desc: 'Optional plugins to register' },
        { name: 'autoSync', type: 'boolean', required: false, desc: 'Sync after push(), init(), resume() and when going online (default: true)' },
        { name: 'syncInterval', type: 'number', required: false, desc: 'Also sync every N ms while online (default: 0 = off)' },
      ],
      example: `import type { SyncKitConfig } from '@oxog/synckit'

const config: SyncKitConfig = {
  name: 'my-app',
  executor: myExecutor,
  retry: { maxAttempts: 5, baseDelay: 2000, backoff: 'exponential' },
  conflictStrategy: 'last-write-wins'
}`
    },
    {
      name: 'OperationInput',
      category: 'Interface',
      description: 'Argument of push()',
      signature: 'interface OperationInput<TPayload = unknown>',
      properties: [
        { name: 'resource', type: 'string', required: true, desc: "Resource path, e.g. 'posts' or 'users/123'" },
        { name: 'method', type: 'string', required: true, desc: 'HTTP method or custom action' },
        { name: 'payload', type: 'TPayload', required: true, desc: 'Data to send' },
        { name: 'id', type: 'string', required: false, desc: 'Custom id; pushing an id that is already queued returns the queued operation (idempotency key)' },
        { name: 'priority', type: "'critical' | 'high' | 'normal' | 'low'", required: false, desc: "Default 'normal'; waiting operations are sent by priority, FIFO within a priority" },
        { name: 'optimistic', type: 'boolean', required: false, desc: 'Marks the push as optimistic (push event flag, optimisticId in the result)' },
        { name: 'metadata', type: 'Record<string, unknown>', required: false, desc: 'Custom metadata (version / etag are used for conflict detection)' },
        { name: 'onSuccess', type: '(result: unknown) => void', required: false, desc: 'Called once the operation succeeded (kept in memory only)' },
        { name: 'onError', type: '(error: Error) => void', required: false, desc: 'Called for every failed attempt (kept in memory only)' },
      ],
      example: `const { operationId, optimisticId, rollback } = sync.push({
  resource: 'posts/123',
  method: 'PUT',
  payload: { title: 'Updated' },
  priority: 'high',
  metadata: { version: 3 },
  onSuccess: (result) => console.log('Saved', result)
})`
    },
    {
      name: 'Operation',
      category: 'Interface',
      description: 'A queued operation',
      signature: 'interface Operation<TPayload = unknown>',
      properties: [
        { name: 'id', type: 'string', required: true, desc: 'Operation id (generated unless given)' },
        { name: 'resource / method / payload', type: 'string / string / TPayload', required: true, desc: 'From the OperationInput' },
        { name: 'priority', type: "'critical' | 'high' | 'normal' | 'low'", required: true, desc: 'Priority level' },
        { name: 'status', type: "'pending' | 'syncing' | 'success' | 'failed' | 'conflict' | 'cancelled'", required: true, desc: 'Current status' },
        { name: 'attempts', type: 'number', required: true, desc: 'Number of attempts made' },
        { name: 'createdAt / updatedAt', type: 'number', required: true, desc: 'Timestamps (ms)' },
        { name: 'lastAttempt', type: 'number | null', required: true, desc: 'Time of the last attempt' },
        { name: 'lastError', type: 'string | null', required: true, desc: 'Message of the last error' },
        { name: 'batchId', type: 'string | null', required: true, desc: 'Batch identifier (batch())' },
        { name: 'metadata', type: 'Record<string, unknown>', required: true, desc: 'Custom metadata; metadata.conflict holds conflict bookkeeping' },
        { name: 'seq', type: 'number', required: false, desc: 'Enqueue sequence (keeps FIFO order across reloads)' },
        { name: 'nextRetryAt', type: 'number | null', required: false, desc: 'When the next automatic retry is scheduled' },
      ],
      example: `const op = sync.getOperation(operationId)
if (op?.status === 'failed') {
  console.log(\`\${op.attempts} attempts, last error: \${op.lastError}\`)
  if (op.nextRetryAt) console.log('next retry at', new Date(op.nextRetryAt))
}`
    },
    {
      name: 'KernelEvent',
      category: 'Interface',
      description: 'Union of all events; every event has type and timestamp',
      signature: 'type KernelEvent = PushEvent | SyncSuccessEvent | SyncErrorEvent | ConflictEvent | ...',
      properties: [
        { name: 'type', type: 'EventType', required: true, desc: 'Event type (see list below)' },
        { name: 'timestamp', type: 'number', required: true, desc: 'Event timestamp' },
      ],
      events: [
        { name: 'push', desc: '{ operation, optimistic }: operation added' },
        { name: 'remove / clear', desc: '{ operationId } / -: operation removed, queue cleared' },
        { name: 'sync-start', desc: '{ operation }: attempt started' },
        { name: 'sync-success', desc: '{ operation, result, duration }' },
        { name: 'sync-error', desc: '{ operation, error, willRetry, attempt }' },
        { name: 'retry', desc: '{ operation, attempt, nextRetryAt }: automatic retry scheduled; attempt is the number of the upcoming attempt' },
        { name: 'conflict', desc: '{ operation, serverData, localData, resolution }: resolution is null while waiting for a manual decision' },
        { name: 'queue-change', desc: '{ queue, added, removed, updated }' },
        { name: 'status-change', desc: '{ status, previousStatus }' },
        { name: 'online / offline', desc: 'Network status changed' },
        { name: 'pause / resume', desc: 'Queue processing paused / resumed' },
        { name: 'batch-start / batch-complete', desc: '{ batchId, operations } / { batchId, results, allSuccessful } (batching plugin)' },
        { name: 'storage-error', desc: '{ error }: persisting or loading the queue failed' },
      ],
      example: `sync.on('sync-error', (event) => {
  console.log(event.type)       // 'sync-error'
  console.log(event.attempt)    // 1, 2, ...
  console.log(event.willRetry)  // true if an automatic retry is scheduled
  console.log(event.timestamp)  // Date.now() when emitted
})`
    },
    {
      name: 'memoryStorage / VERSION / SyncKitKernel',
      category: 'Export',
      description: 'Other exports of @oxog/synckit: core plugin factories (queueManager, networkMonitor, indexedDBStorage, memoryStorage, retryEngine, conflictResolver), the kernel class and the version string',
      signature: "VERSION: string  // '1.1.0'",
      example: `import { VERSION, createSyncKit } from '@oxog/synckit'

console.log(VERSION) // '1.1.0'

// In tests: nothing is persisted, and the network state is set by hand
const sync = createSyncKit({ name: 'test', storage: 'memory', executor: async () => ({ ok: true }) })
await sync.init()
sync.setOnline(false)`
    },
  ]

  const filteredAPIs = apis.filter(api =>
    api.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
    api.description.toLowerCase().includes(searchQuery.toLowerCase())
  )

  return (
    <div className="space-y-6">
      {filteredAPIs.map((api) => (
        <Card key={api.name} id={api.name.toLowerCase()}>
          <CardHeader>
            <div className="flex items-start justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  {api.category === 'Function' && <Zap className="h-5 w-5 text-emerald-500" />}
                  {api.category === 'Interface' && <Code className="h-5 w-5 text-emerald-500" />}
                  {api.name}
                </CardTitle>
                <CardDescription>{api.description}</CardDescription>
              </div>
              <Badge variant="outline">{api.category}</Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <h4 className="font-semibold mb-2">Signature</h4>
              <div className="terminal-window">
              <div className="p-4">
                <pre className="text-sm text-zinc-50">
                  <code>{api.signature}</code>
                </pre>
              </div>
            </div> </div>

            {api.params && (
              <div>
                <h4 className="font-semibold mb-2">Parameters</h4>
                <div className="space-y-2">
                  {api.params.map((param) => (
                    <div key={param.name} className="border rounded-lg p-3">
                      <div className="flex items-center gap-2 mb-1">
                        <code className="text-sm font-mono text-emerald-500">{param.name}</code>
                        <code className="text-sm font-mono text-muted-foreground">{param.type}</code>
                      </div>
                      <p className="text-sm text-muted-foreground">{param.desc}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {api.properties && (
              <div>
                <h4 className="font-semibold mb-2">Properties</h4>
                <div className="space-y-2">
                  {api.properties.map((prop) => (
                    <div key={prop.name} className="border rounded-lg p-3">
                      <div className="flex items-center gap-2 mb-1">
                        <code className="text-sm font-mono text-emerald-500">{prop.name}</code>
                        <code className="text-sm font-mono text-muted-foreground">{prop.type}</code>
                        {prop.required && <Badge variant="secondary">Required</Badge>}
                      </div>
                      <p className="text-sm text-muted-foreground">{prop.desc}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {api.methods && (
              <div>
                <h4 className="font-semibold mb-2">Methods</h4>
                <div className="space-y-2">
                  {api.methods.map((method) => (
                    <div key={method.name} className="border rounded-lg p-3">
                      <div className="flex items-center gap-2 mb-1">
                        <code className="text-sm font-mono text-emerald-500">{method.name}</code>
                        <span className="text-sm text-muted-foreground">→</span>
                        <code className="text-sm font-mono text-muted-foreground">{method.returns}</code>
                      </div>
                      <p className="text-sm text-muted-foreground">{method.desc}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {api.events && (
              <div>
                <h4 className="font-semibold mb-2">Events</h4>
                <div className="space-y-2">
                  {api.events.map((event) => (
                    <div key={event.name} className="border rounded-lg p-3">
                      <div className="flex items-center gap-2 mb-1">
                        <code className="text-sm font-mono text-emerald-500">{event.name}</code>
                      </div>
                      <p className="text-sm text-muted-foreground">{event.desc}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {api.returns && (
              <div>
                <h4 className="font-semibold mb-2">Returns</h4>
                <p className="text-sm text-muted-foreground">{api.returns}</p>
              </div>
            )}

            <div>
              <h4 className="font-semibold mb-2">Example</h4>
              <div className="terminal-window">
              <div className="p-4">
                <pre className="text-sm text-zinc-50 overflow-x-auto">
                  <code>{api.example}</code>
                </pre>
              </div>
            </div> </div>
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

function PluginsAPIContent({ searchQuery }: { searchQuery: string }) {
  const plugins = [
    {
      name: 'compressionPlugin',
      description: 'Compresses operation payloads at rest with CompressionStream (gzip/deflate)',
      signature: 'compressionPlugin(options?: CompressionOptions): CompressionPlugin',
      options: [
        { name: 'algorithm', type: "'gzip' | 'deflate'", default: "'gzip'", desc: 'Compression algorithm' },
        { name: 'threshold', type: 'number', default: '1024', desc: 'Only compress payloads whose JSON is at least this many bytes' },
        { name: 'compressStorage', type: 'boolean', default: 'true', desc: 'Compress payloads in the storage adapter' },
        { name: 'compressNetwork', type: 'boolean', default: 'false', desc: 'Also compress the copy handed to the executor (your server must decompress it)' },
      ],
      example: `import { createSyncKit } from '@oxog/synckit'
import { compressionPlugin } from '@oxog/synckit/plugins'

const sync = createSyncKit({
  name: 'my-app',
  executor: myExecutor,
  plugins: [compressionPlugin({ algorithm: 'gzip', threshold: 1024 })]
})
await sync.init() // stored payloads are decompressed on load`
    },
    {
      name: 'encryptionPlugin',
      description: 'Encrypts operation payloads at rest with AES-GCM',
      signature: 'encryptionPlugin(options: EncryptionOptions): EncryptionPlugin',
      options: [
        { name: 'key', type: 'string | CryptoKey', required: true, desc: 'A CryptoKey, or a passphrase stretched with PBKDF2 (SHA-256, 100k iterations)' },
        { name: 'salt', type: 'string', desc: 'Required when key is a passphrase; should be unique per application' },
        { name: 'encryptStorage', type: 'boolean', default: 'true', desc: 'Encrypt payloads in the storage adapter' },
        { name: 'encryptNetwork', type: 'boolean', default: 'false', desc: 'Also encrypt the copy handed to the executor (your server must decrypt it)' },
      ],
      example: `import { createSyncKit } from '@oxog/synckit'
import { encryptionPlugin } from '@oxog/synckit/plugins'

const sync = createSyncKit({
  name: 'my-app',
  executor: myExecutor,
  plugins: [encryptionPlugin({ key: 'user-passphrase', salt: 'my-app-salt' })]
})
await sync.init() // rejects if stored data cannot be decrypted with this key`
    },
    {
      name: 'batchingPlugin',
      description: 'Groups pending operations and sends each group in one request',
      signature: 'batchingPlugin(options?: BatchingOptions): BatchingPlugin',
      options: [
        { name: 'maxBatchSize', type: 'number', default: '10', desc: 'Maximum operations per batch' },
        { name: 'batchWindow', type: 'number', default: '1000', desc: 'Delay (ms) after push() before the automatic sync starts, to collect operations' },
        { name: 'groupByResource', type: 'boolean', default: 'true', desc: 'Only batch operations of the same resource together' },
        { name: 'batchExecutor', type: '(operations: Operation[]) => Promise<unknown[]>', desc: 'Resolve with one result per operation (an Error marks that operation failed). Without it, batch members are sent one by one.' },
        { name: 'errorStrategy', type: "'partial' | 'all-or-nothing'", default: "'partial'", desc: 'Whether one failed operation fails the whole batch' },
      ],
      example: `import { createSyncKit } from '@oxog/synckit'
import { batchingPlugin } from '@oxog/synckit/plugins'

const sync = createSyncKit({
  name: 'my-app',
  executor: myExecutor,
  plugins: [
    batchingPlugin({
      maxBatchSize: 5,
      batchWindow: 2000,
      batchExecutor: async (operations) => {
        const res = await fetch('/api/batch', { method: 'POST', body: JSON.stringify(operations) })
        return res.json() // one result per operation, same order
      }
    })
  ]
})`
    },
    {
      name: 'backgroundSyncPlugin',
      description: 'Registers a Background Sync tag when an operation is pushed offline or an attempt fails, and syncs when the service worker posts SYNC_NOW',
      signature: 'backgroundSyncPlugin(options?: BackgroundSyncOptions): BackgroundSyncPlugin',
      options: [
        { name: 'swRegistration', type: 'ServiceWorkerRegistration', desc: 'Registration to use for sync.register()' },
        { name: 'tagPrefix', type: 'string', default: "'synckit-sync'", desc: 'Sync tag (must match setupSWHandlers({ tagPrefix }))' },
        { name: 'autoRegister', type: 'boolean', default: 'true', desc: 'Register the tag automatically' },
        { name: 'periodicSync', type: 'boolean', default: 'false', desc: 'Also register Periodic Background Sync' },
        { name: 'periodicInterval', type: 'number', default: '3600000', desc: 'Periodic sync interval (ms)' },
      ],
      example: `import { createSyncKit } from '@oxog/synckit'
import { backgroundSyncPlugin } from '@oxog/synckit/plugins'

const sync = createSyncKit({
  name: 'my-app',
  executor: myExecutor,
  plugins: [
    backgroundSyncPlugin({
      swRegistration: await navigator.serviceWorker.ready,
      tagPrefix: 'synckit-sync'
    })
  ]
})`
    },
    {
      name: 'syncUIPlugin',
      description: 'Headless UI state (progress, notifications) for your own components; it renders nothing',
      signature: 'syncUIPlugin(options?: SyncUIOptions): SyncUIPlugin',
      options: [
        { name: 'showSuccess', type: 'boolean', default: 'true', desc: 'Add a notification for successful syncs' },
        { name: 'showErrors', type: 'boolean', default: 'true', desc: 'Add a notification for errors' },
        { name: 'showRetries', type: 'boolean', default: 'false', desc: 'Add a notification for scheduled retries' },
        { name: 'notificationDuration', type: 'number', default: '5000', desc: 'Auto-dismiss after (ms)' },
        { name: 'maxNotifications', type: 'number', default: '5', desc: 'Maximum notifications kept' },
        { name: 'formatMessage', type: '(event: KernelEvent) => string | null', desc: 'Custom notification text' },
      ],
      example: `import { createSyncKit } from '@oxog/synckit'
import { syncUIPlugin, type SyncUIPlugin } from '@oxog/synckit/plugins'

const sync = createSyncKit({
  name: 'my-app',
  executor: myExecutor,
  plugins: [syncUIPlugin({ showErrors: true })]
})
await sync.init()

const ui = sync.getPlugin<SyncUIPlugin>('sync-ui')!.api
ui.subscribe((state) => {
  console.log(state.isSyncing, state.progress, state.notifications.length)
})`
    },
    {
      name: 'analyticsPlugin',
      description: 'Tracks counters, success rate, average sync time and network uptime',
      signature: 'analyticsPlugin(options?: AnalyticsOptions): AnalyticsPlugin',
      options: [
        { name: 'onEvent', type: '(event: AnalyticsEvent) => void', desc: 'Called for every tracked event ({ timestamp, type, data })' },
        { name: 'trackEvents', type: 'boolean', default: 'true', desc: 'Keep an event log' },
        { name: 'maxEvents', type: 'number', default: '1000', desc: 'Event log size' },
        { name: 'aggregationInterval', type: 'number', default: '60000', desc: 'Metrics aggregation interval (ms)' },
        { name: 'trackPerformance', type: 'boolean', default: 'true', desc: 'Track sync durations' },
      ],
      example: `import { createSyncKit } from '@oxog/synckit'
import { analyticsPlugin, type AnalyticsPlugin } from '@oxog/synckit/plugins'

const sync = createSyncKit({
  name: 'my-app',
  executor: myExecutor,
  plugins: [analyticsPlugin({ onEvent: (event) => console.log(event.type) })]
})
await sync.init()

const { totalSynced, successRate, avgSyncTime } = sync
  .getPlugin<AnalyticsPlugin>('analytics')!
  .api.getMetrics()`
    },
    {
      name: 'localStoragePlugin',
      description: "localStorage storage adapter. storage: 'localstorage' uses it with the key synckit:<name>:operations; pass it as storage to choose the key.",
      signature: 'localStoragePlugin(options?: LocalStorageOptions): LocalStoragePlugin',
      options: [
        { name: 'storageKey', type: 'string', default: "'synckit:operations'", desc: 'localStorage key' },
      ],
      example: `import { createSyncKit } from '@oxog/synckit'
import { localStoragePlugin } from '@oxog/synckit/plugins'

const sync = createSyncKit({
  name: 'my-app',
  executor: myExecutor,
  storage: localStoragePlugin({ storageKey: 'my-app-queue' })
})`
    },
  ]

  const filteredPlugins = plugins.filter(plugin =>
    plugin.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
    plugin.description.toLowerCase().includes(searchQuery.toLowerCase())
  )

  return (
    <div className="space-y-6">
      {filteredPlugins.map((plugin) => (
        <Card key={plugin.name} id={plugin.name.toLowerCase()}>
          <CardHeader>
            <div className="flex items-start justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Blocks className="h-5 w-5 text-emerald-500" />
                  {plugin.name}
                </CardTitle>
                <CardDescription>{plugin.description}</CardDescription>
              </div>
              <Badge variant="outline">Plugin</Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <h4 className="font-semibold mb-2">Signature</h4>
              <div className="terminal-window">
              <div className="p-4">
                <pre className="text-sm text-zinc-50">
                  <code>{plugin.signature}</code>
                </pre>
              </div>
            </div> </div>

            <div>
              <h4 className="font-semibold mb-2">Options</h4>
              <div className="space-y-2">
                {plugin.options.map((option) => (
                  <div key={option.name} className="border rounded-lg p-3">
                    <div className="flex items-center gap-2 mb-1">
                      <code className="text-sm font-mono text-emerald-500">{option.name}</code>
                      <code className="text-sm font-mono text-muted-foreground">{option.type}</code>
                      {option.required && <Badge variant="secondary">Required</Badge>}
                      {option.default && <Badge variant="outline">Default: {option.default}</Badge>}
                    </div>
                    <p className="text-sm text-muted-foreground">{option.desc}</p>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h4 className="font-semibold mb-2">Example</h4>
              <div className="terminal-window">
              <div className="p-4">
                <pre className="text-sm text-zinc-50 overflow-x-auto">
                  <code>{plugin.example}</code>
                </pre>
              </div>
            </div> </div>
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

function AdaptersAPIContent({ searchQuery }: { searchQuery: string }) {
  const adapters = [
    {
      framework: 'React',
      icon: '⚛️',
      items: [
        {
          name: 'SyncKitProvider',
          type: 'Component',
          description: 'Creates, initializes and (on unmount) destroys one SyncKit instance; children render after init()',
          props: [
            { name: 'config', type: 'SyncKitConfig', required: true, desc: 'Same options as createSyncKit (read once; later changes are ignored)' },
            { name: 'plugins', type: 'Plugin[]', desc: 'Extra plugins, appended to config.plugins' },
            { name: 'fallback', type: 'ReactNode', desc: 'Rendered until init() finishes (default: null)' },
            { name: 'onError', type: '(error: Error) => void', desc: 'Called if creating or initializing fails' },
            { name: 'children', type: 'ReactNode', required: true, desc: 'Child components' },
          ],
          example: `import { SyncKitProvider } from '@oxog/synckit/react'

export const Root = () => (
  <SyncKitProvider
    config={{ name: 'my-app', storage: 'indexeddb', executor: myExecutor }}
    fallback={<p>Loading...</p>}
  >
    <App />
  </SyncKitProvider>
)`
        },
        {
          name: 'useSync',
          type: 'Hook',
          description: 'Instance methods and state',
          returns: '{ push, remove, retry, retryAll, requeue, resolveConflict, pause, resume, clear, sync, batch, isOnline: boolean, isPaused: boolean }',
          example: `import { useSync } from '@oxog/synckit/react'

export function AddItem() {
  const { push } = useSync()

  const addItem = () => {
    push({
      resource: 'items',
      method: 'POST',
      payload: { name: 'New item' }
    })
  }

  return <button onClick={addItem}>Add</button>
}`
        },
        {
          name: 'useSyncStatus',
          type: 'Hook',
          description: 'Queue status, updated on status-change',
          returns: 'QueueStatus: { pending, syncing, failed, total, isProcessing, isPaused, isOnline }',
          example: `import { useSyncStatus } from '@oxog/synckit/react'

export function SyncIndicator() {
  const { isProcessing, pending } = useSyncStatus()
  return <span>{isProcessing ? 'Syncing...' : \`\${pending} pending\`}</span>
}`
        },
        {
          name: 'useSyncQueue',
          type: 'Hook',
          description: 'The queued operations',
          returns: 'Operation[]',
          example: `import { useSyncQueue } from '@oxog/synckit/react'

export function QueueStatus() {
  const queue = useSyncQueue()
  const failed = queue.filter((op) => op.status === 'failed').length
  return <div>Queued: {queue.length}, failed: {failed}</div>
}`
        },
        {
          name: 'useSyncOperation',
          type: 'Hook',
          description: 'One queued operation by id',
          returns: 'Operation | undefined (undefined once it left the queue)',
          example: `import { useSyncOperation } from '@oxog/synckit/react'

export function OpStatus({ id }: { id: string }) {
  const op = useSyncOperation(id)
  return <span>{op?.status ?? 'done'}</span>
}`
        },
        {
          name: 'useOnline',
          type: 'Hook',
          description: 'Monitor online status',
          returns: 'boolean',
          example: `import { useOnline } from '@oxog/synckit/react'

export function OnlineIndicator() {
  const isOnline = useOnline()
  return <div>{isOnline ? 'Online' : 'Offline'}</div>
}`
        },
      ]
    },
    {
      framework: 'Vue',
      icon: '💚',
      items: [
        {
          name: 'createSyncKit',
          type: 'Plugin',
          description: 'Vue plugin: provides the instance to components and initializes it (autoInit, default true); destroyed on app.unmount()',
          returns: '{ install(app), kernel }',
          example: `import { createApp } from 'vue'
import { createSyncKit } from '@oxog/synckit/vue'
import App from './App.vue'

const app = createApp(App)
const synckit = createSyncKit({ name: 'my-app', executor: myExecutor })
app.use(synckit)
app.mount('#app')

// synckit.kernel is the SyncKit instance`
        },
        {
          name: 'useSync',
          type: 'Composable',
          description: 'Instance methods',
          returns: '{ kernel, push, remove, clear, retry, retryAll, sync, resolveConflict, pause, resume, isPaused: Ref<boolean> }',
          example: `import { useSync } from '@oxog/synckit/vue'

const { push } = useSync()

push({
  resource: 'items',
  method: 'POST',
  payload: { name: 'New item' }
})`
        },
        {
          name: 'useSyncStatus',
          type: 'Composable',
          description: 'Queue counters',
          returns: '{ pending, syncing, failed, total: Ref<number>, isIdle, hasErrors: ComputedRef<boolean> }',
          example: `import { useSyncStatus } from '@oxog/synckit/vue'

const { pending, isIdle, hasErrors } = useSyncStatus()`
        },
        {
          name: 'useSyncQueue',
          type: 'Composable',
          description: 'Queued operations',
          returns: '{ operations: Ref<Operation[]>, pendingOperations, syncingOperations, failedOperations: ComputedRef<Operation[]> }',
          example: `import { useSyncQueue } from '@oxog/synckit/vue'

const { operations, failedOperations } = useSyncQueue()`
        },
        {
          name: 'useSyncOperation',
          type: 'Composable',
          description: 'One queued operation by id (string or Ref)',
          returns: '{ operation: Ref<Operation | null>, isLoading, hasError, isSuccess: ComputedRef<boolean> }',
          example: `import { useSyncOperation } from '@oxog/synckit/vue'

const { operation, isLoading, hasError } = useSyncOperation('op-id')`
        },
        {
          name: 'useOnline',
          type: 'Composable',
          description: 'Network status',
          returns: '{ isOnline: Ref<boolean>, networkType: Ref<string | null>, effectiveType: Ref<string | null> }',
          example: `import { useOnline } from '@oxog/synckit/vue'

const { isOnline } = useOnline()`
        },
      ]
    },
    {
      framework: 'Svelte',
      icon: '🔥',
      items: [
        {
          name: 'createSyncStore',
          type: 'Store',
          description: 'Creates and initializes an instance',
          returns: 'SyncStore: { kernel, ready, push, remove, clear, sync, retry, retryAll, resolveConflict, pause, resume, isPaused: Readable<boolean>, destroy }',
          example: `import { createSyncStore } from '@oxog/synckit/svelte'

export const sync = createSyncStore({
  name: 'my-app',
  executor: myExecutor
})

await sync.ready
sync.push({ resource: 'items', method: 'POST', payload: { name: 'New item' } })`
        },
        {
          name: 'createStatusStore',
          type: 'Store',
          description: 'Queue counters',
          returns: 'Readable<{ pending, syncing, failed, total: number, isIdle, hasErrors: boolean }>',
          example: `import { createStatusStore } from '@oxog/synckit/svelte'
import { sync } from './stores'

export const status = createStatusStore(sync.kernel)

// In components: $status.pending, $status.isIdle`
        },
        {
          name: 'createQueueStore',
          type: 'Store',
          description: 'Queued operations',
          returns: 'Readable<{ operations, pending, syncing, failed: Operation[] }>',
          example: `import { createQueueStore } from '@oxog/synckit/svelte'
import { sync } from './stores'

export const queue = createQueueStore(sync.kernel)

// In components: $queue.pending.length`
        },
        {
          name: 'createOnlineStore',
          type: 'Store',
          description: 'Network status',
          returns: 'Readable<{ isOnline: boolean, networkType: string | null, effectiveType: string | null }>',
          example: `import { createOnlineStore } from '@oxog/synckit/svelte'
import { sync } from './stores'

export const online = createOnlineStore(sync.kernel)

// In components: $online.isOnline`
        },
        {
          name: 'createOperationStore',
          type: 'Store',
          description: 'One queued operation by id',
          returns: 'Readable<Operation | null>',
          example: `import { createOperationStore } from '@oxog/synckit/svelte'
import { sync } from './stores'

export const op = createOperationStore(sync.kernel, 'op-id')`
        },
      ]
    },
  ]

  return (
    <div className="space-y-8">
      {adapters.map((adapter) => (
        <div key={adapter.framework}>
          <h2 className="text-2xl font-bold mb-4 flex items-center gap-2">
            <span>{adapter.icon}</span>
            {adapter.framework}
          </h2>
          <div className="space-y-6">
            {adapter.items
              .filter(item =>
                item.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
                item.description.toLowerCase().includes(searchQuery.toLowerCase())
              )
              .map((item) => (
                <Card key={item.name} id={`${adapter.framework}-${item.name}`.toLowerCase()}>
                  <CardHeader>
                    <div className="flex items-start justify-between">
                      <div>
                        <CardTitle>{item.name}</CardTitle>
                        <CardDescription>{item.description}</CardDescription>
                      </div>
                      <Badge variant="outline">{item.type}</Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {item.props && (
                      <div>
                        <h4 className="font-semibold mb-2">Props</h4>
                        <div className="space-y-2">
                          {item.props.map((prop) => (
                            <div key={prop.name} className="border rounded-lg p-3">
                              <div className="flex items-center gap-2 mb-1">
                                <code className="text-sm font-mono text-emerald-500">{prop.name}</code>
                                <code className="text-sm font-mono text-muted-foreground">{prop.type}</code>
                                {prop.required && <Badge variant="secondary">Required</Badge>}
                              </div>
                              <p className="text-sm text-muted-foreground">{prop.desc}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {item.returns && (
                      <div>
                        <h4 className="font-semibold mb-2">Returns</h4>
                        <code className="text-sm font-mono text-muted-foreground">{item.returns}</code>
                      </div>
                    )}

                    <div>
                      <h4 className="font-semibold mb-2">Example</h4>
                      <div className="terminal-window">
              <div className="p-4">
                <pre className="text-sm text-zinc-50 overflow-x-auto">
                          <code>{item.example}</code>
                </pre>
              </div>
            </div> </div>
                  </CardContent>
                </Card>
              ))}
          </div>
        </div>
      ))}
    </div>
  )
}

function ServiceWorkerAPIContent({ searchQuery }: { searchQuery: string }) {
  const swAPIs = [
    {
      name: 'registerServiceWorker',
      description: 'Register a service worker (page side). Resolves with null when service workers are unsupported or registration failed.',
      signature: 'registerServiceWorker(options?: SWRegistrationOptions): Promise<ServiceWorkerRegistration | null>',
      options: [
        { name: 'swPath', type: 'string', default: "'/sw.js'", desc: 'Service worker file path' },
        { name: 'scope', type: 'string', default: "'/'", desc: 'Service worker scope' },
        { name: 'updateViaCache', type: "'imports' | 'all' | 'none'", default: "'none'", desc: 'HTTP cache use for updates' },
        { name: 'onRegistered', type: '(registration: ServiceWorkerRegistration) => void', desc: 'Success callback' },
        { name: 'onError', type: '(error: Error) => void', desc: 'Error callback' },
        { name: 'onUpdateFound / onUpdated', type: '(registration: ServiceWorkerRegistration) => void', desc: 'Update callbacks' },
        { name: 'autoUpdateInterval', type: 'number', desc: 'Check for updates every N ms' },
      ],
      example: `import { registerServiceWorker } from '@oxog/synckit/sw'

const registration = await registerServiceWorker({
  swPath: '/sw.js',
  scope: '/',
  onRegistered: (reg) => console.log('SW registered', reg.scope),
  onError: (error) => console.error('Failed:', error)
})`
    },
    {
      name: 'setupSWHandlers',
      description: 'Install sync, periodicsync and message listeners (service worker side). Handles SKIP_WAITING and CLAIM_CLIENTS messages.',
      signature: 'setupSWHandlers(options?: SWHandlerOptions): void',
      options: [
        { name: 'tagPrefix', type: 'string', default: "'synckit-sync'", desc: 'Only sync events whose tag starts with this are handled' },
        { name: 'onSync', type: '(event: SyncEvent) => Promise<void> | void', desc: 'Sync handler; a rejection makes the browser retry later' },
        { name: 'onPeriodicSync', type: '(event: PeriodicSyncEvent) => Promise<void> | void', desc: 'Periodic sync handler' },
        { name: 'onMessage', type: '(event: ExtendableMessageEventLike) => Promise<void> | void', desc: 'Handler for other messages from pages' },
        { name: 'enableLogging', type: 'boolean', default: 'false', desc: 'Log events to the console' },
      ],
      example: `// sw.ts
import { setupSWHandlers, createDefaultSyncHandler } from '@oxog/synckit/sw'

setupSWHandlers({
  onSync: createDefaultSyncHandler(sendOperations, { dbName: 'synckit-my-app' })
})`
    },
    {
      name: 'createDefaultSyncHandler',
      description: 'Sync handler that sends the operations stored by the IndexedDB storage plugin. If a page is open it asks the page to sync instead (deferToOpenClients).',
      signature: 'createDefaultSyncHandler(executor: (operations: unknown[]) => Promise<unknown[]>, options?: DefaultSyncHandlerOptions): SyncEventHandler',
      options: [
        { name: 'dbName', type: 'string', default: "'synckit'", desc: "IndexedDB database; createSyncKit({ name }) uses 'synckit-<name>'" },
        { name: 'storeName', type: 'string', default: "'operations'", desc: 'Object store name' },
        { name: 'deferToOpenClients', type: 'boolean', default: 'true', desc: 'Post SYNC_NOW to open pages instead of sending from the service worker' },
      ],
      example: `import { createDefaultSyncHandler } from '@oxog/synckit/sw'

// One result per operation, in order; an Error keeps that operation queued
const onSync = createDefaultSyncHandler(async (operations) => {
  const res = await fetch('/api/batch', { method: 'POST', body: JSON.stringify(operations) })
  if (!res.ok) return operations.map(() => new Error(\`HTTP \${res.status}\`))
  return res.json()
}, { dbName: 'synckit-my-app' })`
    },
    {
      name: 'processSyncQueue',
      description: 'What createDefaultSyncHandler runs: send the stored queue once and report the outcome',
      signature: 'processSyncQueue(executor, options?: DefaultSyncHandlerOptions): Promise<{ deferred: boolean; synced: string[]; failed: string[]; results: unknown[] }>',
      example: `import { processSyncQueue } from '@oxog/synckit/sw'

const { synced, failed } = await processSyncQueue(sendOperations, {
  dbName: 'synckit-my-app',
  deferToOpenClients: false
})`
    },
    {
      name: 'messageAllClients',
      description: 'Post a message to all window clients (service worker side)',
      signature: 'messageAllClients(message: SWMessage): Promise<void>',
      example: `import { messageAllClients } from '@oxog/synckit/sw'

// SWMessage types: SKIP_WAITING, CLAIM_CLIENTS, SYNC_NOW, SYNC_COMPLETE,
// SYNC_ERROR, GET_QUEUE, QUEUE_RESPONSE
await messageAllClients({ type: 'SYNC_NOW' })`
    },
    {
      name: 'generateServiceWorker',
      description: 'Generate the source of a standalone service worker (also available as SERVICE_WORKER_TEMPLATE)',
      signature: 'generateServiceWorker(options?: { tagPrefix?: string; apiEndpoint?: string; enableLogging?: boolean; dbName?: string; customCode?: string }): string',
      example: `import { generateServiceWorker } from '@oxog/synckit/sw'

// The generated module imports '@oxog/synckit/sw' (bundle it as your sw.js)
// and POSTs each stored operation as JSON to apiEndpoint (default '/api/sync')
const source = generateServiceWorker({ apiEndpoint: '/api/sync', dbName: 'synckit-my-app' })`
    },
  ]

  const filteredAPIs = swAPIs.filter(api =>
    api.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
    api.description.toLowerCase().includes(searchQuery.toLowerCase())
  )

  return (
    <div className="space-y-6">
      {filteredAPIs.map((api) => (
        <Card key={api.name} id={api.name.toLowerCase()}>
          <CardHeader>
            <div className="flex items-start justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Package className="h-5 w-5 text-emerald-500" />
                  {api.name}
                </CardTitle>
                <CardDescription>{api.description}</CardDescription>
              </div>
              <Badge variant="outline">Service Worker</Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <h4 className="font-semibold mb-2">Signature</h4>
              <div className="terminal-window">
              <div className="p-4">
                <pre className="text-sm text-zinc-50 overflow-x-auto">
                  <code>{api.signature}</code>
                </pre>
              </div>
            </div> </div>

            {api.options && (
              <div>
                <h4 className="font-semibold mb-2">Options</h4>
                <div className="space-y-2">
                  {api.options.map((option) => (
                    <div key={option.name} className="border rounded-lg p-3">
                      <div className="flex items-center gap-2 mb-1">
                        <code className="text-sm font-mono text-emerald-500">{option.name}</code>
                        <code className="text-sm font-mono text-muted-foreground">{option.type}</code>
                        {option.default && <Badge variant="outline">Default: {option.default}</Badge>}
                      </div>
                      <p className="text-sm text-muted-foreground">{option.desc}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <h4 className="font-semibold mb-2">Example</h4>
              <div className="terminal-window">
              <div className="p-4">
                <pre className="text-sm text-zinc-50 overflow-x-auto">
                  <code>{api.example}</code>
                </pre>
              </div>
            </div> </div>
          </CardContent>
        </Card>
      ))}
    </div>
  )
}
