const changes = new Map<string, Promise<void>>()

/** Runs one owner's forward changes one at a time, so none binds a port another is replacing. */
export function serializePortForwardChange<T>(
  ownerKey: string,
  change: () => Promise<T>
): Promise<T> {
  const previous = changes.get(ownerKey) ?? Promise.resolve()
  const result = previous.then(change)
  const settled = result.then(
    () => {},
    () => {}
  )
  changes.set(ownerKey, settled)
  void settled.finally(() => {
    if (changes.get(ownerKey) === settled) {
      changes.delete(ownerKey)
    }
  })
  return result
}
