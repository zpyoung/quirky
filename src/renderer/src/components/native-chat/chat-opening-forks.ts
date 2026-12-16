// An opening fork belongs to the source chat, even if its view is released and mounted again.
const openingForks = new Map<string, { draft: string | undefined }>()
const forkListeners = new Set<() => void>()

function publish(): void {
  forkListeners.forEach((listener) => listener())
}

export function subscribeToOpeningForks(listener: () => void): () => void {
  forkListeners.add(listener)
  return () => {
    forkListeners.delete(listener)
  }
}

export function readOpeningFork(key: string): { draft: string | undefined } | undefined {
  return openingForks.get(key)
}

export function startOpeningFork(key: string, draft: string | undefined): void {
  openingForks.set(key, { draft })
  publish()
}

export function finishOpeningFork(key: string): void {
  openingForks.delete(key)
  publish()
}
