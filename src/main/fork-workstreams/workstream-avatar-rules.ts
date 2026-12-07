import {
  rulesGuidingLiaison,
  type LiaisonAvatarRule,
  type WorkstreamAvatarRules
} from '../../shared/avatar/avatar-rules'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'

export type WorkstreamAvatarRuleSource = (workstream: Workstream) => WorkstreamAvatarRules

let installed: WorkstreamAvatarRuleSource | null = null

/** Installed where the avatar lives; a host with none leaves it unset, so its liaisons see no avatar rules. */
export function setWorkstreamAvatarRuleSource(source: WorkstreamAvatarRuleSource | null): void {
  installed = source
}

/** The avatar's live rules with the workstream's rule context, or null when this host has no avatar or the read fails. */
export function workstreamAvatarRules(workstream: Workstream): WorkstreamAvatarRules | null {
  try {
    return installed?.(workstream) ?? null
  } catch (error) {
    console.warn('[workstreams] could not read the avatar rules', workstream.id, error)
    return null
  }
}

/** The avatar rules this workstream's liaison may rely on, as it reads them. */
export function liaisonAvatarRules(workstream: Workstream): LiaisonAvatarRule[] {
  const source = workstreamAvatarRules(workstream)
  return source === null
    ? []
    : rulesGuidingLiaison(source).map(({ id, text, scope }) => ({ id, text, scope }))
}
