import type { Plugin, SyncKit, Operation } from '../../types'
import { base64ToBytes, bytesToBase64 } from '../../utils/base64'

/**
 * Encryption options.
 */
export interface EncryptionOptions {
  /**
   * Encryption key or passphrase.
   * A string is stretched into an AES-GCM key with PBKDF2 (SHA-256, 100k iterations).
   */
  key: string | CryptoKey

  /**
   * Salt for key derivation (required if key is a string).
   * Should be unique per application.
   */
  salt?: string

  /**
   * Encrypt operation payloads at rest (in the storage adapter).
   * @default true
   */
  encryptStorage?: boolean

  /**
   * Encrypt payloads handed to the executor.
   * Note: User's executor (or server) must decrypt them.
   * @default false
   */
  encryptNetwork?: boolean
}

/**
 * Encrypted payload envelope.
 */
export interface EncryptedPayload {
  __encrypted: true
  iv: string
  data: string
}

/**
 * Encryption API exposed to users.
 */
export interface EncryptionAPI {
  /**
   * Manually encrypt a payload.
   */
  encrypt(payload: unknown): Promise<{ iv: string; data: string }>

  /**
   * Manually decrypt a payload.
   */
  decrypt(encrypted: { iv: string; data: string }): Promise<unknown>

  /**
   * Rotate encryption key. Data already in storage keeps the old key until the queue
   * is written again.
   */
  rotateKey(newKey: string | CryptoKey, newSalt?: string): Promise<void>
}

function isEncryptedPayload(value: unknown): value is EncryptedPayload {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as EncryptedPayload).__encrypted === true &&
    typeof (value as EncryptedPayload).iv === 'string' &&
    typeof (value as EncryptedPayload).data === 'string'
  )
}

/**
 * Encryption Plugin - encrypts operation payloads with AES-GCM (Web Crypto API).
 * Optional plugin (user must register manually; pass it in `plugins` so the key is
 * ready before the stored queue is loaded).
 *
 * Only `payload` is encrypted; resource, method and metadata stay readable.
 */
export class EncryptionPlugin implements Plugin {
  name = 'encryption'
  version = '1.0.0'
  type = 'optional' as const

  private options: Required<Omit<EncryptionOptions, 'salt'>> & Pick<EncryptionOptions, 'salt'>
  private cryptoKey?: CryptoKey
  api!: EncryptionAPI

  constructor(options: EncryptionOptions) {
    if (!options || options.key === undefined || options.key === null || options.key === '') {
      throw new Error('Encryption plugin requires a key')
    }
    this.options = {
      key: options.key,
      salt: options.salt,
      encryptStorage: options.encryptStorage ?? true,
      encryptNetwork: options.encryptNetwork ?? false,
    }
  }

  async install(_kernel: SyncKit): Promise<void> {
    // Check if Web Crypto API is available
    if (typeof crypto === 'undefined' || !crypto.subtle) {
      throw new Error('Web Crypto API not available. Encryption plugin cannot be used.')
    }

    // Derive key if string provided
    if (typeof this.options.key === 'string') {
      if (!this.options.salt) {
        throw new Error('Salt is required when using passphrase-based encryption')
      }
      this.cryptoKey = await this.deriveKey(this.options.key, this.options.salt)
    } else {
      this.cryptoKey = this.options.key
    }

    // Expose API
    this.api = {
      encrypt: this.encrypt.bind(this),
      decrypt: this.decrypt.bind(this),
      rotateKey: this.rotateKey.bind(this),
    }
  }

  async uninstall(): Promise<void> {
    this.cryptoKey = undefined
  }

  /**
   * Plugin hooks.
   */
  hooks = {
    /** Encrypt payloads before they are written to storage. */
    beforePersist: async (operation: Operation): Promise<Operation> => {
      if (!this.options.encryptStorage || isEncryptedPayload(operation.payload)) {
        return operation
      }
      return { ...operation, payload: await this.envelope(operation.payload) }
    },

    /** Decrypt payloads loaded from storage (fails loudly on a wrong key). */
    afterLoad: async (operation: Operation): Promise<Operation> => {
      if (!isEncryptedPayload(operation.payload)) {
        return operation
      }
      try {
        return { ...operation, payload: await this.decrypt(operation.payload) }
      } catch (error) {
        throw new Error(
          `Could not decrypt stored operation '${operation.id}' (wrong key or salt?): ${
            (error as Error)?.message ?? error
          }`,
          { cause: error }
        )
      }
    },

    /** Encrypt the copy handed to the executor (queue stays in plaintext in memory). */
    beforeExecute: async (operation: Operation): Promise<Operation> => {
      if (!this.options.encryptNetwork || isEncryptedPayload(operation.payload)) {
        return operation
      }
      return { ...operation, payload: await this.envelope(operation.payload) }
    },
  }

  private async envelope(payload: unknown): Promise<EncryptedPayload> {
    return { __encrypted: true, ...(await this.encrypt(payload)) }
  }

  /**
   * Derive encryption key from passphrase using PBKDF2.
   * @private
   */
  private async deriveKey(passphrase: string, salt: string): Promise<CryptoKey> {
    // Import passphrase as key material
    const encoder = new TextEncoder()
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      encoder.encode(passphrase),
      'PBKDF2',
      false,
      ['deriveBits', 'deriveKey']
    )

    // Derive key using PBKDF2
    return crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: encoder.encode(salt),
        iterations: 100000,
        hash: 'SHA-256',
      },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    )
  }

  /**
   * Encrypt payload using AES-GCM.
   * @private
   */
  private async encrypt(payload: unknown): Promise<{ iv: string; data: string }> {
    if (!this.cryptoKey) {
      throw new Error('Encryption key not initialized')
    }

    // Generate random IV
    const iv = crypto.getRandomValues(new Uint8Array(12))

    // Serialize payload (undefined is stored as null)
    const data = new TextEncoder().encode(JSON.stringify(payload ?? null))

    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.cryptoKey, data)

    return {
      iv: bytesToBase64(iv),
      data: bytesToBase64(new Uint8Array(encrypted)),
    }
  }

  /**
   * Decrypt payload using AES-GCM.
   * @private
   */
  private async decrypt(encrypted: { iv: string; data: string }): Promise<unknown> {
    if (!this.cryptoKey) {
      throw new Error('Encryption key not initialized')
    }

    const iv = base64ToBytes(encrypted.iv)
    const data = base64ToBytes(encrypted.data)

    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      this.cryptoKey,
      data as BufferSource
    )

    return JSON.parse(new TextDecoder().decode(decrypted))
  }

  /**
   * Rotate encryption key.
   * @private
   */
  private async rotateKey(newKey: string | CryptoKey, newSalt?: string): Promise<void> {
    if (typeof newKey === 'string') {
      if (!newSalt) {
        throw new Error('Salt is required when using passphrase-based encryption')
      }
      this.cryptoKey = await this.deriveKey(newKey, newSalt)
      this.options.salt = newSalt
    } else {
      this.cryptoKey = newKey
    }
    this.options.key = newKey
  }
}

/**
 * Create encryption plugin instance.
 */
export function encryptionPlugin(options: EncryptionOptions): EncryptionPlugin {
  return new EncryptionPlugin(options)
}
