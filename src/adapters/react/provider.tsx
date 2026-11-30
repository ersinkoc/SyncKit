import React, { useState, useEffect, useRef, type ReactNode } from 'react'
import { createSyncKit } from '../../index'
import type { SyncKit, SyncKitConfig, Plugin, QueueStatus, Operation } from '../../types'
import { SyncKitContext, type SyncKitContextValue } from './context'

/**
 * SyncKit Provider props.
 */
export interface SyncKitProviderProps {
  children: ReactNode
  /** Configuration (read once, when the provider mounts). */
  config: SyncKitConfig
  /** Extra plugins, registered before the queue is loaded. */
  plugins?: Plugin[]
  /** Rendered until the instance is initialized (default: nothing). */
  fallback?: ReactNode
  /** Called if initialization fails. */
  onError?: (error: Error) => void
}

/**
 * SyncKit Provider - creates and manages SyncKit instance for React.
 *
 * One instance is created per mounted provider (in an effect, so server rendering and
 * React StrictMode's double effects never leak instances or window listeners).
 *
 * @example
 * ```tsx
 * <SyncKitProvider
 *   config={{
 *     name: 'my-app',
 *     storage: 'indexeddb',
 *     executor: async (op) => { ... }
 *   }}
 *   plugins={[compressionPlugin(), analyticsPlugin()]}
 * >
 *   <App />
 * </SyncKitProvider>
 * ```
 */
export function SyncKitProvider({
  children,
  config,
  plugins,
  fallback = null,
  onError,
}: SyncKitProviderProps) {
  const [value, setValue] = useState<SyncKitContextValue | null>(null)
  // Keep the initial props: changing them does not re-create the instance.
  const initial = useRef({ config, plugins, onError })

  useEffect(() => {
    const { config: cfg, plugins: extra, onError: reportError } = initial.current
    let active = true
    let ready = false
    let instance: SyncKit
    try {
      instance = createSyncKit({
        ...cfg,
        plugins: [...(cfg.plugins ?? []), ...(extra ?? [])],
      })
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      if (reportError) reportError(err)
      else console.error('[synckit] Failed to create SyncKit:', err)
      return
    }

    const publish = (status?: QueueStatus, queue?: Operation[]) => {
      if (!active || !ready) return
      setValue({
        instance,
        status: status ?? instance.getStatus(),
        queue: queue ?? [...instance.getQueue()],
        isOnline: instance.isOnline(),
      })
    }

    const unsubscribes = [
      instance.on('status-change', (event) => publish(event.status)),
      instance.on('queue-change', (event) => publish(undefined, [...event.queue])),
      instance.on('online', () => publish()),
      instance.on('offline', () => publish()),
    ]

    instance
      .init()
      .then(() => {
        ready = true
        publish()
      })
      .catch((error: unknown) => {
        if (!active) return
        const err = error instanceof Error ? error : new Error(String(error))
        if (reportError) reportError(err)
        else console.error('[synckit] Failed to initialize SyncKit:', err)
      })

    return () => {
      active = false
      unsubscribes.forEach((unsub) => unsub())
      instance.destroy().catch((error: unknown) => {
        console.error('[synckit] Failed to destroy SyncKit:', error)
      })
    }
  }, [])

  // Don't render children until initialized
  if (!value) {
    return <>{fallback}</>
  }

  return <SyncKitContext.Provider value={value}>{children}</SyncKitContext.Provider>
}
