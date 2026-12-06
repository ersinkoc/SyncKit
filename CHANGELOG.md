# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- Sync UI plugin: `notificationDuration: 0` auto-removed notifications after 5 s (the default), although `duration: 0` on a single notification keeps it until removed; `0` now keeps them for both. `maxNotifications: 0` kept 5 notifications; it now keeps none.
- An `async` event handler (`on()` / `onAny()`), operation `onSuccess` / `onError` callback or network status handler that rejected caused an unhandled promise rejection (which crashes Node by default). Rejections are now logged like synchronous throws, with a `[synckit]` prefix (event handler, status handler and plugin `uninstall()` errors were logged without it).
- A plugin's `async` `beforePush` hook still makes `push()` throw a `TypeError` (the hook must be synchronous), but its rejection is now logged instead of being left unhandled.

## [1.3.4] - 2026-12-04

### Fixed

- The queue manager's `enqueue()` and `update()` accepted `Object.prototype` names such as `'toString'` or `'constructor'` as a priority: the check used `priority in ranks`. `update(id, { priority: 'toString' })` then threw only after it had changed the operation and taken it out of the priority queue, so the operation stayed queued with an invalid priority and was never synced. Only `critical`, `high`, `normal` and `low` are accepted now, and a rejected priority leaves the operation unchanged.

## [1.3.3] - 2026-12-04

### Fixed

- `createSyncKit()` / `configure()` options passed explicitly as `undefined` (for example `autoSync: props.autoSync` from a wrapper) replaced the defaults: `autoSync: undefined` turned auto-sync off, so pushed operations were never sent automatically. Undefined options now keep the default (or, in `configure()`, the current value).
- `networkMonitor({ pingUrl, pingTimeout: undefined, pingInterval: undefined })` aborted every ping after ~0 ms and reported the app offline while the server was reachable. Undefined ping options now keep their defaults (5000 ms timeout, 30000 ms interval).
- `syncInterval: Infinity`, or any value above the 2147483647 ms timer limit, polled about every millisecond, because timers clamp such delays to ~1 ms. `Infinity` now means "never poll" (like `0`), and larger finite values are capped at the timer limit.
- `syncUIPlugin` notifications with `duration: Infinity` (or `notificationDuration: Infinity`, or more than 2147483647 ms) disappeared after ~1 ms instead of staying, and `registerServiceWorker({ autoUpdateInterval: Infinity })` called `registration.update()` about every millisecond. `Infinity` now means "never" (the notification stays until removed; no periodic update checks), and larger finite values are capped at the timer limit.

## [1.3.2] - 2026-12-03

### Fixed

- `networkMonitor` kept a ping that was in flight when the plugin was uninstalled (for example by `destroy()`): the request was not aborted, its `pingTimeout` timer stayed pending, and its answer still changed `isOnline()`. Uninstalling now aborts pending pings and clears their timers.
- `registerServiceWorker()` started a new auto-update interval on every call and never stopped it, so registering twice doubled the update checks and `unregisterServiceWorker()` left `registration.update()` running every `autoUpdateInterval`. Re-registering now replaces the registration's timer, and a successful `unregisterServiceWorker()` stops it.
- With `batchingPlugin` (or any `groupForSync` hook), calling `retry()` on a later operation of a group while the group was still starting (for example during an async `beforeSync` hook) sent that operation twice: once through the executor and again in the batch. The whole group is now marked in flight up front, so `retry()` shares the batch's execution and result.

## [1.3.1] - 2026-12-02

### Documentation

- README Vue and Svelte examples (and the React/Vue/Svelte examples in LLMS.md) passed the DOM event to `handleSubmit(data)`, so the submit or click event was queued as the payload. They now read the form (or pass the data explicitly).
- README examples are now tested verbatim (`tests/readme/readme-examples.test.tsx`,
  with a drift guard) against an in-memory `fetch`, fake IndexedDB and a stub
  service worker registration. The React example is now complete: it did not
  compile (`executor: ...`, an undeclared `Badge`, an untyped `data`) and its form
  passed the submit event to `push()` as the payload; it now reads the form, and
  shows the `failed` count it destructured. The Automatic Retry example passes the
  required `name` and `executor`.

## [1.3.0] - 2026-12-02

### Fixed

- `configure({ retry })`, `configure({ conflictStrategy })` and `configure({ onConflict })` only changed what `getOptions()` reported: the retry engine and the conflict resolver kept the values from creation. They now apply at runtime (the retry engine gains `api.setOptions()`, the conflict resolver `api.setCustomResolver()`; `onConflict` without a strategy selects `'custom'`, as in `createSyncKit()`). A partial `retry` also no longer resets the other retry options to their defaults.
- Service worker: `processSyncQueue()` / `createDefaultSyncHandler()` retried a failing operation forever and also retried non-retryable errors (e.g. 404). They now follow the page's retry engine: after `maxAttempts` (new option, default 5) or a non-retryable error (`retryOn` option to override) the operation stays `'failed'` without a scheduled retry. The database is opened at its current version (or the new `version` option) instead of always version 1, which failed with a `VersionError` for `indexedDBStorage({ version })`.

## [1.2.1] - 2026-12-02

### Fixed

- An operation removed (e.g. `rollback()`) while its request was in flight, then pushed again with the same explicit `id`, was lost: when the old request finished, the kernel removed the new operation from the queue without sending it and called the new operation's `onSuccess` (or `onError`) with the old request's result. A late outcome now only affects the operation that was actually sent; the new one is synced normally.
- `configure({ syncInterval })` after `init()` had no effect: the periodic sync kept the interval from initialization (it could not be started, changed or stopped at runtime, as documented). The interval timer is now restarted when `syncInterval` changes.

## [1.2.0] - 2026-12-02

### Added

- `typesVersions` for TypeScript projects with `moduleResolution: "node"` (node10), which ignores `exports`: `@oxog/synckit/plugins`, `/sw`, `/react`, `/vue` and `/svelte` now resolve to their type declarations there.
- `@types/react` is declared as an optional peer dependency: the declarations of `@oxog/synckit/react` import `react`, so TypeScript users of the React adapter need it (as before; it is now stated).

### Changed

- Errors that wrap a caught error keep it as `cause`: "Failed to install plugin …" (`register()` and the `plugins` option), "Could not decrypt stored operation …" (encryption plugin), and the localStorage storage plugin's "Stored queue … is not valid JSON" and "localStorage quota exceeded" errors. Messages are unchanged.
- `engines.node` is `>=18` (was `>=18.0.0`, the same range).
- Tooling: adopted oxog-standard (ESLint 10 with typescript-eslint type-checked rules, TypeScript 5.9, publint and Are The Types Wrong in `test:package`, managed CI and release workflows). Other lint fixes in the sources do not change behaviour (type-only assertion removals, `void` on internal promises that were already handled, `!==`/`===` instead of `!=`/`==` in the Svelte store's `safeNotEqual`, where both operands are the same value).

## [1.1.2] - 2026-12-01

### Fixed

- `require('@oxog/synckit/svelte')` failed with `ERR_REQUIRE_ESM` on Node versions without `require(esm)` (Node 18, Node 20 before 20.19): the Svelte adapter imported `svelte/store` at runtime, and Svelte ships ESM only. The adapter now implements the Svelte store contract itself (same behaviour as `svelte/store`, checked against it in the tests), so it no longer loads `svelte` at runtime. Types still come from `svelte/store`.

## [1.1.1] - 2026-12-01

### Fixed

- README Quick Start (and LLMS.md) called `rollback()` from `onError`. `onError` runs after every failed attempt and `rollback()` removes the operation from the queue, so the documented pattern cancelled all retries after the first failure. The examples now roll back only on a `sync-error` event with `willRetry: false`; the `onError` doc comment says it runs for every attempt.
- `examples/react-todo/App.tsx` did not compile (it used a Vue-style hook API). It now uses the real React adapter (`useSyncQueue()` returns the operations, `useOnline()` a boolean), undoes optimistic changes only when an operation finally fails, and is type-checked by `npm run typecheck`.
- `examples/service-worker/sw.js` loaded the ES-module build with `importScripts()`, which fails with a SyntaxError. It is now a module service worker (`register('/sw.js', { type: 'module' })`), returns one result per operation as `createDefaultSyncHandler` expects, and reads the `synckit-<name>` database. The example page now actually uses SyncKit (it used an invalid `'medium'` priority).

## [1.1.0] - 2026-11-30

### Fixed

- Sync order now follows the documented priority queue (critical > high > normal > low, FIFO within a priority); 1.0.0 synced in insertion order. Replay order is preserved across reloads, including operations created in the same millisecond.
- Operations pushed while a sync was in flight were skipped until the next trigger; the running sync now picks them up. Concurrent `sync()` calls share one run and return its results (1.0.0 returned `[]`).
- An operation could be sent twice in parallel (`retry()` + `retry()` / scheduled retry + `retryAll()`); executions per operation are now single-flight.
- Operations with `onSuccess` / `onError` callbacks (as in the README quick start) made every IndexedDB write fail (`DataCloneError`), so the whole queue was not persisted. Callbacks are now kept in memory only.
- An operation that was mid-request when the page closed was restored as `syncing` and never sent again; it is now replayed. Scheduled retries resume after a reload.
- `destroy()` always rejected ("IndexedDB storage plugin not registered") and left storage open; it now resolves, waits for pending writes and closes storage.
- `storage: 'localstorage'` rejected on `init()`; it now works.
- Conflict resolution was never invoked (HTTP 409 was a plain failure, `onConflict` / `conflict` events never fired). Detection and all five strategies are now wired into the sync flow; see the README for the executor contract.
- `status-change` was never emitted, so the React provider and `useSync().isPaused` did not update when an operation failed or the queue was paused.
- Automatic retries ran while offline or paused, burning all attempts; they now wait for the next sync. Error classification no longer matches substrings (`"timed out after 4000ms"` was treated as HTTP 400); a structured `status` is used when present (4xx except 408/429 are not retried). The first retry waits `baseDelay` (1.0.0 waited twice that), and `fibonacci` backoff now yields 1, 1, 2, 3, 5 × `baseDelay` as documented.
- `navigator.onLine` being undefined (Node.js >= 21, React Native, some webviews) made SyncKit consider itself offline forever; only an explicit `false` means offline now.
- Retry, batching, sync-UI, analytics and interval timers used `window.setTimeout`, failing outside a browser window (workers, Node.js).
- Batching plugin: without `batchExecutor` it re-batched forever and never sent anything; with one, operations stayed queued as `cancelled` after success. Batches now go through the normal per-operation success/failure/retry handling.
- Encryption and compression plugins never transformed stored data (their `beforeQueue` hook did not exist), so "encrypted" queues were stored in plaintext. Payloads are now encrypted/compressed at rest and decoded on load; a wrong key makes `init()` reject instead of losing data.
- `@oxog/synckit/sw` exported only placeholder functions; the service worker helpers (`setupSWHandlers`, `createDefaultSyncHandler`, `processSyncQueue`, registration helpers, template) are now exported. A failing background sync now rejects so the browser retries it, the default handler can target `synckit-<name>` databases, keeps failed operations, and defers to an open page to avoid duplicate submissions. Generated service workers embed option values safely.
- Vue `useSyncOperation` and Svelte `createOperationStore` returned an array instead of the operation.
- React `SyncKitProvider` created a new instance (with window listeners) on every render and broke under StrictMode; plugins are now registered before the queue loads.
- Analytics `networkUptime` counted offline time as online; analytics and sync-ui no longer leak event subscriptions after being unregistered.
- `background-sync` and the SSR paths of the Vue/Svelte adapters no longer access `navigator` / `window` when absent.
- Typecheck and lint errors in the source.

### Added

- `requeue(operationId)` and `resolveConflict(operationId, resolution)` on the instance.
- `storage: 'memory'` and `memoryStorage()`; `SyncKitKernel` and `VERSION` exports.
- `storage-error` event; `batch-start` / `batch-complete` events from batching.
- Plugin hooks `beforeExecute`, `beforePersist`, `afterLoad`, `groupForSync`, `executeBatch`, `syncDelay`; `beforeRetry` is now called.
- `Operation.seq` and `Operation.nextRetryAt`.
- React provider `fallback` and `onError` props; Svelte store `ready`, `sync`, `resolveConflict`, `destroy`; Vue `useSync().sync` / `resolveConflict`.
- Test suite (167 tests, ~99% line coverage, enforced thresholds) and a packaged-archive check (`npm run test:package`).

### Changed

- A pushed operation with an `id` that is already queued is not queued again (idempotency key).
- `beforePush` hooks must be synchronous (an async hook used to corrupt the operation; it now throws).
- `register()` / `unregister()` are typed as returning `Promise<void>`.
- `sync-ui` is documented as headless state (it never rendered a panel).
- Packaging: per-condition type declarations (`.d.ts` for import, `.d.cts` for require), `./package.json` export, repository URLs fixed; CI on Node 18–24 and a manual npm publish workflow.

## [1.0.0] - 2025-01-XX

### Added

#### Core Features
- Micro-kernel architecture with plugin system
- Event-driven communication via pub/sub
- Full TypeScript support with strict mode
- Zero runtime dependencies

#### Core Plugins
- `queue-manager`: Priority queue with FIFO within priority levels
- `network-monitor`: Online/offline detection with ping checks
- `storage-indexeddb`: IndexedDB persistence with transaction support
- `retry-engine`: Automatic retry with exponential, linear, and fibonacci backoff
- `conflict-resolver`: Conflict detection and resolution (5 strategies)

#### Optional Plugins
- `storage-localstorage`: localStorage fallback adapter
- `batching`: Batch multiple operations into single requests
- `compression`: LZ-string compression for large payloads
- `encryption`: AES-GCM encryption via Web Crypto API
- `background-sync`: Service Worker integration for true background sync
- `sync-ui`: Visual debugging panel with real-time updates
- `analytics`: Metrics collection and reporting

#### Framework Adapters
- React adapter with hooks (useSync, useSyncStatus, useSyncQueue, etc.)
- Vue adapter with composables
- Svelte adapter with stores

#### Features
- Offline-first architecture with automatic sync
- Conflict resolution strategies (last-write-wins, server-wins, client-wins, manual, custom)
- Optimistic updates with rollback capability
- Priority queue (critical > high > normal > low)
- Automatic retry with configurable backoff
- Persistent queue in IndexedDB
- Cross-tab synchronization support
- Batch operations
- Compression for large payloads
- Encryption for sensitive data
- Service Worker integration
- Visual debugging panel
- Comprehensive event system
- Full generic type support

#### Developer Experience
- 100% test coverage
- Comprehensive documentation
- Interactive playground
- Example applications (React, Vue, Svelte)
- Tree-shakeable exports
- ESM + CJS support
- Source maps for debugging
- TypeScript declarations

### Technical Details
- Bundle size: < 30KB (core, minified + gzip)
- Browser support: Chrome >= 87, Firefox >= 78, Safari >= 14, Edge >= 87
- Node.js: >= 18.0.0
- Zero runtime dependencies
- Peer dependencies: React >= 17, Vue >= 3, Svelte >= 3 (all optional)

[Unreleased]: https://github.com/ersinkoc/SyncKit/compare/v1.3.4...HEAD
[1.3.4]: https://github.com/ersinkoc/SyncKit/compare/v1.3.3...v1.3.4
[1.3.3]: https://github.com/ersinkoc/SyncKit/compare/v1.3.2...v1.3.3
[1.3.2]: https://github.com/ersinkoc/SyncKit/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/ersinkoc/SyncKit/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/ersinkoc/SyncKit/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/ersinkoc/SyncKit/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/ersinkoc/SyncKit/compare/v1.1.2...v1.2.0
[1.1.0]: https://github.com/ersinkoc/SyncKit/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/ersinkoc/SyncKit/releases/tag/v1.0.0
