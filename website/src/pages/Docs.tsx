import { useEffect, type ReactNode } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Package, Zap, Code, Settings, Database, RefreshCw, Shield, Layers } from 'lucide-react'

const sections = [
  {
    id: 'getting-started',
    slug: 'getting-started',
    title: 'Getting Started',
    icon: <Zap className="h-4 w-4" />,
    subsections: ['Installation', 'Quick Start', 'Basic Usage']
  },
  {
    id: 'core-concepts',
    slug: 'concepts',
    title: 'Core Concepts',
    icon: <Layers className="h-4 w-4" />,
    subsections: ['Architecture', 'Plugins', 'Events', 'Operations']
  },
  {
    id: 'guides',
    slug: 'guides',
    title: 'Guides',
    icon: <Settings className="h-4 w-4" />,
    subsections: ['Configuration', 'Storage', 'Retry Logic', 'Conflict Resolution', 'Service Workers']
  },
  {
    id: 'framework-integration',
    slug: 'frameworks',
    title: 'Framework Integration',
    icon: <Code className="h-4 w-4" />,
    subsections: ['React', 'Vue', 'Svelte']
  }
]

// Old/alternative URLs (e.g. links in the README) that map onto a section
const slugAliases: Record<string, string> = {
  plugins: 'concepts',
  'core-concepts': 'concepts',
  'framework-integration': 'frameworks',
}

function CodeBlock({ children }: { children: string }) {
  return (
    <div className="terminal-window">
      <div className="p-4">
        <pre className="text-sm text-zinc-50 overflow-x-auto">
          <code>{children}</code>
        </pre>
      </div>
    </div>
  )
}

function InlineCode({ children }: { children: ReactNode }) {
  return <code className="font-mono text-sm text-emerald-400">{children}</code>
}

export function Docs() {
  const location = useLocation()
  const navigate = useNavigate()

  const rawSlug = location.pathname.replace(/^\/docs\/?/, '').split('/')[0] || 'getting-started'
  const slug = slugAliases[rawSlug] ?? rawSlug
  const activeSection = (sections.find((s) => s.slug === slug) ?? sections[0]).id

  // Scroll to #anchor after switching sections (React Router does not do this)
  useEffect(() => {
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView()
  }, [location.pathname, location.hash])

  if (rawSlug === 'api') return <Navigate to="/api" replace />
  if (rawSlug === 'playground') return <Navigate to="/playground" replace />

  return (
    <div className="container flex-1 items-start md:grid md:grid-cols-[220px_minmax(0,1fr)] md:gap-6 lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-10 py-8">
      {/* Sidebar */}
      <aside className="fixed top-14 z-30 -ml-2 hidden h-[calc(100vh-3.5rem)] w-full shrink-0 md:sticky md:block">
        <ScrollArea className="h-full py-6 pr-6 lg:py-8">
          <div className="space-y-4">
            {sections.map((section) => (
              <div key={section.id}>
                <button
                  onClick={() => navigate(`/docs/${section.slug}`)}
                  className={`flex items-center gap-2 text-sm font-semibold mb-2 w-full font-mono uppercase tracking-tight ${
                    activeSection === section.id ? 'text-emerald-400' : 'text-neutral-400 hover:text-emerald-400'
                  } transition-colors`}
                >
                  {section.icon}
                  {section.title}
                </button>
                <div className="ml-6 space-y-1">
                  {section.subsections.map((subsection) => (
                    <a
                      key={subsection}
                      href={`/docs/${section.slug}#${subsection.toLowerCase().replace(/\s+/g, '-')}`}
                      onClick={(e) => {
                        if (activeSection !== section.id) {
                          e.preventDefault()
                          navigate(`/docs/${section.slug}#${subsection.toLowerCase().replace(/\s+/g, '-')}`)
                        }
                      }}
                      className="block text-sm text-neutral-500 hover:text-emerald-400 transition-colors py-1 font-mono"
                    >
                      <span className="text-blue-400 mr-1">./</span>{subsection}
                    </a>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </ScrollArea>
      </aside>

      {/* Main Content */}
      <main className="relative py-6 lg:gap-10 lg:py-8 xl:grid xl:grid-cols-[1fr_300px]">
        <div className="mx-auto w-full min-w-0">
          {activeSection === 'getting-started' && <GettingStartedContent />}
          {activeSection === 'core-concepts' && <CoreConceptsContent />}
          {activeSection === 'guides' && <GuidesContent />}
          {activeSection === 'framework-integration' && <FrameworkIntegrationContent />}
        </div>

        {/* Table of Contents - Right Sidebar */}
        <div className="hidden text-sm xl:block">
          <div className="sticky top-16 -mt-10 pt-4">
            <ScrollArea className="pb-10">
              <div className="sticky top-16 -mt-10 h-[calc(100vh-3.5rem)] py-12">
                <p className="font-medium mb-4">On This Page</p>
                <div className="space-y-2 text-muted-foreground">
                  {sections.find(s => s.id === activeSection)?.subsections.map((subsection) => (
                    <a
                      key={subsection}
                      href={`#${subsection.toLowerCase().replace(/\s+/g, '-')}`}
                      className="block hover:text-foreground transition-colors"
                    >
                      {subsection}
                    </a>
                  ))}
                </div>
              </div>
            </ScrollArea>
          </div>
        </div>
      </main>
    </div>
  )
}

function GettingStartedContent() {
  return (
    <div className="space-y-12">
      <div>
        <h1 className="text-4xl font-bold mb-4">Getting Started</h1>
        <p className="text-lg text-muted-foreground">
          Learn how to install and use SyncKit in your application.
        </p>
      </div>

      <section id="installation">
        <h2 className="text-3xl font-bold mb-4 flex items-center gap-2">
          <Package className="h-6 w-6" />
          Installation
        </h2>
        <p className="mb-4">Install SyncKit using your preferred package manager:</p>
        <Tabs defaultValue="npm" className="w-full">
          <TabsList className="bg-neutral-900 border border-neutral-800">
            <TabsTrigger value="npm" className="font-mono data-[state=active]:bg-emerald-500/10 data-[state=active]:text-emerald-400">npm</TabsTrigger>
            <TabsTrigger value="yarn" className="font-mono data-[state=active]:bg-emerald-500/10 data-[state=active]:text-emerald-400">yarn</TabsTrigger>
            <TabsTrigger value="pnpm" className="font-mono data-[state=active]:bg-emerald-500/10 data-[state=active]:text-emerald-400">pnpm</TabsTrigger>
          </TabsList>
          {[
            { value: 'npm', cmd: 'npm', verb: 'install' },
            { value: 'yarn', cmd: 'yarn', verb: 'add' },
            { value: 'pnpm', cmd: 'pnpm', verb: 'add' },
          ].map((pm) => (
            <TabsContent key={pm.value} value={pm.value}>
              <div className="terminal-window">
                <div className="terminal-header">
                  <div className="terminal-dot bg-red-500"></div>
                  <div className="terminal-dot bg-yellow-500"></div>
                  <div className="terminal-dot bg-green-500"></div>
                  <span className="text-xs text-neutral-500 font-mono ml-2">~/terminal</span>
                </div>
                <div className="p-4">
                  <pre className="text-sm">
                    <code><span className="text-emerald-400">$</span> <span className="text-blue-400">{pm.cmd}</span> {pm.verb} @oxog/synckit</code>
                  </pre>
                </div>
              </div>
            </TabsContent>
          ))}
        </Tabs>
        <p className="mt-4 text-sm text-muted-foreground">
          Entry points: <InlineCode>@oxog/synckit</InlineCode>, <InlineCode>@oxog/synckit/plugins</InlineCode>,{' '}
          <InlineCode>@oxog/synckit/sw</InlineCode>, <InlineCode>@oxog/synckit/react</InlineCode>,{' '}
          <InlineCode>@oxog/synckit/vue</InlineCode> and <InlineCode>@oxog/synckit/svelte</InlineCode>. React, Vue and
          Svelte are optional peer dependencies; the package has no runtime dependencies. Node.js 18 or newer.
        </p>
      </section>

      <Separator />

      <section id="quick-start">
        <h2 className="text-3xl font-bold mb-4">Quick Start</h2>
        <p className="mb-4">Create a SyncKit instance, initialize it, and push operations:</p>
        <div className="terminal-window mb-6">
          <div className="terminal-header">
            <div className="terminal-dot bg-red-500"></div>
            <div className="terminal-dot bg-yellow-500"></div>
            <div className="terminal-dot bg-green-500"></div>
            <span className="text-xs text-neutral-500 font-mono ml-2">~/quick-start.ts</span>
          </div>
          <div className="p-6">
            <pre className="text-sm overflow-x-auto">
              <code className="language-typescript">{`import { createSyncKit } from '@oxog/synckit'

const sync = createSyncKit({
  name: 'my-app',
  storage: 'indexeddb', // default; the queue is stored in the "synckit-my-app" database
  executor: async (operation) => {
    const response = await fetch(\`/api/\${operation.resource}\`, {
      method: operation.method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(operation.payload)
    })
    if (!response.ok) {
      // A structured status lets SyncKit decide whether to retry
      // (4xx except 408/429 are not retried; 409 is treated as a conflict)
      throw Object.assign(new Error(\`HTTP \${response.status}\`), { status: response.status })
    }
    return response.json()
  }
})

// Load the persisted queue and start watching the network
await sync.init()

// Queue an operation: it is sent right away when online, otherwise after reconnecting
const { operationId } = sync.push({
  resource: 'todos',
  method: 'POST',
  payload: { title: 'Buy groceries', completed: false }
})`}</code>
            </pre>
          </div>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>What happens here?</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <p><strong>1. Create:</strong> <InlineCode>createSyncKit()</InlineCode> registers the core plugins (queue, network monitor, storage, retry engine, conflict resolver).</p>
            <p><strong>2. Init:</strong> <InlineCode>init()</InlineCode> loads the persisted queue from storage and starts listening for online/offline changes. Call it before <InlineCode>push()</InlineCode>.</p>
            <p><strong>3. Push:</strong> the operation is stored and, while online, sent through your executor. Successful operations leave the queue; failed ones are retried with backoff.</p>
          </CardContent>
        </Card>
      </section>

      <Separator />

      <section id="basic-usage">
        <h2 className="text-3xl font-bold mb-4">Basic Usage</h2>
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Listening to Events</CardTitle>
              <CardDescription>Every <InlineCode>on()</InlineCode> call returns an unsubscribe function</CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`const unsubscribe = sync.on('sync-success', (event) => {
  console.log('Synced', event.operation.id, event.result)
})

sync.on('sync-error', (event) => {
  console.error(\`Attempt \${event.attempt} failed: \${event.error.message}\`, event.willRetry ? '(will retry)' : '')
})

sync.on('status-change', ({ status }) => {
  console.log(\`\${status.pending} pending, \${status.failed} failed\`)
})

// Listen to all events
sync.onAny((event) => console.log(event.type))

unsubscribe()`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Managing Operations</CardTitle>
              <CardDescription>Control your queued operations</CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`const { pending, syncing, failed, total, isPaused, isOnline } = sync.getStatus()
const queue = sync.getQueue()  // operations still in the queue (successful ones are removed)

sync.pause()                   // stop sending (push() keeps queueing)
sync.resume()

await sync.sync()              // send pending operations now
await sync.retryAll()          // send all failed operations now
sync.requeue(operationId)      // move a failed/cancelled/conflict operation back to pending
await sync.retry(operationId)  // send one queued operation now (rejects if it is not queued)

sync.remove(operationId)       // true if it was queued
sync.clear()                   // drop the whole queue`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Callbacks, Priority and Idempotency</CardTitle>
              <CardDescription>Options of <InlineCode>push()</InlineCode></CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`const { operationId, rollback } = sync.push({
  id: 'save-post-123',          // optional; pushing an id that is already queued returns the queued operation
  resource: 'posts/123',
  method: 'PUT',
  payload: { title: 'New title' },
  priority: 'high',             // orders the waiting queue: 'critical' > 'high' > 'normal' (default) > 'low'
  optimistic: true,
  onSuccess: (result) => console.log('Saved', result),
  onError: (error) => console.error('Attempt failed', error) // called for every failed attempt
})

// rollback() removes the operation from the queue (and cancels its retries).
// Reverting your own optimistic UI state is up to you.
undoButton.addEventListener('click', () => rollback())`}</CodeBlock>
            </CardContent>
          </Card>
        </div>
      </section>
    </div>
  )
}

function CoreConceptsContent() {
  return (
    <div className="space-y-12">
      <div>
        <h1 className="text-4xl font-bold mb-4">Core Concepts</h1>
        <p className="text-lg text-muted-foreground">
          Understand the architecture and fundamental concepts of SyncKit.
        </p>
      </div>

      <section id="architecture">
        <h2 className="text-3xl font-bold mb-4 flex items-center gap-2">
          <Layers className="h-6 w-6" />
          Architecture
        </h2>
        <p className="mb-6">
          SyncKit uses a micro-kernel architecture. The kernel coordinates the sync loop, the event bus and the
          plugin registry; queueing, network detection, storage, retries and conflict resolution are plugins.
        </p>
        <div className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Micro-Kernel</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-muted-foreground">
                <InlineCode>SyncKitKernel</InlineCode> owns the queue lifecycle, the event bus and the plugin registry.
                <InlineCode> createSyncKit()</InlineCode> creates a kernel and registers the five core plugins for you.
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Plugin System</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-muted-foreground">
                Plugins hook into the lifecycle (<InlineCode>beforePush</InlineCode>, <InlineCode>beforeSync</InlineCode>,{' '}
                <InlineCode>beforePersist</InlineCode>, <InlineCode>onConflict</InlineCode>, ...), expose an API and listen
                to events. Optional plugins live in <InlineCode>@oxog/synckit/plugins</InlineCode>.
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Event-Driven</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-muted-foreground">
                The kernel and plugins communicate through a publish-subscribe event bus that your code can subscribe to as well.
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Zero Dependencies</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-muted-foreground">
                No runtime dependencies. Uses platform APIs: IndexedDB, localStorage, CompressionStream, Web Crypto and the
                Background Sync API. The network layer is your <InlineCode>executor</InlineCode>.
              </p>
            </CardContent>
          </Card>
        </div>
      </section>

      <Separator />

      <section id="plugins">
        <h2 className="text-3xl font-bold mb-4">Plugins</h2>
        <p className="mb-6">SyncKit includes core plugins and optional plugins:</p>

        <div className="space-y-4 mb-6">
          <h3 className="text-xl font-semibold">Core Plugins (registered by createSyncKit)</h3>
          <div className="grid gap-3">
            {[
              { name: 'Queue Manager', desc: 'Priority queue: waiting operations are sent critical > high > normal > low, FIFO within a priority' },
              { name: 'Network Monitor', desc: 'Online/offline detection (only an explicit navigator.onLine === false means offline)' },
              { name: 'Storage', desc: "IndexedDB by default; 'localstorage', 'memory' or your own StorageAdapter via the storage option" },
              { name: 'Retry Engine', desc: 'Automatic retry with exponential, linear, fibonacci or custom backoff' },
              { name: 'Conflict Resolver', desc: 'Conflict detection and five resolution strategies' }
            ].map((plugin) => (
              <Card key={plugin.name}>
                <CardHeader>
                  <CardTitle className="text-base">{plugin.name}</CardTitle>
                  <CardDescription>{plugin.desc}</CardDescription>
                </CardHeader>
              </Card>
            ))}
          </div>
        </div>

        <div className="space-y-4">
          <h3 className="text-xl font-semibold">Optional Plugins</h3>
          <div className="grid gap-3">
            {[
              { name: 'localStoragePlugin', desc: 'localStorage storage adapter (same as storage: \'localstorage\', with a custom key)' },
              { name: 'batchingPlugin', desc: 'Groups pending operations and sends them through a batchExecutor' },
              { name: 'compressionPlugin', desc: 'Compresses payloads at rest with gzip/deflate (CompressionStream)' },
              { name: 'encryptionPlugin', desc: 'Encrypts payloads at rest with AES-GCM (PBKDF2-derived key)' },
              { name: 'backgroundSyncPlugin', desc: 'Registers Background Sync tags for the service worker helpers' },
              { name: 'syncUIPlugin', desc: 'Headless UI state (progress, notifications); renders nothing' },
              { name: 'analyticsPlugin', desc: 'Counters, success rate, average sync time and network uptime' }
            ].map((plugin) => (
              <Card key={plugin.name}>
                <CardHeader>
                  <CardTitle className="text-base font-mono">{plugin.name}</CardTitle>
                  <CardDescription>{plugin.desc}</CardDescription>
                </CardHeader>
              </Card>
            ))}
          </div>
        </div>
      </section>

      <Separator />

      <section id="events">
        <h2 className="text-3xl font-bold mb-4">Events</h2>
        <p className="mb-4">
          Subscribe with <InlineCode>sync.on(type, handler)</InlineCode>. Every event has <InlineCode>type</InlineCode> and{' '}
          <InlineCode>timestamp</InlineCode>; the other fields are:
        </p>
        <CodeBlock>{`// Queue
'push'            { operation, optimistic }
'remove'          { operationId }
'clear'
'queue-change'    { queue, added, removed, updated }
'status-change'   { status, previousStatus }

// Sync lifecycle
'sync-start'      { operation }
'sync-success'    { operation, result, duration }
'sync-error'      { operation, error, willRetry, attempt }
'retry'           { operation, attempt, nextRetryAt }  // attempt = number of the upcoming attempt
'conflict'        { operation, serverData, localData, resolution }  // resolution null = waiting (manual)

// Network and control
'online' / 'offline'
'pause' / 'resume'

// Plugins and storage
'batch-start'     { batchId, operations }               // batchingPlugin
'batch-complete'  { batchId, results, allSuccessful }   // batchingPlugin
'storage-error'   { error }                             // persisting the queue failed`}</CodeBlock>
      </section>

      <Separator />

      <section id="operations">
        <h2 className="text-3xl font-bold mb-4">Operations</h2>
        <p className="mb-4">
          <InlineCode>push()</InlineCode> turns an <InlineCode>OperationInput</InlineCode> into a queued{' '}
          <InlineCode>Operation</InlineCode>:
        </p>
        <CodeBlock>{`interface Operation<TPayload = unknown> {
  id: string                       // generated unless you pass one
  resource: string                 // e.g. 'posts', 'users/123'
  method: string                   // HTTP method or custom action
  payload: TPayload
  priority: 'critical' | 'high' | 'normal' | 'low'
  status: 'pending' | 'syncing' | 'success' | 'failed' | 'conflict' | 'cancelled'
  createdAt: number
  updatedAt: number
  attempts: number                 // attempts made so far
  lastAttempt: number | null
  lastError: string | null
  batchId: string | null
  metadata: Record<string, unknown>
  seq?: number                     // enqueue order, keeps FIFO across reloads
  nextRetryAt?: number | null      // set while an automatic retry is scheduled
}`}</CodeBlock>
      </section>
    </div>
  )
}

function GuidesContent() {
  return (
    <div className="space-y-12">
      <div>
        <h1 className="text-4xl font-bold mb-4">Guides</h1>
        <p className="text-lg text-muted-foreground">
          In-depth guides for configuring and using SyncKit features.
        </p>
      </div>

      <section id="configuration">
        <h2 className="text-3xl font-bold mb-4 flex items-center gap-2">
          <Settings className="h-6 w-6" />
          Configuration
        </h2>
        <p className="mb-4">All options of <InlineCode>createSyncKit()</InlineCode> (values shown are the defaults where one exists):</p>
        <div className="mb-6">
          <CodeBlock>{`import { createSyncKit } from '@oxog/synckit'

const sync = createSyncKit({
  // Required
  name: 'my-app',                  // namespaces the stored queue
  executor: async (operation) => {
    /* send the operation, return the server response, throw on failure */
  },

  // 'indexeddb' | 'localstorage' | 'memory' | a StorageAdapter object
  storage: 'indexeddb',

  retry: {
    maxAttempts: 5,                // total attempts, including the first one
    backoff: 'exponential',        // 'linear' | 'fibonacci' | (attempt, baseDelay) => ms
    baseDelay: 1000,
    maxDelay: 30000,
    jitter: false,
    jitterFactor: 0.1
  },

  // 'last-write-wins' | 'server-wins' | 'client-wins' | 'manual' | 'custom'
  conflictStrategy: 'last-write-wins',
  // onConflict: async (conflict) => 'server',  // custom resolver (selects 'custom')

  autoSync: true,                  // sync after push(), init(), resume() and when back online
  syncInterval: 0,                 // also sync every N ms while online (0 = off)

  plugins: []                      // optional plugins from '@oxog/synckit/plugins'
})`}</CodeBlock>
        </div>
      </section>

      <Separator />

      <section id="storage">
        <h2 className="text-3xl font-bold mb-4 flex items-center gap-2">
          <Database className="h-6 w-6" />
          Storage
        </h2>
        <p className="mb-6">
          The queue is persisted after every change and reloaded by <InlineCode>init()</InlineCode> in its original order.
          An operation that was mid-request when the page closed is sent again; scheduled retries resume. Storage failures
          (for example a full quota) are reported with a <InlineCode>storage-error</InlineCode> event.
        </p>
        <div className="grid gap-4 md:grid-cols-2 mb-6">
          <Card>
            <CardHeader>
              <CardTitle>IndexedDB (Default)</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <p className="text-sm text-muted-foreground">Recommended for browsers</p>
              <ul className="text-sm space-y-1 list-disc list-inside">
                <li>Database <InlineCode>synckit-&lt;name&gt;</InlineCode></li>
                <li>Asynchronous, larger quota</li>
                <li>Readable by the service worker helpers</li>
              </ul>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>LocalStorage / Memory / Custom</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <p className="text-sm text-muted-foreground">Other built-in options</p>
              <ul className="text-sm space-y-1 list-disc list-inside">
                <li><InlineCode>'localstorage'</InlineCode>: key <InlineCode>synckit:&lt;name&gt;:operations</InlineCode>, small quota</li>
                <li><InlineCode>'memory'</InlineCode>: nothing persisted (SSR, tests)</li>
                <li>Any object implementing <InlineCode>StorageAdapter</InlineCode></li>
              </ul>
            </CardContent>
          </Card>
        </div>
        <CodeBlock>{`import { createSyncKit, type StorageAdapter, type Operation } from '@oxog/synckit'
import { localStoragePlugin } from '@oxog/synckit/plugins'

// Built-in backends
createSyncKit({ name: 'my-app', storage: 'indexeddb', executor: myExecutor })
createSyncKit({ name: 'my-app', storage: 'localstorage', executor: myExecutor })
createSyncKit({ name: 'my-app', storage: 'memory', executor: myExecutor })

// localStorage with your own key
createSyncKit({ name: 'my-app', storage: localStoragePlugin({ storageKey: 'my-queue' }), executor: myExecutor })

// Your own adapter
const items = new Map<string, Operation>()
const mapStorage: StorageAdapter = {
  init: async () => {},
  get: async (key) => items.get(key),
  getAll: async () => [...items.values()],
  set: async (key, value) => { items.set(key, value) },
  setAll: async (operations) => {
    items.clear()
    for (const op of operations) items.set(op.id, op)
  },
  remove: async (key) => { items.delete(key) },
  clear: async () => { items.clear() },
  count: async () => items.size,
  close: async () => {}
}
createSyncKit({ name: 'my-app', storage: mapStorage, executor: myExecutor })`}</CodeBlock>
      </section>

      <Separator />

      <section id="retry-logic">
        <h2 className="text-3xl font-bold mb-4 flex items-center gap-2">
          <RefreshCw className="h-6 w-6" />
          Retry Logic
        </h2>
        <p className="mb-6">
          A failed attempt is retried automatically unless the error carries an HTTP <InlineCode>status</InlineCode> (or{' '}
          <InlineCode>statusCode</InlineCode> / <InlineCode>response.status</InlineCode>) of 4xx other than 408 and 429. 5xx
          and network errors are retried. Retries never run while offline or paused: the operation waits for the next sync.
        </p>
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Backoff Strategies</CardTitle>
              <CardDescription>Delays before retry 1, 2, 3, ... with <InlineCode>baseDelay: 1000</InlineCode>, capped at <InlineCode>maxDelay</InlineCode></CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`backoff: 'exponential' // 1s, 2s, 4s, 8s, ... (default)
backoff: 'linear'      // 1s, 2s, 3s, 4s, ...
backoff: 'fibonacci'   // 1s, 1s, 2s, 3s, 5s, ...

// Custom: attempt is 1 for the first retry
backoff: (attempt, baseDelay) => Math.min(attempt * 2 * baseDelay, 30000)`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Retry Configuration</CardTitle>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`import { createSyncKit } from '@oxog/synckit'

const sync = createSyncKit({
  name: 'my-app',
  executor: myExecutor,
  retry: {
    maxAttempts: 5,         // total attempts per operation
    backoff: 'exponential',
    baseDelay: 1000,        // ms
    maxDelay: 30000,        // ms
    jitter: true,           // +/- jitterFactor (default 0.1) randomness
    // Replaces the built-in status check (maxAttempts still applies)
    retryOn: (error) => {
      const status = (error as Error & { status?: number }).status
      return status === undefined || status >= 500 || status === 429
    }
  }
})

sync.on('retry', ({ operation, attempt, nextRetryAt }) => {
  // attempt is the number of the upcoming attempt (2 for the first retry)
  console.log(\`\${operation.id}: attempt \${attempt} at \${new Date(nextRetryAt).toISOString()}\`)
})`}</CodeBlock>
            </CardContent>
          </Card>
        </div>
      </section>

      <Separator />

      <section id="conflict-resolution">
        <h2 className="text-3xl font-bold mb-4 flex items-center gap-2">
          <Shield className="h-6 w-6" />
          Conflict Resolution
        </h2>
        <p className="mb-4">
          A conflict is reported by the executor throwing an error (or returning a value) with{' '}
          <InlineCode>status: 409</InlineCode> (also <InlineCode>statusCode</InlineCode> or{' '}
          <InlineCode>response.status</InlineCode>), carrying the server's version in <InlineCode>data</InlineCode> (or{' '}
          <InlineCode>serverData</InlineCode> / <InlineCode>body</InlineCode>). A result whose{' '}
          <InlineCode>version</InlineCode> / <InlineCode>etag</InlineCode> differs from{' '}
          <InlineCode>operation.metadata.version</InlineCode> / <InlineCode>etag</InlineCode> also counts as a conflict.
        </p>
        <div className="space-y-4">
          {[
            {
              strategy: 'last-write-wins',
              title: 'Last Write Wins (Default)',
              desc: "Compares the server data's updatedAt (or updated_at, modifiedAt, timestamp) with the operation's createdAt; the server wins when its timestamp is missing"
            },
            {
              strategy: 'server-wins',
              title: 'Server Wins',
              desc: 'Accept the server data: the operation finishes successfully with the server data as its result'
            },
            {
              strategy: 'client-wins',
              title: 'Client Wins',
              desc: 'Re-send the operation once; the executor sees operation.metadata.conflict.resolution === \'client\''
            },
            {
              strategy: 'manual',
              title: 'Manual Resolution',
              desc: "The operation gets status 'conflict' and a conflict event, and stays queued (also across reloads) until sync.resolveConflict() is called"
            }
          ].map((item) => (
            <Card key={item.strategy}>
              <CardHeader>
                <CardTitle>{item.title}</CardTitle>
                <CardDescription>{item.desc}</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="terminal-window"><div className="p-4">
                  <pre className="text-sm text-zinc-50">
                    <code>{`conflictStrategy: '${item.strategy}'`}</code>
                  </pre>
                </div>
                </div>
              </CardContent>
            </Card>
          ))}

          <Card>
            <CardHeader>
              <CardTitle>Reporting a Conflict from the Executor</CardTitle>
              <CardDescription>
                <InlineCode>'client'</InlineCode> and <InlineCode>{'{ merged }'}</InlineCode> re-send the operation once; if the server
                still reports a conflict, the operation fails
              </CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`import { createSyncKit } from '@oxog/synckit'

const sync = createSyncKit({
  name: 'my-app',
  conflictStrategy: 'last-write-wins',
  executor: async (op) => {
    const res = await fetch(\`/api/\${op.resource}\`, {
      method: op.method,
      // On the re-send after a 'client' or merged resolution, force the write
      headers: op.metadata.conflict ? { 'If-Match': '*' } : {},
      body: JSON.stringify(op.payload)
    })
    if (!res.ok) {
      throw Object.assign(new Error(\`HTTP \${res.status}\`), { status: res.status, data: await res.json() })
    }
    return res.json()
  }
})`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Custom and Manual Resolution</CardTitle>
              <CardDescription>A resolution is <InlineCode>'server'</InlineCode>, <InlineCode>'client'</InlineCode> or <InlineCode>{'{ merged: payload }'}</InlineCode></CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`import { createSyncKit } from '@oxog/synckit'

// Custom: passing onConflict alone selects the 'custom' strategy
const custom = createSyncKit({
  name: 'notes',
  executor: myExecutor,
  onConflict: async ({ serverData, localData }) => ({
    merged: { ...(serverData as object), ...(localData as object) }
  })
})

// Manual: decide later, e.g. after asking the user
const manual = createSyncKit({ name: 'docs', executor: myExecutor, conflictStrategy: 'manual' })
await manual.init()

manual.on('conflict', ({ operation, serverData, resolution }) => {
  if (resolution === null) {
    // operation.status === 'conflict'; it stays queued until resolved
    showConflictDialog(serverData).then((keepMine) => {
      manual.resolveConflict(operation.id, keepMine ? 'client' : 'server')
    })
  }
})`}</CodeBlock>
            </CardContent>
          </Card>
        </div>
      </section>

      <Separator />

      <section id="service-workers">
        <h2 className="text-3xl font-bold mb-4">Service Workers</h2>
        <p className="mb-6">
          With the Background Sync API (Chromium-based browsers), queued operations can be sent after the page is closed.
          The service worker reads the queue from IndexedDB, so use the default <InlineCode>'indexeddb'</InlineCode> storage.
          When a page is still open, the service worker asks it to sync instead, to avoid duplicate submissions.
        </p>
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Register the Service Worker and the Plugin</CardTitle>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`import { createSyncKit } from '@oxog/synckit'
import { backgroundSyncPlugin } from '@oxog/synckit/plugins'
import { registerServiceWorker } from '@oxog/synckit/sw'

const registration = await registerServiceWorker({
  swPath: '/sw.js',
  scope: '/',
  onRegistered: (reg) => console.log('SW registered:', reg.scope),
  onError: (error) => console.error('SW registration failed:', error)
})

const sync = createSyncKit({
  name: 'my-app',
  executor: myExecutor,
  plugins: registration
    ? [backgroundSyncPlugin({ swRegistration: registration })] // tagPrefix defaults to 'synckit-sync'
    : []
})
await sync.init()`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Service Worker Implementation</CardTitle>
              <CardDescription>
                The executor receives the queued operations in queue order and resolves with one result per operation; an{' '}
                <InlineCode>Error</InlineCode> result keeps that operation queued
              </CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`// sw.ts (bundled as /sw.js)
import { setupSWHandlers, createDefaultSyncHandler } from '@oxog/synckit/sw'

setupSWHandlers({
  onSync: createDefaultSyncHandler(
    async (operations) => {
      const results: unknown[] = []
      for (const op of operations as Array<{ resource: string; method: string; payload: unknown }>) {
        try {
          const res = await fetch(\`/api/\${op.resource}\`, {
            method: op.method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(op.payload)
          })
          results.push(res.ok ? await res.json() : new Error(\`HTTP \${res.status}\`))
        } catch (error) {
          results.push(error instanceof Error ? error : new Error(String(error)))
        }
      }
      return results
    },
    { dbName: 'synckit-my-app' } // createSyncKit({ name: 'my-app' }) stores its queue here
  )
})`}</CodeBlock>
            </CardContent>
          </Card>
        </div>
      </section>
    </div>
  )
}

function FrameworkIntegrationContent() {
  return (
    <div className="space-y-12">
      <div>
        <h1 className="text-4xl font-bold mb-4">Framework Integration</h1>
        <p className="text-lg text-muted-foreground">
          Use SyncKit with React, Vue, or Svelte.
        </p>
      </div>

      <section id="react">
        <h2 className="text-3xl font-bold mb-4 flex items-center gap-2">
          <Code className="h-6 w-6 text-[#61DAFB]" />
          React
        </h2>
        <p className="mb-6">
          <InlineCode>SyncKitProvider</InlineCode> creates and initializes one instance (StrictMode-safe) and destroys it on
          unmount. Children render once <InlineCode>init()</InlineCode> has finished; until then <InlineCode>fallback</InlineCode> is shown.
        </p>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Setup Provider</CardTitle>
              <CardDescription>Props: <InlineCode>config</InlineCode>, <InlineCode>plugins</InlineCode>, <InlineCode>fallback</InlineCode>, <InlineCode>onError</InlineCode></CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`import type { SyncKitConfig } from '@oxog/synckit'
import { SyncKitProvider } from '@oxog/synckit/react'

const config: SyncKitConfig = {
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
}

export function App() {
  return (
    <SyncKitProvider config={config} fallback={<p>Loading queue...</p>} onError={console.error}>
      <YourApp />
    </SyncKitProvider>
  )
}`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>useSync Hook</CardTitle>
              <CardDescription>
                Returns <InlineCode>push, remove, retry, retryAll, requeue, resolveConflict, pause, resume, clear, sync, batch, isOnline, isPaused</InlineCode>
              </CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`import { useSync } from '@oxog/synckit/react'

export function AddTodo() {
  const { push, isOnline } = useSync()

  const addTodo = (title: string) => {
    push({
      resource: 'todos',
      method: 'POST',
      payload: { title, completed: false }
    })
  }

  return (
    <button onClick={() => addTodo('New todo')}>
      Add Todo {isOnline ? '' : '(offline, will sync later)'}
    </button>
  )
}`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>useSyncStatus Hook</CardTitle>
              <CardDescription>
                Returns the <InlineCode>QueueStatus</InlineCode>: <InlineCode>pending, syncing, failed, total, isProcessing, isPaused, isOnline</InlineCode>
              </CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`import { useSyncStatus } from '@oxog/synckit/react'

export function SyncStatus() {
  const { pending, syncing, failed, isProcessing, isPaused } = useSyncStatus()

  return (
    <div>
      {isProcessing && <span>Syncing {syncing}...</span>}
      {isPaused && <span>Paused</span>}
      <span>{pending} pending, {failed} failed</span>
    </div>
  )
}`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>useSyncQueue and useSyncOperation Hooks</CardTitle>
              <CardDescription><InlineCode>useSyncQueue()</InlineCode> returns the queued <InlineCode>Operation[]</InlineCode>; <InlineCode>useSyncOperation(id)</InlineCode> one operation (undefined once it left the queue)</CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`import { useSyncQueue, useSyncOperation } from '@oxog/synckit/react'

export function QueueList() {
  const queue = useSyncQueue()

  return (
    <ul>
      {queue.map((op) => (
        <li key={op.id}>
          {op.method} {op.resource}: {op.status}
          {op.lastError && <small> ({op.lastError})</small>}
        </li>
      ))}
    </ul>
  )
}

export function OperationBadge({ id }: { id: string }) {
  const op = useSyncOperation(id)
  return <span>{op ? op.status : 'done'}</span>
}`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>useOnline Hook</CardTitle>
              <CardDescription>Returns a boolean</CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`import { useOnline } from '@oxog/synckit/react'

export function OnlineIndicator() {
  const isOnline = useOnline()

  return (
    <div className={isOnline ? 'bg-green-500' : 'bg-red-500'}>
      {isOnline ? 'Online' : 'Offline'}
    </div>
  )
}`}</CodeBlock>
            </CardContent>
          </Card>
        </div>
      </section>

      <Separator />

      <section id="vue">
        <h2 className="text-3xl font-bold mb-4 flex items-center gap-2">
          <Code className="h-6 w-6 text-[#42B883]" />
          Vue
        </h2>
        <p className="mb-6">SyncKit provides a Vue plugin and composables (Vue 3):</p>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Install Plugin</CardTitle>
              <CardDescription>
                <InlineCode>createSyncKit</InlineCode> from <InlineCode>@oxog/synckit/vue</InlineCode> takes the normal config plus{' '}
                <InlineCode>autoInit</InlineCode> (default true) and returns <InlineCode>{'{ install, kernel }'}</InlineCode>
              </CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`import { createApp } from 'vue'
import { createSyncKit } from '@oxog/synckit/vue'
import App from './App.vue'

const app = createApp(App)

app.use(createSyncKit({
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
}))

app.mount('#app')`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>useSync Composable</CardTitle>
              <CardDescription>Returns <InlineCode>kernel, push, remove, clear, retry, retryAll, sync, resolveConflict, pause, resume, isPaused</InlineCode></CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`<script setup lang="ts">
import { useSync } from '@oxog/synckit/vue'

const { push, isPaused } = useSync()

const addTodo = (title: string) => {
  push({
    resource: 'todos',
    method: 'POST',
    payload: { title, completed: false }
  })
}
</script>

<template>
  <button @click="addTodo('New todo')">Add Todo</button>
  <span v-if="isPaused">Paused</span>
</template>`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>useSyncStatus Composable</CardTitle>
              <CardDescription>Refs <InlineCode>pending, syncing, failed, total</InlineCode> and computed <InlineCode>isIdle, hasErrors</InlineCode></CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`<script setup lang="ts">
import { useSyncStatus } from '@oxog/synckit/vue'

const { pending, syncing, failed, isIdle } = useSyncStatus()
</script>

<template>
  <div>
    <span v-if="!isIdle">Syncing {{ syncing }}, {{ pending }} pending</span>
    <span v-if="failed > 0">{{ failed }} failed</span>
  </div>
</template>`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>useSyncQueue Composable</CardTitle>
              <CardDescription><InlineCode>operations</InlineCode> ref and computed <InlineCode>pendingOperations, syncingOperations, failedOperations</InlineCode></CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`<script setup lang="ts">
import { useSyncQueue } from '@oxog/synckit/vue'

const { operations, pendingOperations, failedOperations } = useSyncQueue()
</script>

<template>
  <p>Pending: {{ pendingOperations.length }}, failed: {{ failedOperations.length }}</p>
  <ul>
    <li v-for="op in operations" :key="op.id">{{ op.method }} {{ op.resource }}: {{ op.status }}</li>
  </ul>
</template>`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>useOnline Composable</CardTitle>
              <CardDescription>Refs <InlineCode>isOnline, networkType, effectiveType</InlineCode></CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`<script setup lang="ts">
import { useOnline } from '@oxog/synckit/vue'

const { isOnline } = useOnline()
</script>

<template>
  <div :class="isOnline ? 'bg-green-500' : 'bg-red-500'">
    {{ isOnline ? 'Online' : 'Offline' }}
  </div>
</template>`}</CodeBlock>
            </CardContent>
          </Card>
        </div>
      </section>

      <Separator />

      <section id="svelte">
        <h2 className="text-3xl font-bold mb-4 flex items-center gap-2">
          <Code className="h-6 w-6 text-[#FF3E00]" />
          Svelte
        </h2>
        <p className="mb-6">SyncKit provides Svelte stores (Svelte 3/4 store contract):</p>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Create Sync Store</CardTitle>
              <CardDescription>
                <InlineCode>createSyncStore(config)</InlineCode> creates and initializes an instance; it returns{' '}
                <InlineCode>kernel, ready, push, remove, clear, sync, retry, retryAll, resolveConflict, pause, resume, isPaused, destroy</InlineCode>
              </CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`// stores.ts
import { createSyncStore } from '@oxog/synckit/svelte'

export const sync = createSyncStore({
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

await sync.ready // init() has finished`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Use Sync Store</CardTitle>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`<script lang="ts">
  import { sync } from './stores'

  const { isPaused } = sync

  function addTodo(title: string) {
    sync.push({
      resource: 'todos',
      method: 'POST',
      payload: { title, completed: false }
    })
  }
</script>

<button on:click={() => addTodo('New todo')}>Add Todo</button>
{#if $isPaused}<span>Paused</span>{/if}`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Status Store</CardTitle>
              <CardDescription><InlineCode>{'Readable<{ pending, syncing, failed, total, isIdle, hasErrors }>'}</InlineCode></CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`<script lang="ts">
  import { createStatusStore } from '@oxog/synckit/svelte'
  import { sync } from './stores'

  const status = createStatusStore(sync.kernel)
</script>

<div>
  {#if !$status.isIdle}
    <span>Syncing... {$status.pending} pending</span>
  {/if}
  {#if $status.hasErrors}
    <span>{$status.failed} failed</span>
  {/if}
</div>`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Queue Store</CardTitle>
              <CardDescription><InlineCode>{'Readable<{ operations, pending, syncing, failed }>'}</InlineCode> (each an <InlineCode>Operation[]</InlineCode>)</CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`<script lang="ts">
  import { createQueueStore } from '@oxog/synckit/svelte'
  import { sync } from './stores'

  const queue = createQueueStore(sync.kernel)
</script>

<div>
  <p>Pending: {$queue.pending.length}</p>
  <p>Syncing: {$queue.syncing.length}</p>
  <p>Failed: {$queue.failed.length}</p>
</div>`}</CodeBlock>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Online Store</CardTitle>
              <CardDescription><InlineCode>{'Readable<{ isOnline, networkType, effectiveType }>'}</InlineCode></CardDescription>
            </CardHeader>
            <CardContent>
              <CodeBlock>{`<script lang="ts">
  import { createOnlineStore } from '@oxog/synckit/svelte'
  import { sync } from './stores'

  const online = createOnlineStore(sync.kernel)
</script>

<div class={$online.isOnline ? 'bg-green-500' : 'bg-red-500'}>
  {$online.isOnline ? 'Online' : 'Offline'}
</div>`}</CodeBlock>
            </CardContent>
          </Card>
        </div>
      </section>
    </div>
  )
}
