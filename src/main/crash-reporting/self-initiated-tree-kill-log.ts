import type { CrashReportDetailValue } from '../../shared/crash-reporting'
import type { ProcessTreeKillScope } from '@quirky/process-host/process-tree-kill-gate'
import { recordCoalescedDurableCrashBreadcrumb } from './durable-crash-breadcrumb'

/**
 * Records the process-group kills Quirky itself issues, so a later `render-process-gone` can say
 * whether we were force-killing something at the time.
 *
 * The ring is per-process and its only reader is `process-gone-recorder` in Electron main, so a
 * count covers kills issued from main and nothing else. A group holds only what Quirky put in it,
 * so none of these can take a Chromium process with it. Absence is evidence, not proof.
 */

export type SelfInitiatedTreeKill = {
  pid: number
  site: string
  scope: ProcessTreeKillScope
  at: number
}

// Why 32 and not the sibling ring's 16: a window close tears down every session at once,
// a burst of 30+ group kills (see the eviction note below).
const MAX_TRACKED_SELF_KILLS = 32

// Why asymmetric: a kill older than this cannot plausibly explain the death,
// while the forward edge mirrors SIBLING_DEATH_LOOKAHEAD_MS — a kill issued just
// after the renderer died is at least as likely to be teardown reacting to it.
export const SELF_TREE_KILL_LOOKBACK_MS = 5_000
export const SELF_TREE_KILL_LOOKAHEAD_MS = 250

// Why this long: group kills are routine teardown (three process groups per terminal close), and
// uncoalesced they evict the whole 30-slot breadcrumb ring.
const GROUP_KILL_COALESCE_MS = 60_000

// Same truncation rule as MAX_SIBLING_DEATHS_DETAIL_LENGTH: drop whole entries
// rather than let sanitizeCrashReportDetails cut the list mid-token.
const MAX_SELF_TREE_KILLS_DETAIL_LENGTH = 200

let selfInitiatedKills: SelfInitiatedTreeKill[] = []

export function recordSelfInitiatedTreeKill({
  pid,
  site,
  scope,
  at = Date.now()
}: {
  pid: number
  site: string
  scope: ProcessTreeKillScope
  at?: number
}): void {
  if (!Number.isInteger(pid) || pid <= 0) {
    return
  }
  selfInitiatedKills.push({ pid, site, scope, at })
  while (selfInitiatedKills.length > MAX_TRACKED_SELF_KILLS) {
    selfInitiatedKills.shift()
  }
  // Durable so it survives into the diagnostic bundle even when the kill takes
  // the reporting renderer with it; coalesced because the crash detail above is
  // the primary record and a teardown burst must not cost 30 ring slots plus a
  // forced disk flush each. The retained ring crumb carries the newest pid, but
  // the span trail emits only the first of a coalesced burst — read
  // `selfInitiatedKills` for the rest.
  recordCoalescedDurableCrashBreadcrumb({
    name: 'self_tree_kill',
    data: { pid, site, scope },
    coalesceKey: `${scope}\u0000${site}`,
    minIntervalMs: GROUP_KILL_COALESCE_MS
  })
}

export function findSelfInitiatedTreeKills(at: number): SelfInitiatedTreeKill[] {
  return selfInitiatedKills.filter((kill) => {
    const offsetMs = kill.at - at
    return offsetMs >= -SELF_TREE_KILL_LOOKBACK_MS && offsetMs <= SELF_TREE_KILL_LOOKAHEAD_MS
  })
}

// Why not `site:pid@offset`: sanitizeCrashReportString reads `word:word@` as a
// credential URL and redacts the whole token. Mirror describeChildDeath instead.
function describeSelfInitiatedTreeKill(kill: SelfInitiatedTreeKill, goneAt: number): string {
  const offsetMs = kill.at - goneAt
  return `${kill.scope}/${kill.site}/pid${kill.pid} ${offsetMs >= 0 ? '+' : ''}${offsetMs}ms`
}

/** Kills Quirky issued near `goneAt`, nearest first. Empty when no instrumented kill ran. */
export function selfInitiatedTreeKillDetails(
  goneAt: number
): Record<string, CrashReportDetailValue> {
  const kills = findSelfInitiatedTreeKills(goneAt)
  if (kills.length === 0) {
    return {}
  }
  const described = [...kills]
    .sort((a, b) => Math.abs(a.at - goneAt) - Math.abs(b.at - goneAt))
    .map((kill) => describeSelfInitiatedTreeKill(kill, goneAt))
  const kept: string[] = []
  for (const entry of described) {
    if (kept.length > 0 && [...kept, entry].join(', ').length > MAX_SELF_TREE_KILLS_DETAIL_LENGTH) {
      break
    }
    kept.push(entry.slice(0, MAX_SELF_TREE_KILLS_DETAIL_LENGTH))
  }
  const dropped = described.length - kept.length
  return {
    selfInitiatedGroupKillCount: kills.length,
    selfInitiatedKills: dropped > 0 ? `${kept.join(', ')} (+${dropped} more)` : kept.join(', ')
  }
}

export function resetSelfInitiatedTreeKillLogForTest(): void {
  selfInitiatedKills = []
}
