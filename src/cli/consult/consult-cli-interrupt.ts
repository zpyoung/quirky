const STOP_TIMEOUT_MS = 2_000
const SIGINT_EXIT_CODE = 130
const SIGTERM_EXIT_CODE = 143

type SignalSource = {
  once(signal: 'SIGINT' | 'SIGTERM', listener: () => void): unknown
  off(signal: 'SIGINT' | 'SIGTERM', listener: () => void): unknown
}

/**
 * Stops the peers still replying when the process is interrupted while it waits on them, so an
 * abandoned consult doesn't keep peers working for nobody. Best effort: a failed stop never blocks
 * the exit. Returns the disposer that restores default signal handling.
 */
export function stopPeersOnInterrupt(
  stopPeer: (peerKey: string, timeoutMs: number) => Promise<unknown>,
  peerKeys: readonly string[],
  exit: (code: number) => void = (code) => process.exit(code),
  signals: SignalSource = process
): () => void {
  const handlerFor = (exitCode: number) => async (): Promise<void> => {
    await Promise.allSettled(peerKeys.map((peerKey) => stopPeer(peerKey, STOP_TIMEOUT_MS)))
    exit(exitCode)
  }
  const onSigint = handlerFor(SIGINT_EXIT_CODE)
  const onSigterm = handlerFor(SIGTERM_EXIT_CODE)
  signals.once('SIGINT', onSigint)
  signals.once('SIGTERM', onSigterm)
  return () => {
    signals.off('SIGINT', onSigint)
    signals.off('SIGTERM', onSigterm)
  }
}
