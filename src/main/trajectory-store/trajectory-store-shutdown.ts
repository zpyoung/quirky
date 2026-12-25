// Holds no store code, so both quit paths can load it without loading the store.
let closeStore: (() => Promise<void>) | null = null
let stopping = false

export function closeTrajectoryStoreOnShutdown(close: () => Promise<void>): void {
  closeStore = close
  if (stopping) {
    void close()
  }
}

/** Awaited on quit, or the next Quirky could attach to the server this one is still stopping. */
export async function shutdownTrajectoryStore(): Promise<void> {
  stopping = true
  await closeStore?.()
}
