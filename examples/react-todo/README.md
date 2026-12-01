# React Todo App with SyncKit

An offline-first todo list built with React and `@oxog/synckit/react`.

## Features

- Offline-first: changes are queued while offline and sent when the connection returns
- Optimistic updates, undone only when an operation finally fails
- Automatic retries with exponential backoff
- Real-time sync status and a queue debug panel
- Retry / discard for operations that will not be retried automatically

## Installation

```bash
npm install @oxog/synckit react react-dom
```

## Usage

```tsx
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './styles.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
```

`App.tsx` is type-checked against the library in this repository (`npm run typecheck`).

## How It Works

### 1. SyncKitProvider

Creates one SyncKit instance when it mounts (the `config` is read once) and renders `fallback`
until the queue is loaded:

```tsx
<SyncKitProvider
  config={{
    name: 'todo-app',
    storage: 'indexeddb',
    executor: async (operation) => {
      const response = await fetch(`/api/${operation.resource}`, {
        method: operation.method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(operation.payload),
      })
      if (!response.ok) {
        // 5xx / network errors are retried; 4xx (except 408 and 429) are not
        throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status })
      }
      return response.json()
    },
  }}
  fallback={<p>Loading...</p>}
>
  <TodoApp />
</SyncKitProvider>
```

### 2. useSync

Queue operations and manage the queue:

```tsx
const { push, remove, retry } = useSync()

const { operationId } = push({
  resource: 'todos',
  method: 'POST',
  payload: newTodo,
  optimistic: true,
  onSuccess: () => console.log('Saved'),
  // Called for every failed attempt - retries continue afterwards
  onError: (error) => console.warn('Attempt failed', error.message),
})
```

### 3. useSyncStatus, useSyncQueue, useOnline

```tsx
const { pending, syncing, failed, total } = useSyncStatus()
const queue = useSyncQueue() // Operation[]
const isOnline = useOnline() // boolean
```

## Optimistic Updates

The UI is updated immediately and the request is queued. `onError` runs for every failed
attempt, so the example does **not** undo the change there (that would discard a change that a
later retry might still save). An operation that failed and has no retry scheduled
(`status === 'failed'` and no `nextRetryAt`) is shown in the "Failed Operations" panel:

- **Retry** calls `retry(op.id)`
- **Discard** calls `remove(op.id)` and undoes the optimistic change

```tsx
const gaveUp = (op: Operation) => op.status === 'failed' && typeof op.nextRetryAt !== 'number'
const failedOperations = useSyncQueue().filter(gaveUp)
```

## Testing Offline Behavior

1. Open DevTools → Network tab
2. Set throttling to "Offline"
3. Add/edit/delete todos - the operations stay queued
4. Go back online and watch them sync

The simulated executor in `App.tsx` fails about 30% of the requests with HTTP 503 to show retries.

## Learn More

- [SyncKit Documentation](https://synckit.oxog.dev)
