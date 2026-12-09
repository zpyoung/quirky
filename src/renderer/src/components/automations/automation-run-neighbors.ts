/** History is newest first, so "newer" is the previous entry. */
export function getAutomationRunNeighbors<T extends { id: string }>(
  runs: readonly T[],
  runId: string
): { newer: T | null; older: T | null } {
  const index = runs.findIndex((run) => run.id === runId)
  if (index === -1) {
    return { newer: null, older: null }
  }
  return { newer: runs[index - 1] ?? null, older: runs[index + 1] ?? null }
}

/** K/J step through runs only when focus is not typing into or inside a menu or dialog. */
export function getAutomationRunStepKey(event: {
  key: string
  defaultPrevented?: boolean
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  isComposing?: boolean
  target?: EventTarget | null
}): 'newer' | 'older' | null {
  const step = event.key === 'k' ? 'newer' : event.key === 'j' ? 'older' : null
  if (
    !step ||
    event.defaultPrevented ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return null
  }
  const target = event.target
  if (
    target instanceof Element &&
    ((target instanceof HTMLElement && target.isContentEditable) ||
      target.matches('input, textarea, select, [role="textbox"]') ||
      target.closest('[role="dialog"], [role="menu"], [role="listbox"]'))
  ) {
    return null
  }
  return step
}

/** Runs normally start within seconds of their slot; past this, start and slot are both labeled. */
export const RUN_START_DRIFT_LABEL_MS = 60_000

/** Quirky stamps `dispatchedAt` only at launch and keeps it through a later failure; skipped runs never launched. */
export function getAutomationRunStartedAt(run: {
  status: string
  dispatchedAt: number | null
}): number | null {
  return run.status.startsWith('skipped') ? null : run.dispatchedAt
}
