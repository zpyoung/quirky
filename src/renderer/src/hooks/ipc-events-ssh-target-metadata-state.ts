import type { SshTargetSummary } from '../../../shared/ssh-types'
import { sanitizeSshTargetGeneration } from '../../../shared/ssh-target-generation'

export type SshTargetMetadataState = {
  sshTargetLabels: Map<string, string>
  sshTargetGenerations: Map<string, number>
  sshTargetsHydrated: boolean
}

export function createSshTargetMetadataState(): SshTargetMetadataState {
  return { sshTargetLabels: new Map(), sshTargetGenerations: new Map(), sshTargetsHydrated: false }
}

/**
 * Applies a listed target set to `state` the way the ssh slice's setSshTargetsMetadata does: an
 * empty list is still a completed load, and a generation that is absent stays absent.
 */
export function applySshTargetsMetadata(
  state: SshTargetMetadataState,
  targets: SshTargetSummary[]
): void {
  state.sshTargetLabels = new Map(targets.map((target) => [target.id, target.label]))
  state.sshTargetGenerations = new Map(
    targets.flatMap((target) => {
      const generation = sanitizeSshTargetGeneration(target.generation)
      return generation === undefined ? [] : [[target.id, generation] as const]
    })
  )
  state.sshTargetsHydrated = true
}
