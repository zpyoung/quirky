const INTERVAL_MS = 10_000

/** Re-reads while the panel is visible; a failed read waits for the next turn. */
export function autoRefresh(refresh) {
  const turn = async () => {
    if (document.visibilityState === 'visible') {
      try {
        await refresh()
      } catch {
        // The Refresh button reports failures.
      }
    }
    setTimeout(turn, INTERVAL_MS)
  }
  setTimeout(turn, INTERVAL_MS)
}
