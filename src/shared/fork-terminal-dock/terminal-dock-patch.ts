import type { TerminalDockPaneState } from './terminal-dock-pane-state'
import { DEFAULT_GUTTER_ROWS } from './terminal-dock-gutter-rows'

// Why: clients now prune retired panes via the removal path below, but this
// cap remains the backstop for clients that never prune (old clients, or a
// client that crashes before pruning); sized well above any real split layout.
export const MAX_TERMINAL_DOCK_PANE_ENTRIES = 64

/** One `session.tabs.setTabProps` dock patch: an upsert of `paneKey`, a
 *  removal of `remove`, or both — `undefined` fields mean "leave unchanged". */
export type TerminalDockPropsPatch = {
  paneKey?: string
  docked?: boolean
  gutterRows?: number
  userUndocked?: boolean
  remove?: readonly string[]
}

// Why: an unverified paneKey (syntactically valid but never bound to a host
// PTY for this tab) must not be able to evict a verified live pane's entry —
// evict unverified keys first, oldest first, and only reach into the verified
// set when unverified keys alone can't cover the overflow.
export function selectTerminalDockEvictionKeys(
  existingKeys: readonly string[],
  overflow: number,
  livePaneKeys: ReadonlySet<string> | undefined
): Set<string> {
  if (!livePaneKeys) {
    return new Set(existingKeys.slice(0, overflow))
  }
  const unverified = existingKeys.filter((key) => !livePaneKeys.has(key))
  if (unverified.length >= overflow) {
    return new Set(unverified.slice(0, overflow))
  }
  const verified = existingKeys.filter((key) => livePaneKeys.has(key))
  return new Set([...unverified, ...verified.slice(0, overflow - unverified.length)])
}

/** Upserts one pane's dock state into a per-pane record without touching any
 *  other pane's entry — the RPC patch is single-pane so other clients'
 *  concurrent updates to different panes on the same tab must survive.
 *  `livePaneKeys`, when given, is the set of paneKeys the host has verified
 *  (a live or previously-live PTY binding for this tab) — eviction at the cap
 *  prefers unverified keys so an unverified flood can't displace it. */
export function mergeTerminalDockByPaneKey(
  existing: Record<string, TerminalDockPaneState> | undefined,
  patch: { paneKey: string; docked?: boolean; gutterRows?: number; userUndocked?: boolean },
  livePaneKeys?: ReadonlySet<string>
): Record<string, TerminalDockPaneState> {
  const current = existing?.[patch.paneKey]
  const nextUserUndocked = patch.userUndocked ?? current?.userUndocked
  const nextEntry: TerminalDockPaneState = {
    docked: patch.docked ?? current?.docked ?? false,
    gutterRows: patch.gutterRows ?? current?.gutterRows ?? DEFAULT_GUTTER_ROWS,
    ...(nextUserUndocked !== undefined ? { userUndocked: nextUserUndocked } : {})
  }
  const existingKeys = existing ? Object.keys(existing) : []
  // Why: only a brand-new key can grow the record, so eviction is scoped to
  // that case — an update to an already-tracked pane never evicts anything.
  const overflow =
    current === undefined ? existingKeys.length + 1 - MAX_TERMINAL_DOCK_PANE_ENTRIES : 0
  const evicted =
    overflow > 0 ? selectTerminalDockEvictionKeys(existingKeys, overflow, livePaneKeys) : null
  const result: Record<string, TerminalDockPaneState> = {}
  for (const key of existingKeys) {
    if (!evicted?.has(key)) {
      result[key] = existing![key]!
    }
  }
  result[patch.paneKey] = nextEntry
  return result
}

/** Drops named keys from a per-pane dock record; a key that isn't present is a
 *  no-op. Returns the same reference when nothing matched, so callers can
 *  detect "no change" without a deep comparison. */
export function removeTerminalDockPaneKeys(
  existing: Record<string, TerminalDockPaneState> | undefined,
  paneKeys: readonly string[]
): Record<string, TerminalDockPaneState> | undefined {
  if (!existing || paneKeys.length === 0) {
    return existing
  }
  const toRemove = new Set(paneKeys)
  if (!Object.keys(existing).some((key) => toRemove.has(key))) {
    return existing
  }
  const result: Record<string, TerminalDockPaneState> = {}
  for (const [key, value] of Object.entries(existing)) {
    if (!toRemove.has(key)) {
      result[key] = value
    }
  }
  return result
}

// Removal runs before the upsert so a patch that both prunes and sets a pane
// on the same call frees its own capacity instead of tripping the cap above.
export function applyTerminalDockByPaneKeyPatch(
  existing: Record<string, TerminalDockPaneState> | undefined,
  patch: TerminalDockPropsPatch,
  livePaneKeys?: ReadonlySet<string>
): Record<string, TerminalDockPaneState> | undefined {
  const pruned = patch.remove?.length
    ? removeTerminalDockPaneKeys(existing, patch.remove)
    : existing
  if (patch.paneKey === undefined) {
    return pruned
  }
  return mergeTerminalDockByPaneKey(
    pruned,
    {
      paneKey: patch.paneKey,
      docked: patch.docked,
      gutterRows: patch.gutterRows,
      userUndocked: patch.userUndocked
    },
    livePaneKeys
  )
}

export function terminalDockPatchFragment(
  existing: Record<string, TerminalDockPaneState> | undefined,
  patch: TerminalDockPropsPatch | undefined,
  livePaneKeys?: ReadonlySet<string>
): { terminalDockByPaneKey?: Record<string, TerminalDockPaneState> } {
  if (!patch) {
    return {}
  }
  const next = applyTerminalDockByPaneKeyPatch(existing, patch, livePaneKeys)
  return next !== undefined ? { terminalDockByPaneKey: next } : {}
}
