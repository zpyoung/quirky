const listeners = new Set<() => void>()

export function onAppLeavingForeground(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function emitAppLeavingForeground(): void {
  for (const listener of listeners) {
    listener()
  }
}
