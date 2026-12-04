/** Largest delay setTimeout/setInterval honour; larger values (and Infinity) fire after ~1 ms. */
export const MAX_TIMER_DELAY = 2_147_483_647

/**
 * Timer delay for a user-supplied duration: `null` (never fire) for 0, negative,
 * NaN or Infinity; finite values above the timer limit are capped to it.
 */
export function timerDelay(ms: number | undefined): number | null {
  if (typeof ms !== 'number' || !(ms > 0) || !Number.isFinite(ms)) return null
  return Math.min(ms, MAX_TIMER_DELAY)
}
