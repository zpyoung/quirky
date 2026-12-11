/**
 * A queue per key: each `body` starts only after every earlier one for the same key settled,
 * whether it resolved or threw. Keys with nothing queued hold no memory.
 */
export function createKeyedPromiseQueue(): <T>(key: string, body: () => Promise<T>) => Promise<T> {
  const tails = new Map<string, Promise<unknown>>()
  return <T>(key: string, body: () => Promise<T>): Promise<T> => {
    const previous = tails.get(key) ?? Promise.resolve()
    const next = previous.then(body, body)
    const settled = next.catch(() => undefined)
    tails.set(key, settled)
    void settled.then(() => {
      if (tails.get(key) === settled) {
        tails.delete(key)
      }
    })
    return next
  }
}
