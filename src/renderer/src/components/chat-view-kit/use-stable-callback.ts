import { useCallback, useLayoutEffect, useRef } from 'react'

/** One function for the caller's whole life that always runs the newest `fn`. */
export function useStableCallback<A extends unknown[], R>(
  fn: (...args: A) => R
): (...args: A) => R {
  const latest = useRef(fn)
  useLayoutEffect(() => {
    latest.current = fn
  })
  return useCallback((...args: A) => latest.current(...args), [])
}
