# SyncKit Service Worker Example

This example demonstrates how to set up a service worker with SyncKit for offline-first background synchronization.

## Files

- `sw.js` - Module service worker that sends the queued operations with Background Sync
- `index.html` - Example page that registers the service worker and queues operations with SyncKit

## Setup

### 1. Copy the Service Worker

Copy `sw.js` to your `public` directory:

```bash
cp examples/service-worker/sw.js public/sw.js
```

### 2. Register the Service Worker

`@oxog/synckit/sw` is an ES module, so `sw.js` must be registered as a **module** service worker
(`importScripts()` cannot load it):

```javascript
const registration = await navigator.serviceWorker.register('/sw.js', { type: 'module', scope: '/' })
```

If you bundle the service worker instead (import `@oxog/synckit/sw` and let Vite/esbuild/webpack emit a
classic script), you can use the `registerServiceWorker()` helper:

```javascript
import { registerServiceWorker } from '@oxog/synckit/sw'

const registration = await registerServiceWorker({
  swPath: '/sw.js', // the bundled, classic service worker
  scope: '/',
  onRegistered: (reg) => console.log('Service Worker registered:', reg.scope),
  onError: (error) => console.error('Service Worker registration failed:', error),
})
```

### 3. Use SyncKit with Background Sync

```javascript
import { createSyncKit } from '@oxog/synckit'
import { backgroundSyncPlugin } from '@oxog/synckit/plugins'

// `registration` comes from step 2
// Create SyncKit instance
const sync = createSyncKit({
  name: 'my-app',
  storage: 'indexeddb',
  executor: async (operation) => {
    // This will run in the main thread when online
    const response = await fetch(`/api/${operation.resource}`, {
      method: operation.method,
      body: JSON.stringify(operation.payload),
    })
    return response.json()
  },
  // Registers Background Sync tags for the service worker while operations wait
  plugins: registration
    ? [backgroundSyncPlugin({ swRegistration: registration, tagPrefix: 'synckit-sync' })]
    : [],
})

// Initialize
await sync.init()

// Now you can push operations - they'll sync in the background!
sync.push({
  resource: 'users',
  method: 'POST',
  payload: {
    name: 'John Doe',
    email: 'john@example.com',
  },
})
```

## How It Works

1. **Main Thread**: When you push an operation using `sync.push()`, it's added to IndexedDB
2. **Offline Detection**: If the user is offline, the operation stays in the queue
3. **Background Sync**: When the user goes back online, the browser triggers a sync event
4. **Service Worker**: The SW receives the sync event and processes queued operations
5. **Sync Executor**: Your custom `syncExecutor` function sends operations to your API
6. **Result**: Operations are marked as synced and removed from the queue

## Benefits

- **True Background Sync**: Operations sync even if the app is closed
- **Automatic Retry**: Failed operations are automatically retried by the browser
- **Battery Efficient**: Browser optimizes sync timing to save battery
- **Offline-First**: Users can continue working offline seamlessly

## Testing

### Test Offline Behavior

1. Open DevTools → Application → Service Workers
2. Check "Offline" to simulate offline mode
3. Push some operations (they'll be queued)
4. Uncheck "Offline" to go back online
5. Watch the operations sync automatically!

### Test Background Sync

1. Open DevTools → Application → Background Sync
2. You should see sync events registered with the tag prefix
3. Trigger a sync manually or wait for the browser to sync

## Browser Support

Background Sync API is supported in:
- Chrome/Edge 49+
- Opera 36+
- Samsung Internet 5.0+

For browsers without Background Sync support, SyncKit will fall back to syncing operations immediately when online.

## Production Considerations

### 1. Authentication

Add authentication headers in the service worker:

```javascript
async function syncExecutor(operations) {
  for (const operation of operations) {
    const response = await fetch(`/api/${operation.resource}`, {
      method: operation.method,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${await getAuthToken()}`, // Implement getAuthToken()
      },
      body: JSON.stringify(operation.payload),
    })
    // ...
  }
}
```

### 2. Error Handling

Customize error handling for different scenarios:

```javascript
// messageAllClients is exported by @oxog/synckit/sw (add it to the import in sw.js).
// The executor resolves with one result per operation. An Error result keeps that
// operation queued (the page or the next background sync sends it again); other
// results mark it as synced and remove it from the queue.
async function syncExecutor(operations) {
  const results = []
  for (const operation of operations) {
    try {
      const response = await fetch(/* ... */)

      if (response.status === 401) {
        // Authentication error - notify open pages, keep the operation queued
        await messageAllClients({ type: 'AUTH_ERROR', message: 'Please log in again' })
        results.push(new Error('Authentication required'))
        continue
      }

      if (!response.ok) {
        results.push(Object.assign(new Error(`HTTP ${response.status}`), { status: response.status }))
        continue
      }

      results.push(await response.json())
    } catch (error) {
      results.push(error instanceof Error ? error : new Error(String(error))) // network error: keep queued
    }
  }
  return results
}
```

### 3. Logging

Disable logging in production:

```javascript
setupSWHandlers({
  tagPrefix: SW_TAG_PREFIX,
  onSync: createDefaultSyncHandler(syncExecutor),
  enableLogging: process.env.NODE_ENV !== 'production',
})
```

### 4. Cache Strategy

Customize the caching strategy based on your needs:

```javascript
// Cache-first for static assets
if (event.request.url.includes('/static/')) {
  event.respondWith(
    caches.match(event.request).then((response) => {
      return response || fetch(event.request)
    })
  )
}

// Network-first for API calls
if (event.request.url.includes('/api/')) {
  event.respondWith(
    fetch(event.request)
      .catch(() => caches.match(event.request))
  )
}
```

## Troubleshooting

### Operations Not Syncing

1. Check if service worker is registered: DevTools → Application → Service Workers
2. Check if IndexedDB has operations: DevTools → Application → IndexedDB → synckit
3. Check browser console for errors
4. Verify Background Sync events: DevTools → Application → Background Sync

### Service Worker Not Updating

1. Clear service worker cache
2. Unregister old service worker
3. Hard reload (Ctrl+Shift+R)
4. Check update strategy in `registerServiceWorker` options

## Learn More

- [Background Sync API](https://developer.mozilla.org/en-US/docs/Web/API/Background_Synchronization_API)
- [Service Worker API](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API)
- [SyncKit Documentation](https://synckit.oxog.dev)
