/**
 * Call a user callback; a throw, or a rejection of the promise it returns,
 * is logged with `message` instead of escaping.
 */
export function callSafely(message: string, fn: () => unknown): void {
  try {
    const result = fn()
    if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
      ;(result as PromiseLike<unknown>).then(undefined, (error: unknown) => {
        console.error(message, error)
      })
    }
  } catch (error) {
    console.error(message, error)
  }
}
