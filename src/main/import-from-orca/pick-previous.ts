/** The current values of the keys an update is about to write, for undoing it. */
export function pickPrevious<T extends object>(current: T, updates: Partial<T>): Partial<T> {
  const previous: Partial<T> = {}
  for (const key in updates) {
    previous[key] = current[key]
  }
  return previous
}
