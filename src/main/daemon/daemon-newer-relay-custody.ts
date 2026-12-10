const relayReaders = new Map<string, number>()
const stopping = new Set<string>()

function generation(runtimeDir: string, version: number): string {
  return `${runtimeDir}\0${version}`
}

/** A downgraded app can use relay RPCs, but terminal reopen must not stop this daemon in the meantime. */
export function retainNewerDaemonRelay(runtimeDir: string, version: number): (() => void) | null {
  const key = generation(runtimeDir, version)
  if (stopping.has(key)) {
    return null
  }
  relayReaders.set(key, (relayReaders.get(key) ?? 0) + 1)
  return () => {
    const count = relayReaders.get(key) ?? 0
    if (count <= 1) {
      relayReaders.delete(key)
    } else {
      relayReaders.set(key, count - 1)
    }
  }
}

export async function stopNewerDaemonWithoutRelayReaders(
  runtimeDir: string,
  version: number,
  stop: () => Promise<boolean>
): Promise<boolean> {
  const key = generation(runtimeDir, version)
  if (relayReaders.has(key) || stopping.has(key)) {
    return false
  }
  stopping.add(key)
  try {
    return await stop()
  } finally {
    stopping.delete(key)
  }
}
