import { createHash } from 'node:crypto'
import {
  avatarVisibleRules,
  type AvatarVisibleRule,
  type WorkstreamStandingRules
} from '../../shared/avatar/avatar-visible-rules'
import type { AvatarRulesResult } from '../../shared/rpc-contract/avatar-params'
import type { RuntimeConstructionServices } from '../runtime/construction/runtime-construction-services'
import type { AvatarRuleStore } from './avatar-rule-store'

export type WorkstreamRuleReader = {
  list(params: Record<string, unknown>): Promise<{ id: string }[]>
  get(id: string): {
    workstream: {
      rules?: {
        id: string
        text: string
        createdBy: string
        createdAt: string
        removedAt: string | null
      }[]
    }
  }
}

export type AvatarRuleReadDeps = {
  rules: Pick<AvatarRuleStore, 'listLive'>
  /** Null where this host has no native workstreams. */
  workstreams: () => WorkstreamRuleReader | null
}

/** Native workstreams moved to plugins/workstreams; returns empty unless a test reader is supplied. */
export async function readWorkstreamStandingRules(
  service: WorkstreamRuleReader | null
): Promise<WorkstreamStandingRules> {
  if (service === null) {
    return []
  }
  const summaries = await service.list({})
  return summaries.flatMap((summary) => {
    try {
      const rules = (service.get(summary.id).workstream.rules ?? []).filter(
        (rule) => rule.removedAt === null
      )
      return rules.length === 0 ? [] : [{ workstreamId: summary.id, rules }]
    } catch {
      return []
    }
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

/** `readAvatarRules` for this runtime. */
export function readRuntimeAvatarRules(
  _runtime: RuntimeConstructionServices,
  rules: Pick<AvatarRuleStore, 'listLive'>
): Promise<Required<AvatarRulesResult>> {
  return readAvatarRules({
    rules,
    workstreams: () => null
  })
}

/** A fingerprint of what the avatar is shown, so a session can tell when its rules went stale. */
export function avatarRulesRevision(rules: readonly AvatarVisibleRule[]): string {
  return createHash('sha256').update(JSON.stringify(rules)).digest('hex').slice(0, 16)
}
