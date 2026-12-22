import { useState } from 'react'

/** `value`, or the earlier one while it reads the same, so a caller redraws only on a change. */
export function useStableByContent<T>(value: T, same: (a: T, b: T) => boolean): T {
  const [held, setHeld] = useState(value)
  if (held !== value && !same(held, value)) {
    setHeld(() => value)
    return value
  }
  return held
}

export function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry === b[index])
}

/** For plain data small enough to compare by writing it out. */
export function sameJson<T>(a: T, b: T): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
