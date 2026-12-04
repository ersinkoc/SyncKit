import { timerDelay } from '../utils/timer'

/**
 * Service Worker Registration Utilities.
 * Provides helpers for registering and managing service workers.
 */

function hasServiceWorker(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    navigator !== null &&
    'serviceWorker' in navigator &&
    !!navigator.serviceWorker
  )
}

/** Auto-update timer of each registration (stopped on re-registration and unregistration). */
const updateTimers = new WeakMap<ServiceWorkerRegistration, ReturnType<typeof setInterval>>()

/**
 * Service worker registration options.
 */
export interface SWRegistrationOptions {
  /**
   * Path to the service worker file.
   * @default '/sw.js'
   */
  swPath?: string

  /**
   * Scope for the service worker.
   * @default '/'
   */
  scope?: string

  /**
   * Update check strategy.
   * @default 'lazy'
   */
  updateViaCache?: 'imports' | 'all' | 'none'

  /**
   * Called when service worker is registered.
   */
  onRegistered?: (registration: ServiceWorkerRegistration) => void

  /**
   * Called when service worker registration fails.
   */
  onError?: (error: Error) => void

  /**
   * Called when a new service worker is found.
   */
  onUpdateFound?: (registration: ServiceWorkerRegistration) => void

  /**
   * Called when a new service worker becomes active.
   */
  onUpdated?: (registration: ServiceWorkerRegistration) => void

  /**
   * Auto-update interval (ms).
   * Set to 0 to disable auto-update.
   * @default 3600000 (1 hour)
   */
  autoUpdateInterval?: number
}

/**
 * Register a service worker.
 */
export async function registerServiceWorker(
  options: SWRegistrationOptions = {}
): Promise<ServiceWorkerRegistration | null> {
  // Check if service workers are supported
  if (!hasServiceWorker()) {
    console.warn('Service Workers not supported in this browser')
    return null
  }

  const {
    swPath = '/sw.js',
    scope = '/',
    updateViaCache = 'none',
    onRegistered,
    onError,
    onUpdateFound,
    onUpdated,
    autoUpdateInterval = 3600000,
  } = options

  try {
    const registration = await navigator.serviceWorker.register(swPath, {
      scope,
      updateViaCache,
    })

    // Handle update found
    registration.addEventListener('updatefound', () => {
      const newWorker = registration.installing

      if (newWorker) {
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'activated') {
            onUpdated?.(registration)
          }
        })
      }

      onUpdateFound?.(registration)
    })

    // Auto-update check (the interval does not keep a Node.js process alive)
    clearInterval(updateTimers.get(registration))
    updateTimers.delete(registration)
    // (Infinity means no periodic checks; intervals above the timer limit are capped)
    const updateInterval = timerDelay(autoUpdateInterval)
    if (updateInterval !== null) {
      const timer = setInterval(() => {
        registration.update().catch((error) => {
          console.error('Failed to check for service worker updates:', error)
        })
      }, updateInterval)
      ;(timer as { unref?: () => void }).unref?.()
      updateTimers.set(registration, timer)
    }

    onRegistered?.(registration)
    return registration
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error))
    onError?.(err)
    console.error('Service worker registration failed:', err)
    return null
  }
}

/**
 * Unregister a service worker.
 */
export async function unregisterServiceWorker(): Promise<boolean> {
  if (!hasServiceWorker()) {
    return false
  }

  try {
    const registration = await navigator.serviceWorker.ready
    const unregistered = await registration.unregister()
    if (unregistered) {
      clearInterval(updateTimers.get(registration))
      updateTimers.delete(registration)
    }
    return unregistered
  } catch (error) {
    console.error('Service worker unregistration failed:', error)
    return false
  }
}

/**
 * Wait for service worker to be ready.
 */
export async function waitForServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!hasServiceWorker()) {
    return null
  }

  try {
    return await navigator.serviceWorker.ready
  } catch (error) {
    console.error('Error waiting for service worker:', error)
    return null
  }
}

/**
 * Check if service worker is registered.
 */
export async function isServiceWorkerRegistered(): Promise<boolean> {
  if (!hasServiceWorker()) {
    return false
  }

  try {
    const registration = await navigator.serviceWorker.getRegistration()
    return !!registration
  } catch {
    return false
  }
}

/**
 * Update service worker.
 */
export async function updateServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!hasServiceWorker()) {
    return null
  }

  try {
    const registration = await navigator.serviceWorker.ready
    await registration.update()
    return registration
  } catch (error) {
    console.error('Service worker update failed:', error)
    return null
  }
}

/**
 * Skip waiting and activate new service worker immediately.
 */
export function skipWaiting(): void {
  if (!hasServiceWorker()) {
    return
  }

  navigator.serviceWorker.controller?.postMessage({ type: 'SKIP_WAITING' })
}

/**
 * Claim clients for the active service worker.
 */
export function claimClients(): void {
  if (!hasServiceWorker()) {
    return
  }

  navigator.serviceWorker.controller?.postMessage({ type: 'CLAIM_CLIENTS' })
}
