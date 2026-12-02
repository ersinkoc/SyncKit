// Vitest setup: real IndexedDB semantics in Node via fake-indexeddb, and Web Crypto
// on Node 18 (where globalThis.crypto is not exposed by default).
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { webcrypto } from 'node:crypto'
import { Storage } from 'happy-dom'
import { beforeEach } from 'vitest'

// Node 25+ ships its own Web Storage globals. They shadow happy-dom's (and read as
// undefined without --localstorage-file), so give each test file in-memory ones.
for (const name of ['localStorage', 'sessionStorage'] as const) {
  if (!(globalThis[name] instanceof Storage)) {
    Object.defineProperty(globalThis, name, {
      value: new Storage(),
      configurable: true,
      writable: true,
    })
  }
}

if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
}

beforeEach(() => {
  // Fresh, isolated IndexedDB for every test
  globalThis.indexedDB = new IDBFactory()
})
