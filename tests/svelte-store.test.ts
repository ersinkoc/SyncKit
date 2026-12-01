/**
 * Regression: the Svelte adapter imported `svelte/store` at runtime, so its
 * CommonJS entry failed with ERR_REQUIRE_ESM on Node without `require(esm)`.
 * The local store must behave like `svelte/store`; this replays the same
 * scenario against both and compares what subscribers saw.
 */
import { describe, it, expect } from 'vitest'
import * as svelte from 'svelte/store'
import * as local from '../src/adapters/svelte/svelte-store'

type Impl = Pick<typeof svelte, 'writable' | 'readable' | 'get'>

function scenario(impl: Impl): unknown[] {
  const log: unknown[] = []
  const starts: string[] = []
  const w = impl.writable(1, () => {
    starts.push('start')
    return () => starts.push('stop')
  })
  w.set(2) // no subscriber yet: value changes, nobody notified
  const a = (v: unknown) => log.push(['a', v])
  const offA = w.subscribe(a)
  const offA2 = w.subscribe(a) // same callback twice counts twice
  w.set(2) // unchanged primitive: no notification
  w.update((v) => v + 1)
  const obj = { n: 1 }
  const o = impl.writable(obj)
  const offO = o.subscribe((v) => log.push(['o', v.n]))
  o.set(obj) // same object still notifies
  offA()
  w.set(4)
  offA2()
  w.set(5)
  offO()
  log.push(['get', impl.get(w), starts.join(',')])

  const r = impl.readable(0, (set) => {
    set(1)
    return () => log.push('readable-stop')
  })
  log.push(['readable', impl.get(r)])
  const n = impl.readable(NaN)
  const offN = n.subscribe((v) => log.push(['nan', v]))
  offN()
  return log
}

describe('local svelte store', () => {
  it('behaves like svelte/store', () => {
    expect(scenario(local as unknown as Impl)).toEqual(scenario(svelte))
  })
})
