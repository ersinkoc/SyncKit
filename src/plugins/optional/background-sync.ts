import type { Plugin, SyncKit, Unsubscribe } from '../../types'

interface SyncRegistrationLike {
  sync?: { register(tag: string): Promise<void>; getTags(): Promise<string[]> }
  periodicSync?: {
    register(tag: string, options?: { minInterval: number }): Promise<void>
    unregister(tag: string): Promise<void>
  }
}

function hasServiceWorker(): boolean {
  return typeof navigator !== 'undefined' && navigator !== null && 'serviceWorker' in navigator
}

function hasGlobal(name: string): boolean {
  return typeof globalThis !== 'undefined' && name in globalThis
}

/**
 * Background Sync options.
 */
export interface BackgroundSyncOptions {
  /**
   * Service worker registration.
   * Required for background sync to work.
   */
  swRegistration?: ServiceWorkerRegistration

  /**
   * Tag prefix for background sync events.
   * @default 'synckit-sync'
   */
  tagPrefix?: string

  /**
   * Enable periodic background sync.
   * Requires Periodic Background Sync API support.
   * @default false
   */
  periodicSync?: boolean

  /**
   * Interval for periodic sync (ms).
   * @default 3600000 (1 hour)
   */
  periodicInterval?: number

  /**
   * Register a background sync (tag = `tagPrefix`) automatically when an operation
   * is pushed while offline or a sync attempt fails, and sync when the service
   * worker posts `{ type: 'SYNC_NOW' }`.
   * @default true
   */
  autoRegister?: boolean
}

/**
 * Background Sync API exposed to users.
 */
export interface BackgroundSyncAPI {
  /**
   * Register a background sync event.
   */
  register(tag?: string): Promise<void>

  /**
   * Get all registered background sync tags.
   */
  getTags(): Promise<string[]>

  /**
   * Check if Background Sync API is supported.
   */
  isSupported(): boolean

  /**
   * Check if Periodic Background Sync API is supported.
   */
  isPeriodicSyncSupported(): boolean
}

/**
 * Background Sync Plugin - uses Background Sync API for offline sync.
 * Optional plugin (user must register manually).
 * Requires service worker registration.
 */
export class BackgroundSyncPlugin implements Plugin {
  name = 'background-sync'
  version = '1.0.0'
  type = 'optional' as const

  private options: Required<Omit<BackgroundSyncOptions, 'swRegistration'>> &
    Pick<BackgroundSyncOptions, 'swRegistration'>
  private kernel?: SyncKit
  private unsubscribes: Unsubscribe[] = []
  private messageListener?: (event: MessageEvent) => void
  api!: BackgroundSyncAPI

  constructor(options: BackgroundSyncOptions = {}) {
    this.options = {
      swRegistration: options.swRegistration,
      tagPrefix: options.tagPrefix || 'synckit-sync',
      periodicSync: options.periodicSync ?? false,
      periodicInterval: options.periodicInterval || 3600000,
      autoRegister: options.autoRegister ?? true,
    }
  }

  async install(kernel: SyncKit): Promise<void> {
    this.kernel = kernel

    // Check if Background Sync is supported
    if (!this.isSupported()) {
      console.warn('[synckit] Background Sync API not supported. Plugin will be inactive.')
    } else if (this.options.autoRegister) {
      this.unsubscribes.push(
        kernel.on('push', () => {
          if (!kernel.isOnline()) void this.register(this.options.tagPrefix)
        }),
        kernel.on('sync-error', (event) => {
          if (event.willRetry || !kernel.isOnline()) void this.register(this.options.tagPrefix)
        })
      )
      // The service worker asks open pages to sync instead of sending duplicates
      this.messageListener = (event: MessageEvent) => {
        const data = event.data as { type?: string } | null
        if (data?.type === 'SYNC_NOW' && this.kernel) {
          void this.kernel.sync().catch((error) => {
            console.error('[synckit] Sync requested by service worker failed:', error)
          })
        }
      }
      navigator.serviceWorker.addEventListener('message', this.messageListener)
    }

    // Register periodic sync if enabled
    if (this.options.periodicSync && this.isPeriodicSyncSupported()) {
      await this.registerPeriodicSync()
    }

    // Expose API
    this.api = {
      register: this.register.bind(this),
      getTags: this.getTags.bind(this),
      isSupported: this.isSupported.bind(this),
      isPeriodicSyncSupported: this.isPeriodicSyncSupported.bind(this),
    }
  }

  async uninstall(): Promise<void> {
    this.unsubscribes.forEach((unsub) => unsub())
    this.unsubscribes = []
    if (this.messageListener && hasServiceWorker()) {
      navigator.serviceWorker.removeEventListener('message', this.messageListener)
    }
    this.messageListener = undefined
    this.kernel = undefined

    // Unregister periodic sync if enabled
    if (this.options.periodicSync && this.isPeriodicSyncSupported()) {
      await this.unregisterPeriodicSync()
    }
  }

  /**
   * Register a background sync event.
   * @private
   */
  private async register(tag?: string): Promise<void> {
    if (!this.isSupported()) {
      return
    }

    const swRegistration = this.options.swRegistration as SyncRegistrationLike | undefined
    if (!swRegistration?.sync) {
      return
    }

    try {
      const syncTag = tag || `${this.options.tagPrefix}-${Date.now()}`
      await swRegistration.sync.register(syncTag)
    } catch (error) {
      console.error('[synckit] Failed to register background sync:', error)
    }
  }

  /**
   * Get all registered background sync tags.
   * @private
   */
  private async getTags(): Promise<string[]> {
    if (!this.isSupported()) {
      return []
    }

    const swRegistration = this.options.swRegistration as SyncRegistrationLike | undefined
    if (!swRegistration?.sync) {
      return []
    }

    try {
      return await swRegistration.sync.getTags()
    } catch (error) {
      console.error('[synckit] Failed to get background sync tags:', error)
      return []
    }
  }

  /**
   * Check if Background Sync API is supported.
   * @private
   */
  private isSupported(): boolean {
    return (
      hasServiceWorker() && hasGlobal('SyncManager') && this.options.swRegistration !== undefined
    )
  }

  /**
   * Check if Periodic Background Sync API is supported.
   * @private
   */
  private isPeriodicSyncSupported(): boolean {
    return (
      hasServiceWorker() &&
      hasGlobal('PeriodicSyncManager') &&
      this.options.swRegistration !== undefined
    )
  }

  /**
   * Register periodic background sync.
   * @private
   */
  private async registerPeriodicSync(): Promise<void> {
    if (!this.isPeriodicSyncSupported()) {
      return
    }

    const swRegistration = this.options.swRegistration as SyncRegistrationLike | undefined
    if (!swRegistration?.periodicSync) {
      return
    }

    try {
      const status = await navigator.permissions.query({
        name: 'periodic-background-sync' as PermissionName,
      })

      if (status.state === 'granted') {
        await swRegistration.periodicSync.register(this.options.tagPrefix, {
          minInterval: this.options.periodicInterval,
        })
      } else {
        console.warn('[synckit] Periodic background sync permission not granted')
      }
    } catch (error) {
      console.error('[synckit] Failed to register periodic background sync:', error)
    }
  }

  /**
   * Unregister periodic background sync.
   * @private
   */
  private async unregisterPeriodicSync(): Promise<void> {
    if (!this.isPeriodicSyncSupported()) {
      return
    }

    const swRegistration = this.options.swRegistration as SyncRegistrationLike | undefined
    if (!swRegistration?.periodicSync) {
      return
    }

    try {
      await swRegistration.periodicSync.unregister(this.options.tagPrefix)
    } catch (error) {
      console.error('[synckit] Failed to unregister periodic background sync:', error)
    }
  }
}

/**
 * Create background sync plugin instance.
 */
export function backgroundSyncPlugin(options?: BackgroundSyncOptions): BackgroundSyncPlugin {
  return new BackgroundSyncPlugin(options)
}
