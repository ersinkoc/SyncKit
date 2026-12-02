import type { Plugin, SyncKit, Operation } from '../../types'
import { base64ToBytes, bytesToBase64 } from '../../utils/base64'

/**
 * Compression options.
 */
export interface CompressionOptions {
  /**
   * Compression algorithm to use.
   * @default 'gzip'
   */
  algorithm?: 'gzip' | 'deflate'

  /**
   * Minimum payload size to compress (bytes of JSON).
   * Payloads smaller than this will not be compressed.
   * @default 1024 (1KB)
   */
  threshold?: number

  /**
   * Compress payloads at rest (in the storage adapter).
   * @default true
   */
  compressStorage?: boolean

  /**
   * Compress payloads handed to the executor.
   * Note: User's executor (or server) must decompress them.
   * @default false
   */
  compressNetwork?: boolean
}

/**
 * Compressed payload envelope.
 */
export interface CompressedPayload {
  __compressed: true
  algorithm: 'gzip' | 'deflate'
  data: string
}

/**
 * Compression API exposed to users.
 */
export interface CompressionAPI {
  /**
   * Manually compress a payload.
   */
  compress(payload: unknown): Promise<Uint8Array>

  /**
   * Manually decompress a payload.
   */
  decompress(compressed: Uint8Array): Promise<unknown>
}

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

function isCompressedPayload(value: unknown): value is CompressedPayload {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as CompressedPayload).__compressed === true &&
    typeof (value as CompressedPayload).data === 'string'
  )
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) chunks.push(value)
  }
  const result = new Uint8Array(chunks.reduce((acc, chunk) => acc + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.length
  }
  return result
}

/**
 * Compression Plugin - compresses operation payloads.
 * Optional plugin (user must register manually).
 * Uses the built-in CompressionStream API; without it payloads are left as-is.
 */
export class CompressionPlugin implements Plugin {
  name = 'compression'
  version = '1.0.0'
  type = 'optional' as const

  private options: Required<CompressionOptions>
  api!: CompressionAPI

  constructor(options: CompressionOptions = {}) {
    this.options = {
      algorithm: options.algorithm || 'gzip',
      threshold: options.threshold ?? 1024,
      compressStorage: options.compressStorage ?? true,
      compressNetwork: options.compressNetwork ?? false,
    }
  }

  install(_kernel: SyncKit): void {
    if (typeof CompressionStream === 'undefined') {
      console.warn(
        '[synckit] CompressionStream API not available. Payloads will not be compressed.'
      )
    }

    // Expose API
    this.api = {
      compress: this.compress.bind(this),
      decompress: this.decompress.bind(this),
    }
  }

  async uninstall(): Promise<void> {}

  /**
   * Plugin hooks.
   */
  hooks = {
    /** Compress large payloads before they are written to storage. */
    beforePersist: async (operation: Operation): Promise<Operation> => {
      if (!this.options.compressStorage) return operation
      return this.compressOperation(operation)
    },

    /** Decompress payloads loaded from storage. */
    afterLoad: async (operation: Operation): Promise<Operation> => {
      const payload = operation.payload
      if (!isCompressedPayload(payload)) return operation
      return {
        ...operation,
        payload: await this.decompressWith(base64ToBytes(payload.data), payload.algorithm),
      }
    },

    /** Compress the copy handed to the executor. */
    beforeExecute: async (operation: Operation): Promise<Operation> => {
      if (!this.options.compressNetwork) return operation
      return this.compressOperation(operation)
    },
  }

  private async compressOperation(operation: Operation): Promise<Operation> {
    if (isCompressedPayload(operation.payload) || !this.shouldCompress(operation.payload)) {
      return operation
    }
    const compressed: CompressedPayload = {
      __compressed: true,
      algorithm: this.options.algorithm,
      data: bytesToBase64(await this.compress(operation.payload)),
    }
    return { ...operation, payload: compressed }
  }

  /**
   * Check if payload should be compressed.
   * @private
   */
  private shouldCompress(payload: unknown): boolean {
    if (typeof CompressionStream === 'undefined') {
      return false
    }
    const json = JSON.stringify(payload ?? null)
    return new TextEncoder().encode(json).length >= this.options.threshold
  }

  /**
   * Compress payload using CompressionStream.
   * @private
   */
  private async compress(payload: unknown): Promise<Uint8Array> {
    if (typeof CompressionStream === 'undefined') {
      throw new Error('CompressionStream not available')
    }
    const stream = streamOf(new TextEncoder().encode(JSON.stringify(payload ?? null)))
    return readAll(
      stream.pipeThrough(
        new CompressionStream(this.options.algorithm) as unknown as ReadableWritablePair<
          Uint8Array,
          Uint8Array
        >
      )
    )
  }

  /**
   * Decompress payload using DecompressionStream.
   * @private
   */
  private async decompress(compressed: Uint8Array): Promise<unknown> {
    return this.decompressWith(compressed, this.options.algorithm)
  }

  private async decompressWith(
    compressed: Uint8Array,
    algorithm: 'gzip' | 'deflate'
  ): Promise<unknown> {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('DecompressionStream not available')
    }
    const stream = streamOf(new Uint8Array(compressed))
    const bytes = await readAll(
      stream.pipeThrough(
        new DecompressionStream(algorithm) as unknown as ReadableWritablePair<
          Uint8Array,
          Uint8Array
        >
      )
    )
    return JSON.parse(new TextDecoder().decode(bytes))
  }
}

/**
 * Create compression plugin instance.
 */
export function compressionPlugin(options?: CompressionOptions): CompressionPlugin {
  return new CompressionPlugin(options)
}
