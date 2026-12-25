/** A question that reads much may take at most this share of the time while nobody asks for it. */
const REST_FACTOR = 10
const MIN_REST_MS = 15_000
export const MAX_REST_MS = 120_000

/** When a question that began then may be asked again on its own. Zero for a quick one. */
export function restingUntil(began) {
  const ended = performance.now()
  const rest = Math.min(REST_FACTOR * (ended - began), MAX_REST_MS)
  return rest > MIN_REST_MS ? ended + rest : 0
}
