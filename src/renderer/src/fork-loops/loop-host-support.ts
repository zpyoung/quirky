import { translate } from '@/i18n/i18n'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/resolve-owner'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { useAppStore } from '@/store'
import {
  LOOPS_HANDOFF_RUNTIME_CAPABILITY,
  LOOPS_REFEREE_RUNTIME_CAPABILITY,
  LOOPS_RUNTIME_CAPABILITY
} from '../../../shared/fork-loops/capability'

function unsupportedHost(): Error {
  return new Error(translate('appRail.loops.unsupportedHost', 'This host does not report loops.'))
}

/** The paired server that runs a workspace's loops, or null when this app does. */
export function loopHostEnvironmentId(worktreeId: string): string | null {
  const owner = runtimeEnvironmentIdForWorkspaceOwner(useAppStore.getState(), {
    workspaceId: worktreeId
  })
  if (owner.kind === 'ambiguous') {
    throw unsupportedHost()
  }
  return owner.environmentId
}

export async function requireLoopsHost(environmentId: string): Promise<void> {
  if (!(await runtimeEnvironmentSupportsCapability(environmentId, LOOPS_RUNTIME_CAPABILITY))) {
    throw unsupportedHost()
  }
}

/** Refuses with a reason a person can act on; an older host would only call the key invalid. */
export async function requireHandoffHost(environmentId: string): Promise<void> {
  if (
    !(await runtimeEnvironmentSupportsCapability(environmentId, LOOPS_HANDOFF_RUNTIME_CAPABILITY))
  ) {
    throw new Error(
      translate(
        'fork.loops.handoff.unsupportedHost',
        'This host is too old to choose what new iterations inherit. Update Quirky there, or follow the session setting.'
      )
    )
  }
}

export async function requireRefereeHost(environmentId: string): Promise<void> {
  if (
    !(await runtimeEnvironmentSupportsCapability(environmentId, LOOPS_REFEREE_RUNTIME_CAPABILITY))
  ) {
    throw new Error(
      translate(
        'fork.loops.referee.unsupportedHost',
        'This host is too old to give progress advice. Update Quirky there, or use only the loop’s limits.'
      )
    )
  }
}
