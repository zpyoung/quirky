import { createHash } from 'node:crypto'
import type { StandingRule } from '../../shared/fork-workstreams/workstream-decision-types'
import {
  avatarVisibleRules,
  type AvatarVisibleRule,
  type WorkstreamStandingRules
} from '../../shared/avatar/avatar-visible-rules'
import type { AvatarRulesResult } from '../../shared/rpc-contract/avatar-params'
import type { WorkstreamService } from '../fork-workstreams/workstream-service'
import type { RuntimeConstructionServices } from '../runtime/construction/runtime-construction-services'
import { requireWorkstreamService } from '../runtime/rpc/methods/fork-workstreams/workstreams'
import type { AvatarRuleStore } from './avatar-rule-store'

export type WorkstreamRuleReader = Pick<WorkstreamService, 'list' | 'get'>

export type AvatarRuleReadDeps = {
  rules: Pick<AvatarRuleStore, 'listLive'>
  /** Null where this host has no workstreams. */
  workstreams: () => WorkstreamRuleReader | null
}

/** The live standing rules of every open workstream on this host, skipping one that can't be read. */
export async function readWorkstreamStandingRules(
  service: WorkstreamRuleReader | null
): Promise<WorkstreamStandingRules> {
  if (service === null) {
    return []
  }
  const summaries = await service.list({})
  return summaries.flatMap((summary) => {
    let rules: StandingRule[]
    try {
      rules = (service.get(summary.id).workstream.rules ?? []).filter(
        (rule) => rule.removedAt === null
      )
    } catch {
      return []
    }
    return rules.length === 0 ? [] : [{ workstreamId: summary.id, rules }]
  })
}

/** The one rules read the Rules view, the CLI, the seed and the avatar's own read share. */
export async function readAvatarRules(
  deps: AvatarRuleReadDeps
): Promise<Required<AvatarRulesResult>> {
  const rules = deps.rules.listLive()
  const workstreamRules = await readWorkstreamStandingRules(deps.workstreams())
  return { rules, workstreamRules, visible: avatarVisibleRules(rules, workstreamRules) }
}

/** `readAvatarRules` over this runtime's workstreams, or none where it has no workstream service. */
export function readRuntimeAvatarRules(
  runtime: RuntimeConstructionServices,
  rules: Pick<AvatarRuleStore, 'listLive'>
): Promise<Required<AvatarRulesResult>> {
  return readAvatarRules({
    rules,
    workstreams: () => {
      try {
        return requireWorkstreamService(runtime)
      } catch {
        return null
      }
    }
  })
}

/** A fingerprint of what the avatar is shown, so a session can tell when its rules went stale. */
export function avatarRulesRevision(rules: readonly AvatarVisibleRule[]): string {
  return createHash('sha256').update(JSON.stringify(rules)).digest('hex').slice(0, 16)
}
