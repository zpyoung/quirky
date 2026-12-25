import { translate } from '@/i18n/i18n'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/resolved-worktree-execution-host'
import { useAppStore } from '@/store'
import { parseExecutionHostId } from '../../../../shared/execution-host'
import { LOOPS_RACES_RUNTIME_CAPABILITY } from '../../../../shared/fork-loops/capability'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { useIsFolderWorkspace } from '../loop-config-fields'
import { raceRefusalMessage } from './race-refusal-text'

/**
 * Why no loop in this workspace can race, whatever its settings; null when nothing here says so.
 * The host still checks what only it can see.
 */
export function useRaceUnavailableReason(
  worktreeId: string,
  target: RuntimeClientTarget | null,
  capabilities: readonly string[] | null
): string | null {
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const hostName = useAppStore(
    (state) => state.runtimeEnvironments?.find(({ id }) => id === environmentId)?.name ?? null
  )
  const isOverSsh = useAppStore(
    (state) =>
      parseExecutionHostId(getResolvedExecutionHostIdForWorktree(state, worktreeId))?.kind === 'ssh'
  )
  const isFolderWorkspace = useIsFolderWorkspace(worktreeId)
  if (isOverSsh) {
    return raceRefusalMessage({ code: 'remote-host', detail: null })
  }
  if (isFolderWorkspace) {
    return raceRefusalMessage({ code: 'folder-workspace', detail: null })
  }
  if (capabilities === null) {
    return translate(
      'fork.loops.adaptive.unavailable.hostChecking',
      'Checking what this host supports.'
    )
  }
  if (capabilities.includes(LOOPS_RACES_RUNTIME_CAPABILITY)) {
    return null
  }
  if (environmentId === null) {
    return translate(
      'fork.loops.adaptive.races.notHere',
      'Not available yet. The loop works on one approach at a time.'
    )
  }
  return hostName === null
    ? translate(
        'fork.loops.adaptive.races.hostTooOld',
        'Update Quirky on this host to race approaches.'
      )
    : translate(
        'fork.loops.adaptive.races.namedHostTooOld',
        'Update Quirky on {{host}} to race approaches.',
        { host: hostName }
      )
}
