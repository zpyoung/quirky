import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { parseRemoteRuntimePtyId } from '../../../shared/remote-runtime-pty-id'
import { getCodexSelectionLaneKey } from '../../../shared/codex-selection-lane'
import { parseAppSshPtyId } from '../../../shared/ssh-pty-id'

/**
 * Lane keys for panes whose Codex credentials come from another machine.
 *
 * Why they need keys at all: a managed Codex account is scoped to one machine.
 * A relay environment keeps its own account roster, and an SSH connection has no
 * Quirky-managed selection whatsoever — the remote Codex reads that machine's own
 * credentials. Neither can be stranded by a local selection change, so they must
 * not share the local key.
 */
const RUNTIME_ENVIRONMENT_LANE_PREFIX = 'env:'
const SSH_CONNECTION_LANE_KEY = 'ssh-connection'
const UNATTRIBUTED_REMOTE_LANE_KEY = 'remote-runtime'

/**
 * True when the pane's shell runs on a machine other than this one.
 *
 * Why it takes only the id: a `remote:`/`ssh:` prefix is assigned at spawn and
 * is decisive on its own, so callers with no store access (the bind-driven
 * sweep) can skip these panes before spending a 15s RPC on them.
 */
export function isForeignMachineCodexPtyId(ptyId: string): boolean {
  return parseRemoteRuntimePtyId(ptyId) !== null || parseAppSshPtyId(ptyId) !== null
}

/** True for the lane an on-disk pane-account record can name. */
export function isLocalCodexSelectionLaneKey(laneKey: string): boolean {
  return laneKey === getCodexSelectionLaneKey()
}

/** Matches the panes a Codex account mutation could have re-pointed. */
export function getCodexAccountSwitchLaneMatcher(args: {
  /** Host whose roster the mutation wrote. */
  owner: RuntimeClientTarget
}): (laneKey: string) => boolean {
  const runtimeTarget = args.owner
  // Why: a server-owned mutation is RPC'd to that machine's roster and local
  // GlobalSettings are never touched, so local panes are exactly the ones the
  // switch cannot have affected.
  if (runtimeTarget.kind === 'environment') {
    const environmentLaneKey = `${RUNTIME_ENVIRONMENT_LANE_PREFIX}${runtimeTarget.environmentId}`
    return (laneKey) => laneKey === environmentLaneKey
  }

  return isLocalCodexSelectionLaneKey
}

export type CodexPaneSelectionLane = {
  /** The lane the caller must filter on. */
  laneKey: string
  /** Which answer won: main's spawn-time record, or the renderer's derivation from the PTY id. */
  source: 'recorded' | 'derived'
}

/** The lane a pane launched from, preferring the one main recorded at spawn. */
export function resolveCodexPaneSelectionLane(args: {
  ptyId: string
  /** The pane's `selectionKey` from the on-disk registry, when it has one. */
  recordedLaneKey?: string | null
}): CodexPaneSelectionLane {
  const recorded = args.recordedLaneKey?.trim()
  // Why the local-key check: the registry accepts any string it finds on disk,
  // and a lane key that matches no switch silently drops that pane's notice.
  // Why foreign ids still derive: their lane is settled by the id itself and no
  // record can exist for one, so a hit here would mean a recycled id.
  if (
    recorded &&
    isLocalCodexSelectionLaneKey(recorded) &&
    !isForeignMachineCodexPtyId(args.ptyId)
  ) {
    return { laneKey: recorded, source: 'recorded' }
  }
  return { laneKey: resolveCodexPaneSelectionLaneKey(args.ptyId), source: 'derived' }
}

/** The lane a live pane resolves its Codex account from, derived from its PTY id. */
export function resolveCodexPaneSelectionLaneKey(ptyId: string): string {
  const remoteParts = parseRemoteRuntimePtyId(ptyId)
  if (remoteParts !== null) {
    // Why: mirror inspectRuntimeTerminalProcess — an owner-less remote id reaches no server.
    const environmentId = remoteParts.environmentId?.trim()
    if (!environmentId) {
      return UNATTRIBUTED_REMOTE_LANE_KEY
    }
    return `${RUNTIME_ENVIRONMENT_LANE_PREFIX}${environmentId}`
  }
  if (parseAppSshPtyId(ptyId) !== null) {
    return SSH_CONNECTION_LANE_KEY
  }
  return getCodexSelectionLaneKey()
}
