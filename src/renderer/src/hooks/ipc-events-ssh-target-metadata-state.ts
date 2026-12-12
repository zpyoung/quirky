import type { SshTargetSummary } from '../../../shared/ssh-types'
import { sanitizeSshTargetGeneration } from '../../../shared/ssh-target-generation'

export type SshTargetMetadataState = {
  sshTargetLabels: Map<string, string>
  sshTargetGenerations: Map<string, number>
  sshTargetsHydrated: boolean
  removedSshTargetLabels: Map<string, string>
}

export function createSshTargetMetadataState(): SshTargetMetadataState {
  return {
    sshTargetLabels: new Map(),
    sshTargetGenerations: new Map(),
    sshTargetsHydrated: false,
    removedSshTargetLabels: new Map()
  }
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

/** Mirrors the ssh slice's setRemovedSshTargetLabels: the record replaces the whole map. */
export function applyRemovedSshTargetLabels(
  state: SshTargetMetadataState,
  labels: Record<string, string>
): void {
  state.removedSshTargetLabels = new Map(Object.entries(labels))
}
