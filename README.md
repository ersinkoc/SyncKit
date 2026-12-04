# SyncKit

> Zero-dependency offline-first data sync toolkit with micro-kernel plugin architecture

[![npm version](https://img.shields.io/npm/v/@oxog/synckit.svg)](https://www.npmjs.com/package/@oxog/synckit)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-blue.svg)](https://www.typescriptlang.org/)
[![Bundle Size](https://img.shields.io/bundlephobia/minzip/@oxog/synckit)](https://bundlephobia.com/package/@oxog/synckit)

SyncKit is a comprehensive offline-first synchronization solution for web applications. It queues operations when offline, automatically syncs when back online, handles conflicts with multiple resolution strategies, supports optimistic updates, and persists the queue to IndexedDB—all without any runtime dependencies.

## Features

✨ **Offline-First**: Queue operations when offline, auto-sync when back online
🔄 **Conflict Resolution**: Multiple strategies (last-write-wins, server-wins, client-wins, manual, custom)
⚡ **Optimistic Updates**: Apply changes immediately with rollback capability
🎯 **Priority Queue**: Critical operations processed first
🔁 **Automatic Retry**: Configurable backoff strategies (exponential, linear, fibonacci)
💾 **Persistent Storage**: IndexedDB for reliable queue persistence
🧩 **Plugin Architecture**: Micro-kernel design with powerful plugin system
⚛️ **Framework Adapters**: First-class support for React, Vue, and Svelte
📦 **Zero Dependencies**: Everything implemented from scratch
🔒 **Type-Safe**: Full TypeScript support with strict mode
🌳 **Tree-Shakeable**: Only bundle what you use

## Installation

```bash
npm install @oxog/synckit
```

```bash
yarn add @oxog/synckit
```

```bash
pnpm add @oxog/synckit
```

## Quick Start

```typescript
import { createSyncKit } from '@oxog/synckit'

// Create instance
const sync = createSyncKit({
  name: 'my-app',
  storage: 'indexeddb',
  executor: async (operation) => {
    const response = await fetch(`/api/${operation.resource}`, {
      method: operation.method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(operation.payload)
    })
    return response.json()
  },
  conflictStrategy: 'last-write-wins',
  retry: {
    maxAttempts: 5,
    backoff: 'exponential'
  }
})

// Initialize
await sync.init()

// Push operations
const { operationId, rollback } = sync.push({
  resource: 'posts',
  method: 'POST',
  payload: { title: 'Hello', body: 'World' },
  priority: 'high',
  optimistic: true,
  onSuccess: (result) => console.log('Synced!', result),
  onError: (error) => console.warn('Attempt failed:', error) // called for every failed attempt
})

// Give up only after the final attempt: rollback() removes the operation from the queue
// (and cancels its retries), so calling it from onError would stop the retries.
const off = sync.on('sync-error', (event) => {
  if (event.operation.id !== operationId || event.willRetry) return
  off()
  rollback() // then revert your optimistic UI state
})

// Listen to events
sync.on('sync-success', (event) => {
  console.log('Operation synced:', event.operation)
})

sync.on('offline', () => {
  console.log('Gone offline, operations will be queued')
})

sync.on('online', () => {
  console.log('Back online, syncing queued operations')
})

// Check status
const status = sync.getStatus()
console.log(`${status.pending} pending, ${status.failed} failed`)
```

## Framework Integration

### React

```tsx
import type { FormEvent } from 'react'
import { SyncKitProvider, useSync, useSyncStatus } from '@oxog/synckit/react'

function App() {
  return (
    <SyncKitProvider config={{ name: 'my-app', storage: 'indexeddb', executor }}>
      <CreatePost />
    </SyncKitProvider>
  )
}

function CreatePost() {
  const { push, isOnline } = useSync()
  const { pending, failed } = useSyncStatus()

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    push({
      resource: 'posts',
      method: 'POST',
      payload: { title: form.get('title') },
      optimistic: true
    })
  }

  return (
    <div>
      {!isOnline && <span>Offline</span>}
      {pending > 0 && <span>{pending} pending</span>}
      {failed > 0 && <span>{failed} failed</span>}
      <form onSubmit={handleSubmit}>
        <input name="title" />
        <button type="submit">Post</button>
      </form>
    </div>
  )
}
```

### Vue

```ts
// main.ts
import { createApp } from 'vue'
import { createSyncKit } from '@oxog/synckit/vue'

createApp(App).use(createSyncKit({ name: 'my-app', storage: 'indexeddb', executor })).mount('#app')
```

```vue
<script setup>
import { useSync, useSyncStatus } from '@oxog/synckit/vue'

const { push, isOnline } = useSync()
const { pending, failed } = useSyncStatus()

const handleSubmit = (event) => {
  const form = new FormData(event.currentTarget)
  push({
    resource: 'posts',
    method: 'POST',
    payload: { title: form.get('title') }
  })
}
</script>

<template>
  <div>
    <span v-if="!isOnline">Offline</span>
    <span v-if="pending > 0">{{ pending }} pending</span>
    <span v-if="failed > 0">{{ failed }} failed</span>
    <form @submit.prevent="handleSubmit">
      <input name="title" />
      <button type="submit">Post</button>
    </form>
  </div>
</template>
```

### Svelte

```svelte
<script>
  import { onDestroy } from 'svelte'
  import { createSyncStore, createStatusStore, createOnlineStore } from '@oxog/synckit/svelte'

  const sync = createSyncStore({ name: 'my-app', storage: 'indexeddb', executor })
  const status = createStatusStore(sync.kernel)
  const online = createOnlineStore(sync.kernel)
  onDestroy(() => sync.destroy())

  function handleSubmit(event) {
    const form = new FormData(event.currentTarget)
    sync.push({
      resource: 'posts',
      method: 'POST',
      payload: { title: form.get('title') }
    })
  }
</script>

{#if !$online.isOnline}
  <span>Offline</span>
{/if}

{#if $status.pending > 0}
  <span>{$status.pending} pending</span>
{/if}

<form on:submit|preventDefault={handleSubmit}>
  <input name="title" />
  <button type="submit">Post</button>
</form>
```

## Core Concepts

### Offline-First Architecture

SyncKit queues all operations and syncs them when online. The queue is persisted to IndexedDB, so operations survive page reloads and browser restarts. After a reload the queue is replayed in its original order (priority, then FIFO); an operation that was mid-request when the page closed is sent again, and scheduled retries resume.

Storage options: `'indexeddb'` (default), `'localstorage'`, `'memory'` (nothing persisted; useful for SSR and tests) or any object implementing `StorageAdapter`. Storage failures (e.g. quota exceeded) are reported with a `storage-error` event.

Only one sync runs at a time and an operation is never sent twice concurrently. Pass your own `id` to make `push()` idempotent: pushing an id that is already queued returns the queued operation.

SyncKit can be imported during server-side rendering; it touches `window`, `navigator` and `indexedDB` only when an instance is initialized.

### Conflict Resolution

When the server rejects an operation due to a conflict, SyncKit resolves it with one of these strategies:

- **last-write-wins** (default): compare the server data's `updatedAt` (or `updated_at`, `modifiedAt`, `timestamp`) with the time the operation was created; the server wins when its timestamp is unknown
- **server-wins**: Always accept server data
- **client-wins**: Always keep client data
- **manual**: Wait for user decision (`sync.resolveConflict(operationId, resolution)`)
- **custom**: Use your own resolution logic (`onConflict`; passing `onConflict` alone selects this strategy)

A conflict is reported by the executor throwing an error (or returning a value) with `status: 409` (also `statusCode` or `response.status`), carrying the server's version in `data` (or `serverData` / `body`). A result whose `version` / `etag` differs from `operation.metadata.version` / `etag` also counts as a conflict.

- `'server'` finishes the operation; `onSuccess` and the result receive the server data.
- `'client'` and `{ merged }` re-send the operation once (with the merged payload). The executor can see this in `operation.metadata.conflict.resolution` (`'client'` or `'merged'`) and force the write; if the server still reports a conflict, the operation fails.
- With `'manual'`, the operation gets status `'conflict'` and a `conflict` event; it stays queued (also across reloads) until resolved.

```typescript
executor: async (op) => {
  const res = await fetch(`/api/${op.resource}`, {
    method: op.method,
    headers: op.metadata.conflict ? { 'If-Match': '*' } : {},
    body: JSON.stringify(op.payload)
  })
  if (!res.ok) {
    throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status, data: await res.json() })
  }
  return res.json()
}
```

### Optimistic Updates

Apply changes immediately for instant UI feedback, then roll back once sync has finally failed. `onError` runs for every failed attempt, and `rollback()` removes the operation from the queue (cancelling its retries), so wait for a `sync-error` event with `willRetry: false`:

```typescript
const { operationId, rollback } = sync.push({
  resource: 'posts/123',
  method: 'PUT',
  payload: updatedPost,
  optimistic: true
})

const off = sync.on('sync-error', (event) => {
  if (event.operation.id !== operationId || event.willRetry) return
  off()
  rollback() // drop the failed operation
  // ...and revert your optimistic UI state here
})
```

### Priority Queue

Operations with higher priority are synced first:

```typescript
sync.push({
  resource: 'critical-data',
  method: 'POST',
  payload: data,
  priority: 'critical' // critical > high > normal > low
})
```

### Automatic Retry

Failed operations are retried automatically with configurable backoff. Errors with an HTTP `status` of 4xx (except 408 and 429) are not retried; 5xx and network errors are. Retries never run while offline or paused: the operation waits and is sent by the next sync. `onError` is called for every failed attempt.

```typescript
createSyncKit({
  name: 'my-app',
  executor,
  retry: {
    maxAttempts: 5,
    backoff: 'exponential', // or 'linear', 'fibonacci', or custom function
    baseDelay: 1000,
    maxDelay: 30000,
    jitter: true
  }
})
```

## Plugins

SyncKit uses a micro-kernel architecture where all features are plugins.

### Core Plugins (Always Loaded)

- **queue-manager**: Priority queue management
- **network-monitor**: Online/offline detection
- **storage-indexeddb**: IndexedDB persistence
- **retry-engine**: Automatic retry with backoff
- **conflict-resolver**: Conflict detection and resolution

### Optional Plugins

```typescript
import {
  localStoragePlugin,
  batchingPlugin,
  compressionPlugin,
  encryptionPlugin,
  backgroundSyncPlugin,
  syncUIPlugin,
  analyticsPlugin
} from '@oxog/synckit/plugins'

const sync = createSyncKit({
  name: 'my-app',
  executor,
  storage: localStoragePlugin({ storageKey: 'my-queue' }),
  plugins: [
    batchingPlugin({ maxBatchSize: 10, batchExecutor: (ops) => postBatch(ops) }),
    compressionPlugin({ threshold: 1024 }),
    encryptionPlugin({ key: 'passphrase', salt: 'my-app-salt' }),
    backgroundSyncPlugin({ swRegistration: await navigator.serviceWorker.ready }),
    syncUIPlugin({ showErrors: true }),
    analyticsPlugin({ onEvent: sendToAnalytics })
  ]
})
```

- **batchingPlugin**: groups pending operations (per resource, up to `maxBatchSize`) and sends each group through `batchExecutor`, which resolves with one result per operation (an `Error` marks that operation failed). `batchWindow` delays the automatic sync after `push()` to collect operations.
- **compressionPlugin** / **encryptionPlugin**: compress (gzip/deflate via `CompressionStream`) or encrypt (AES-GCM, PBKDF2-derived key) payloads at rest; `compressNetwork` / `encryptNetwork` also transform the copy given to the executor. Only `payload` is encrypted. Register them through `plugins` so stored data is decoded on `init()`; a wrong key makes `init()` reject instead of discarding data.
- **backgroundSyncPlugin**: registers a Background Sync tag when you push offline or an attempt fails; pair it with `setupSWHandlers()` + `createDefaultSyncHandler()` from `@oxog/synckit/sw` in your service worker (which defers to an open page to avoid duplicate submissions).
- **syncUIPlugin**: headless UI state (progress, notifications) to bind to your own components; it does not render anything.
- **analyticsPlugin**: counters, success rate, average sync time and network uptime.

## API Reference

See the [full API documentation](https://synckit.oxog.dev/docs/api).

### Core Methods

- `init()` - Initialize and load queue from storage
- `destroy()` - Cleanup resources
- `push(operation)` - Add operation to queue
- `remove(operationId)` - Remove operation
- `clear()` - Clear entire queue
- `sync()` - Force sync immediately
- `retry(operationId)` - Retry specific operation
- `retryAll()` - Retry all failed operations
- `requeue(operationId)` - Move a failed/cancelled/conflict operation back to pending
- `resolveConflict(operationId, resolution)` - Resolve a manual conflict
- `pause()` - Pause queue processing
- `resume()` - Resume queue processing
- `getQueue()` - Get all operations
- `getStatus()` - Get queue statistics
- `on(event, handler)` - Subscribe to events
- `off(event, handler)` - Unsubscribe from events

### Events

- `online` / `offline` - Network status change
- `push` - Operation added
- `sync-start` / `sync-success` / `sync-error` - Sync lifecycle
- `conflict` - Conflict detected
- `retry` - Retry scheduled
- `queue-change` - Queue modified
- `status-change` - Status updated
- `batch-start` / `batch-complete` - Batch lifecycle (batching plugin)
- `storage-error` - Persisting the queue failed

Errors thrown by your callbacks (event handlers, `onSuccess` / `onError`, plugin hooks), including rejected promises from `async` ones, never stop the sync or the other handlers: they are logged with `console.error` and a `[synckit]` prefix.

## Examples

See the [examples directory](./examples) for complete working examples:

- [Vanilla JS Todo](./examples/vanilla-todo)
- [React Todo App](./examples/react-todo)
- [Service Worker](./examples/service-worker)

## Documentation

Full documentation available at [https://synckit.oxog.dev](https://synckit.oxog.dev)

- [Getting Started](https://synckit.oxog.dev/docs/getting-started)
- [Concepts](https://synckit.oxog.dev/docs/concepts)
- [API Reference](https://synckit.oxog.dev/docs/api)
- [Plugins Guide](https://synckit.oxog.dev/docs/plugins)
- [Framework Integrations](https://synckit.oxog.dev/docs/frameworks)
- [Interactive Playground](https://synckit.oxog.dev/docs/playground)

## Browser Support

- Chrome >= 87
- Firefox >= 78
- Safari >= 14
- Edge >= 87

Requires:
- IndexedDB (or `storage: 'localstorage'` / `'memory'` / a custom adapter)
- Promises
- ES6+ features

## Contributing

This is a zero-dependency project. All features must be implemented from scratch without adding runtime dependencies.

## License

MIT © Ersin KOÇ

## Links

- [GitHub Repository](https://github.com/ersinkoc/SyncKit)
- [NPM Package](https://www.npmjs.com/package/@oxog/synckit)
- [Documentation](https://synckit.oxog.dev)
- [Issue Tracker](https://github.com/ersinkoc/SyncKit/issues)
