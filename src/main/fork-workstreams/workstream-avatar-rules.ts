import {
  rulesGuidingLiaison,
  type LiaisonAvatarRule,
  type WorkstreamAvatarRules
} from '../../shared/avatar/avatar-rules'
import type { AvatarRule } from '../../shared/avatar/avatar-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'

export type WorkstreamAvatarRuleSource = (workstream: Workstream) => WorkstreamAvatarRules
type PairedWorkstreamAvatarRuleSource = (
  workstreamId: string,
  precedentId?: string
) => Promise<readonly AvatarRule[]>

let installed: WorkstreamAvatarRuleSource | null = null
let paired: PairedWorkstreamAvatarRuleSource | null = null

/** The local avatar is authoritative on the host where it runs. */
export function setWorkstreamAvatarRuleSource(source: WorkstreamAvatarRuleSource | null): void {
  installed = source
}

export function setPairedWorkstreamAvatarRuleSource(
  source: PairedWorkstreamAvatarRuleSource | null
): void {
  paired = source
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

export async function pairedWorkstreamAvatarRules(
  workstream: Workstream,
  precedentId?: string
): Promise<WorkstreamAvatarRules | null> {
  if (
    installed !== null ||
    paired === null ||
    workstream.archivedAt !== null ||
    (precedentId !== undefined && !precedentId.startsWith('arule_'))
  ) {
    return null
  }
  const rules = await paired(workstream.id, precedentId)
  return rules.length === 0
    ? null
    : {
        rules,
        context: { workstreamId: workstream.id, repoId: null, projectId: null }
      }
}

/** The avatar rules this workstream's liaison may rely on, as it reads them. */
export async function liaisonAvatarRules(workstream: Workstream): Promise<LiaisonAvatarRule[]> {
  const source =
    workstreamAvatarRules(workstream) ?? (await pairedWorkstreamAvatarRules(workstream))
  return source === null
    ? []
    : rulesGuidingLiaison(source).map(({ id, text, scope }) => ({ id, text, scope }))
}
