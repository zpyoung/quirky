import type { AvatarTarget } from '../../shared/avatar/avatar-types'
import { avatarCheckFacts } from './avatar-check-facts'
import type { AvatarGateResult } from './avatar-gate-contract'
import { OPEN_ITEM_STATES } from './avatar-gate-rpc-plan'
import type { AvatarGateDeps, CallFrame } from './avatar-gate-services'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

/** Records a checkable read's facts taken from its result; undefined when the read carries none. */
export function recordGateCheck(
  deps: AvatarGateDeps,
  frame: CallFrame,
  verbName: string,
  target: AvatarTarget | null,
  result: unknown
): string | undefined {
  const facts = avatarCheckFacts(verbName, result)
  if (facts === null) {
    return undefined
  }
  const check = deps.stores.checks.record({
    sessionId: frame.sessionId,
    turnId: frame.turn?.turnId ?? '',
    verb: verbName,
    target,
    facts
  })
  return check.id
}

/**
 * `needsYou.list`: this host's open items from its own inbox store, the same rows the Needs you
 * ledger snapshots, scoped to items this host owns. In-host only, so it never crosses a socket
 * or borrows your credentials to read them.
 */
export function runNeedsYouList(deps: AvatarGateDeps, frame: CallFrame): AvatarGateResult {
  const result = {
    items: deps.stores.inbox
      .listByState(OPEN_ITEM_STATES)
      .filter((item) => item.hostId === AVATAR_LOCAL_HOST_ID)
      .map((item) => ({
        id: item.id,
        kind: item.kind,
        hostId: item.hostId,
        state: item.state,
        informational: item.informational,
        workspace: {
          worktreeId: item.origin?.worktreeId ?? item.source.worktreeId ?? null,
          workstreamId: item.origin?.workstreamId ?? item.source.workstreamId ?? null,
          label: item.origin?.workspaceLabel ?? null,
          kind: item.origin?.workspaceKind ?? null
        },
        source: item.source
      }))
  }
  const checkId = recordGateCheck(deps, frame, frame.verb.name, null, result)
  return checkId === undefined ? { result } : { result, checkId }
}
