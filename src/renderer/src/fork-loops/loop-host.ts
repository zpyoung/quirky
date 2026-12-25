import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/resolve-owner'
import type { WorktreeOperationRouteState } from '@/lib/worktree-operation-route'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import {
  isRuntimeHostContactRevokedVerdict,
  runtimeHostContactForEntry
} from '../../../shared/runtime-host-contact'
import { LOOPS_RUNTIME_CAPABILITY } from '../../../shared/fork-loops/capability'

/** Why a loop's actions are off. */
export type LoopActionBlock =
  | 'host-lost'
  | 'host-unconfirmed'
  | 'host-too-old'
  | 'owner-ambiguous'
  | 'ssh-unsupported'

/** `revoked` is the only answer that withdraws what the host said before. */
export type LoopHostContact = 'live' | 'lost' | 'too-old' | 'revoked'

/** The host a displayed loop runs on, and whether actions can be sent there now. */
export type LoopHost = {
  /** Null when no single host can be named, so nothing may be sent anywhere. */
  target: RuntimeClientTarget | null
  blocked: LoopActionBlock | null
  /** When a paired host last reported its loops; null for this app, which pushes every change. */
  updatedAt: number | null
}

export const LOCAL_LOOP_HOST: LoopHost = {
  target: { kind: 'local' },
  blocked: null,
  updatedAt: null
}

export function loopHostContact(
  entry: Parameters<typeof runtimeHostContactForEntry>[0]
): LoopHostContact {
  const contact = runtimeHostContactForEntry(entry)
  if (isRuntimeHostContactRevokedVerdict(contact)) {
    return 'revoked'
  }
  if (contact.verdict !== 'live') {
    return 'lost'
  }
  return contact.status.capabilities?.includes(LOOPS_RUNTIME_CAPABILITY) ? 'live' : 'too-old'
}

/** Why nothing may be sent to a host in this state; null while it can answer. */
export function loopContactBlock(contact: LoopHostContact): LoopActionBlock | null {
  switch (contact) {
    case 'live':
      return null
    case 'too-old':
      return 'host-too-old'
    case 'lost':
    case 'revoked':
      return 'host-lost'
  }
}

/** The paired host that owns a workspace, `null` for this app, `undefined` when hosts contest it. */
export function loopOwnerEnvironmentId(
  state: WorktreeOperationRouteState,
  workspaceId: string
): string | null | undefined {
  const owner = runtimeEnvironmentIdForWorkspaceOwner(state, { workspaceId })
  return owner.kind === 'resolved' ? owner.environmentId : undefined
}

export function loopActionBlockText(block: LoopActionBlock): string {
  switch (block) {
    case 'host-lost':
      return translate(
        'fork.loops.host.lost',
        "Quirky can't reach this host. Actions return when it reconnects."
      )
    case 'host-unconfirmed':
      return translate(
        'fork.loops.host.unconfirmed',
        "Waiting for this host to confirm the loop's current state. Actions return when it answers."
      )
    case 'host-too-old':
      return translate(
        'fork.loops.host.tooOld',
        "This host's Quirky version doesn't support this action. Update Quirky on the host."
      )
    case 'owner-ambiguous':
      return translate(
        'fork.loops.host.ambiguous',
        "More than one host has this workspace, so Quirky can't tell which one runs the loop. Open the workspace from the host you want."
      )
    case 'ssh-unsupported':
      return translate(
        'fork.loops.host.sshUnsupported',
        "Loops can't run in this workspace because Quirky isn't running on its SSH host."
      )
  }
}
