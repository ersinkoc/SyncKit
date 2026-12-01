/**
 * SyncKit Service Worker Example
 *
 * A module service worker that sends the queued SyncKit operations with the
 * Background Sync API, even after the page was closed.
 *
 * `@oxog/synckit/sw` is published as an ES module, so it cannot be loaded with
 * importScripts(). Either
 *   - register this file as a module worker (see README / index.html):
 *       navigator.serviceWorker.register('/sw.js', { type: 'module' })
 *   - or bundle it (Vite, esbuild, webpack...) and replace the URL below with
 *       import { setupSWHandlers, createDefaultSyncHandler } from '@oxog/synckit/sw'
 *
 * Place this file in your public directory (e.g. public/sw.js).
 */

import { setupSWHandlers, createDefaultSyncHandler } from 'https://unpkg.com/@oxog/synckit@1/dist/sw/index.js'

// Configuration
const CACHE_NAME = 'synckit-app-v1'
const SW_TAG_PREFIX = 'synckit-sync' // backgroundSyncPlugin's default tagPrefix
const APP_NAME = 'my-app' // must match createSyncKit({ name }) - the queue lives in IndexedDB 'synckit-<name>'

/**
 * Sends the queued operations (in queue order) and resolves with one result per
 * operation. An Error result keeps that operation queued for the next sync.
 */
async function syncExecutor(operations) {
  const results = []

  for (const operation of operations) {
    try {
      const response = await fetch(`/api/${operation.resource}`, {
        method: operation.method,
        headers: {
          'Content-Type': 'application/json',
          // Add authentication headers if needed
          // 'Authorization': `Bearer ${token}`
        },
        body: operation.payload == null ? undefined : JSON.stringify(operation.payload),
      })

      if (!response.ok) {
        results.push(Object.assign(new Error(`HTTP ${response.status}`), { status: response.status }))
        continue
      }

      results.push(await response.json().catch(() => null))
      console.log(`[SyncKit SW] Synced operation ${operation.id}`)
    } catch (error) {
      console.error(`[SyncKit SW] Failed to sync operation ${operation.id}:`, error)
      results.push(error instanceof Error ? error : new Error(String(error)))
    }
  }

  return results
}

/**
 * Handle Background Sync events whose tag starts with SW_TAG_PREFIX.
 * If a page is still open, the handler asks it to sync instead (avoids duplicate submissions).
 * A failed sync rejects, so the browser schedules another attempt.
 */
setupSWHandlers({
  tagPrefix: SW_TAG_PREFIX,
  onSync: createDefaultSyncHandler(syncExecutor, { dbName: `synckit-${APP_NAME}` }),
  enableLogging: true, // Set to false in production
})

/**
 * Install event - cache essential resources.
 */
self.addEventListener('install', (event) => {
  console.log('[SyncKit SW] Installing service worker...')

  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll([
        '/',
        '/index.html',
        // Add other essential resources (addAll fails if any of them is missing)
      ])
    })
  )

  // Force the waiting service worker to become the active service worker
  self.skipWaiting()
})

/**
 * Activate event - clean up old caches.
 */
self.addEventListener('activate', (event) => {
  console.log('[SyncKit SW] Activating service worker...')

  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      )
    })
  )

  // Take control of all clients immediately
  return self.clients.claim()
})

/**
 * Fetch event - serve from cache with network fallback.
 */
self.addEventListener('fetch', (event) => {
  // Only cache GET requests; API writes go to the network (and SyncKit's queue).
  if (event.request.method !== 'GET' || new URL(event.request.url).pathname.startsWith('/api/')) return

  event.respondWith(
    caches.match(event.request).then((response) => {
      // Return cached response if found
      if (response) {
        return response
      }

      // Otherwise fetch from network
      return fetch(event.request).then((response) => {
        // Don't cache non-successful responses
        if (!response || response.status !== 200 || response.type !== 'basic') {
          return response
        }

        // Clone the response
        const responseToCache = response.clone()

        // Cache the fetched response
        caches.open(CACHE_NAME).then((cache) => {
          cache.put(event.request, responseToCache)
        })

        return response
      })
    })
  )
})

/**
 * Message event - handle messages from main thread.
 */
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting()
  }
})

/**
 * Background Sync event - triggered when connection is restored.
 * This is handled by setupSWHandlers above, but you can add
 * additional logic here if needed.
 */
self.addEventListener('sync', (event) => {
  console.log('[SyncKit SW] Sync event triggered:', event.tag)
})

console.log('[SyncKit SW] Service worker loaded successfully')
