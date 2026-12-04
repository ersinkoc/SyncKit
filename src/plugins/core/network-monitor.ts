import type { Plugin, SyncKit, Unsubscribe } from '../../types'
import { callSafely } from '../../utils/call-safely'

/**
 * Connection type from Network Information API.
 */
export type ConnectionType =
  'bluetooth' | 'cellular' | 'ethernet' | 'wifi' | 'wimax' | 'other' | 'none' | 'unknown'

/**
 * Effective connection type from Network Information API.
 */
export type EffectiveConnectionType = 'slow-2g' | '2g' | '3g' | '4g'

/**
 * Network Monitor API exposed to users.
 */
export interface NetworkMonitorAPI {
  isOnline(): boolean
  getConnectionType(): ConnectionType | null
  getEffectiveType(): EffectiveConnectionType | null
  onStatusChange(handler: (online: boolean) => void): Unsubscribe
}

/**
 * Network Monitor options.
 */
export interface NetworkMonitorOptions {
  pingUrl?: string
  pingInterval?: number
  pingTimeout?: number
}

/**
 * Read `navigator.onLine`, treating a missing value as online.
 * Node.js >= 21, React Native and some embedded webviews expose `navigator`
 * without an `onLine` boolean; only an explicit `false` means offline.
 */
export function readNavigatorOnline(): boolean {
  if (typeof navigator === 'undefined' || navigator === null) {
    return true
  }
  return (navigator as { onLine?: unknown }).onLine !== false
}

type TimerHandle = ReturnType<typeof setTimeout>

interface NetworkInformationLike {
  type?: ConnectionType
  effectiveType?: EffectiveConnectionType
}

function getConnection(): NetworkInformationLike | undefined {
  if (typeof navigator === 'undefined' || navigator === null) {
    return undefined
  }
  const nav = navigator as {
    connection?: NetworkInformationLike
    mozConnection?: NetworkInformationLike
    webkitConnection?: NetworkInformationLike
  }
  return nav.connection || nav.mozConnection || nav.webkitConnection
}

function hasWindowEvents(): boolean {
  return typeof window !== 'undefined' && typeof window.addEventListener === 'function'
}

/**
 * Network Monitor Plugin - detects online/offline status.
 * Core plugin (always loaded).
 */
export class NetworkMonitorPlugin implements Plugin {
  name = 'network-monitor'
  version = '1.0.0'
  type = 'core' as const

  private kernel?: SyncKit
  private isOnlineState: boolean = readNavigatorOnline()
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private debounceTimer: TimerHandle | null = null
  /** Pings in flight, with their timeout timers (cancelled on uninstall). */
  private pings: Map<AbortController, TimerHandle> = new Map()
  private statusHandlers: Set<(online: boolean) => void> = new Set()
  private options: NetworkMonitorOptions

  api!: NetworkMonitorAPI

  constructor(options: NetworkMonitorOptions = {}) {
    this.options = {
      pingUrl: options.pingUrl,
      // `??` so an explicit undefined keeps the default instead of a ~0 ms timer
      pingInterval: options.pingInterval ?? 30000,
      pingTimeout: options.pingTimeout ?? 5000,
    }
  }

  install(kernel: SyncKit): void {
    this.kernel = kernel
    this.isOnlineState = readNavigatorOnline()

    // Listen to browser events
    if (hasWindowEvents()) {
      window.addEventListener('online', this.handleOnline)
      window.addEventListener('offline', this.handleOffline)
    }

    // Start ping checks if configured
    if (this.options.pingUrl) {
      this.startPingChecks()
    }

    // Expose API
    this.api = {
      isOnline: () => this.isOnlineState,
      getConnectionType: this.getConnectionType.bind(this),
      getEffectiveType: this.getEffectiveType.bind(this),
      onStatusChange: this.onStatusChange.bind(this),
    }
  }

  uninstall(): void {
    // Remove event listeners
    if (hasWindowEvents()) {
      window.removeEventListener('online', this.handleOnline)
      window.removeEventListener('offline', this.handleOffline)
    }

    // Clear timers
    if (this.pingTimer) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }

    // Cancel pings in flight
    this.pings.forEach((timeout, controller) => {
      clearTimeout(timeout)
      controller.abort()
    })
    this.pings.clear()

    // Clear handlers
    this.statusHandlers.clear()
    this.kernel = undefined
  }

  /**
   * Handle online event.
   * @private
   */
  private handleOnline = (): void => {
    this.debounce(() => {
      if (this.isOnlineState !== true) {
        this.isOnlineState = true
        this.notifyStatusChange(true)
        if (this.kernel) {
          this.kernel.emit({ type: 'online', timestamp: Date.now() })
        }
      }
    })
  }

  /**
   * Handle offline event.
   * @private
   */
  private handleOffline = (): void => {
    this.debounce(() => {
      if (this.isOnlineState !== false) {
        this.isOnlineState = false
        this.notifyStatusChange(false)
        if (this.kernel) {
          this.kernel.emit({ type: 'offline', timestamp: Date.now() })
        }
      }
    })
  }

  /**
   * Debounce status changes to prevent rapid toggling.
   * @private
   */
  private debounce(fn: () => void): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      fn()
    }, 300)
  }

  /**
   * Perform ping check.
   * @private
   */
  private async pingCheck(): Promise<void> {
    if (!this.options.pingUrl) {
      return
    }

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.options.pingTimeout)
    this.pings.set(controller, timeout)
    try {
      await fetch(this.options.pingUrl, {
        method: 'HEAD',
        signal: controller.signal,
        cache: 'no-cache',
        mode: 'no-cors', // Allow cross-origin ping
      })
      if (!this.pings.has(controller)) return // uninstalled meanwhile

      // If we get here without error, we're online
      if (this.isOnlineState !== true) {
        this.isOnlineState = true
        this.notifyStatusChange(true)
        if (this.kernel) {
          this.kernel.emit({ type: 'online', timestamp: Date.now() })
        }
      }
    } catch {
      if (!this.pings.has(controller)) return // uninstalled meanwhile
      // Network error = offline
      if (this.isOnlineState !== false) {
        this.isOnlineState = false
        this.notifyStatusChange(false)
        if (this.kernel) {
          this.kernel.emit({ type: 'offline', timestamp: Date.now() })
        }
      }
    } finally {
      clearTimeout(timeout)
      this.pings.delete(controller)
    }
  }

  /**
   * Start periodic ping checks.
   * @private
   */
  private startPingChecks(): void {
    if (this.pingTimer) {
      return
    }

    this.pingTimer = setInterval(() => {
      void this.pingCheck()
    }, this.options.pingInterval)

    // Do initial ping check
    void this.pingCheck()
  }

  /**
   * Get connection type from Network Information API.
   * @private
   */
  private getConnectionType(): ConnectionType | null {
    return getConnection()?.type || null
  }

  /**
   * Get effective connection type from Network Information API.
   * @private
   */
  private getEffectiveType(): EffectiveConnectionType | null {
    return getConnection()?.effectiveType || null
  }

  /**
   * Subscribe to status changes.
   * @private
   */
  private onStatusChange(handler: (online: boolean) => void): Unsubscribe {
    this.statusHandlers.add(handler)
    return () => {
      this.statusHandlers.delete(handler)
    }
  }

  /**
   * Notify all status change handlers.
   * @private
   */
  private notifyStatusChange(online: boolean): void {
    this.statusHandlers.forEach((handler) => {
      callSafely('[synckit] Error in status change handler:', () => handler(online))
    })
  }
}

/**
 * Create network monitor plugin instance.
 */
export function networkMonitor(options?: NetworkMonitorOptions): NetworkMonitorPlugin {
  return new NetworkMonitorPlugin(options)
}
