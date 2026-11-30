// Vitest setup: real IndexedDB semantics in Node via fake-indexeddb, and Web Crypto
// on Node 18 (where globalThis.crypto is not exposed by default).
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { webcrypto } from 'node:crypto'
import { beforeEach } from 'vitest'

if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
}

beforeEach(() => {
  // Fresh, isolated IndexedDB for every test
  globalThis.indexedDB = new IDBFactory()
})
