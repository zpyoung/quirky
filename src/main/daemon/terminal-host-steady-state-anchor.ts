import { isShellProcess } from '../../shared/agent-detection'
import { recognizeAgentProcess } from '../../shared/agent-process-recognition'
import {
  getCommandTokenPathBasename,
  getFirstCommandToken
} from '../../shared/command-token-scanner'
import type { RemoteForegroundEvidence } from '../../shared/foreground-process-evidence'
import { getProcessTableIndex } from '../../shared/process-table-index'
import type { ProcessTableRow } from '../../shared/process-table-snapshot'
import { buildPaneProcessFingerprint } from '../providers/posix-pane-foreground-fingerprint'
import type { Session } from './session'

/**
 * What the last FULL capture proved about a pane: a recognized agent name (null for a shell
 * alone in its pane), the pane subtree fingerprint at that moment, and node-pty's raw
 * foreground name at that moment. A later cheap tick may re-serve `agentName` only while both
 * of the latter still match.
 */
export type SteadyStateAnchor = {
  agentName: string | null
  fingerprint: string
  rawFallback: string | null
}

// Weakly keyed: an anchor dies with its Session, and a recycled pid under a new Session can
// never inherit one. Retired sessions fail `isAlive` before any read gets here regardless.
const anchors = new WeakMap<Session, SteadyStateAnchor>()

export function getSteadyStateAnchor(session: Session): SteadyStateAnchor | null {
  return anchors.get(session) ?? null
}

export function clearSteadyStateAnchor(session: Session): void {
  anchors.delete(session)
}

function commandName(row: ProcessTableRow): string {
  return getCommandTokenPathBasename(getFirstCommandToken(row.command)).replace(/^-/, '')
}

/**
 * Whether the pane's shell is alone in it and owns the terminal. The fingerprint then sees any
 * process that appears under it, so a started command or agent escalates to the full capture.
 */
function isShellAloneInPane(session: Session, rows: readonly ProcessTableRow[]): boolean {
  const raw = session.getForegroundProcess({ rawFallback: true })
  const root = getProcessTableIndex(rows).byPid.get(session.pid)
  return (
    raw !== null &&
    isShellProcess(raw) &&
    root !== undefined &&
    isShellProcess(commandName(root)) &&
    root.pgid !== undefined &&
    root.tpgid === root.pgid &&
    !rows.some((row) => row.ppid === root.pid) &&
    !/[TZ]/.test(root.stat[0] ?? '')
  )
}

/**
 * Record (or drop) the anchor after a full capture. A `live` verdict naming a recognized agent
 * establishes one, and so does a shell proven alone in its pane: the cheap tier is licensed by
 * proven identity, never by a fallback name or an unverifiable read.
 */
export async function rememberSteadyStateAnchor(
  session: Session,
  evidence: RemoteForegroundEvidence,
  rows: readonly ProcessTableRow[]
): Promise<void> {
  const agentName =
    evidence.verdict === 'live' && recognizeAgentProcess(evidence.processName)
      ? (evidence.processName ?? null)
      : null
  const idleShell =
    agentName === null && evidence.verdict === 'live' && isShellAloneInPane(session, rows)
  if (agentName === null && !idleShell) {
    anchors.delete(session)
    return
  }
  let fingerprint: string | null
  try {
    fingerprint = await buildPaneProcessFingerprint(rows, session.pid)
  } catch {
    fingerprint = null
  }
  if (fingerprint === null) {
    anchors.delete(session)
    return
  }
  anchors.set(session, {
    agentName,
    fingerprint,
    rawFallback: session.getForegroundProcess({ rawFallback: true })
  })
}
