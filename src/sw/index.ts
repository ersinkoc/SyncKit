/**
 * Service worker utilities.
 *
 * - Page side: `registerServiceWorker()` and friends.
 * - Service worker side: `setupSWHandlers()`, `createDefaultSyncHandler()`,
 *   `processSyncQueue()`.
 */
import { setupSWHandlers } from './handler'

export * from './handler'
export * from './register'
export { SERVICE_WORKER_TEMPLATE, generateServiceWorker } from './template'

/**
 * @deprecated Use `setupSWHandlers()`. Kept as an alias: in 1.0.0 this export was a
 * placeholder that only logged a warning.
 */
export const registerSyncHandler = setupSWHandlers
