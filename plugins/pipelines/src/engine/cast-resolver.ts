import {
  resolveModelFamily,
  resolveTierCandidates,
  type TierOverrides
} from '../domain/model-families'
import type { CastSelector, ModelFamily, StageCast } from '../domain/pipeline-schema'
import type { CastOverride, StageSessionRole } from './run-state'

export type EnabledAgentDescriptor = {
  agent: string
  defaultModel?: string | null
  isStructuredNativeChat: boolean
}

export type SkillAvailabilityLookup = {
  existsOnHost: boolean
  forAgent: (agent: string) => { canLoad: boolean; reason?: string }
}

export type CastAttemptNote = {
  selector: CastSelector
  agent?: string
  reason: string
}

export type CastResolutionResult =
  | {
      ok: true
      agent: string
      model: string | null
      effort: string | null
      family: ModelFamily
      surface: 'chat' | 'terminal'
      reason: string
    }
  | { ok: false; kind: 'missing-skill'; skill: string }
  | { ok: false; kind: 'no-agent-fits'; tried: CastAttemptNote[] }

export function resolveStageCast(input: {
  cast: StageCast | null
  defaultWorkerAgent?: string | null
  override: CastOverride | null
  role: StageSessionRole
  stageSkill: string | null
  allowPromptOnly: boolean
  isRemoteMember: boolean
  authorFamilies: readonly ModelFamily[]
  enabledAgents: readonly EnabledAgentDescriptor[]
  tierOverrides?: TierOverrides
  skillAvailability?: SkillAvailabilityLookup | null
}): CastResolutionResult {
  const needsSkill = input.stageSkill !== null && !input.allowPromptOnly
  if (needsSkill && input.stageSkill !== null && !input.skillAvailability?.existsOnHost) {
    return { ok: false, kind: 'missing-skill', skill: input.stageSkill }
  }

  const enabledByAgent = new Map<string, EnabledAgentDescriptor>()
  const enabledAgentIds: string[] = []
  for (const descriptor of input.enabledAgents) {
    if (!enabledByAgent.has(descriptor.agent)) {
      enabledByAgent.set(descriptor.agent, descriptor)
      enabledAgentIds.push(descriptor.agent)
    }
  }

  const relaxFamily = input.override?.selector.kind === 'relax'
  const baseSelectors: CastSelector[] = input.cast
    ? [input.cast.primary, ...input.cast.fallbacks]
    : [
        input.defaultWorkerAgent
          ? { kind: 'agent', agent: input.defaultWorkerAgent }
          : { kind: 'rule', rule: 'any' }
      ]
  const selectors: CastSelector[] =
    input.override && input.override.selector.kind !== 'relax'
      ? [input.override.selector, ...baseSelectors]
      : baseSelectors

  const tried: CastAttemptNote[] = []
  const hasUnknownAuthor = input.authorFamilies.includes('unknown')

  const tryCandidate = (
    selector: CastSelector,
    agent: string,
    model: string | null,
    effort: string | null,
    reason: string,
    enforceDifferentFamily: boolean
  ): Extract<CastResolutionResult, { ok: true }> | null => {
    const descriptor = enabledByAgent.get(agent)
    if (!descriptor) {
      tried.push({ selector, agent, reason: `agent ${agent} is not enabled` })
      return null
    }
    if (input.role === 'check' && !input.isRemoteMember && !descriptor.isStructuredNativeChat) {
      tried.push({ selector, agent, reason: `local check requires structured chat agent` })
      return null
    }
    if (needsSkill && input.stageSkill !== null) {
      const support = input.skillAvailability?.forAgent(agent)
      if (!support?.canLoad) {
        tried.push({
          selector,
          agent,
          reason: support?.reason ?? `agent ${agent} cannot load skill ${input.stageSkill}`
        })
        return null
      }
    }
    const family = resolveModelFamily(agent, model, descriptor.defaultModel)
    if (enforceDifferentFamily) {
      if (hasUnknownAuthor) {
        tried.push({ selector, agent, reason: 'author model family is unknown' })
        return null
      }
      if (family === 'unknown') {
        tried.push({ selector, agent, reason: `model family for ${agent} is unknown` })
        return null
      }
      if (input.authorFamilies.includes(family)) {
        tried.push({ selector, agent, reason: `model family ${family} matches an author` })
        return null
      }
    }
    return {
      ok: true,
      agent,
      model: model ?? descriptor.defaultModel ?? null,
      effort,
      family,
      surface: descriptor.isStructuredNativeChat ? 'chat' : 'terminal',
      reason
    }
  }

  for (const selector of selectors) {
    if (selector.kind === 'agent') {
      const hit = tryCandidate(
        selector,
        selector.agent,
        selector.model ?? null,
        selector.effort ?? null,
        `explicit agent ${selector.agent}`,
        false
      )
      if (hit) {
        return hit
      }
      continue
    }

    if (selector.rule === 'different-family') {
      const enforce = !relaxFamily
      for (const descriptor of input.enabledAgents) {
        const hit = tryCandidate(
          selector,
          descriptor.agent,
          descriptor.defaultModel ?? null,
          null,
          enforce
            ? `different-family rule (${descriptor.agent})`
            : `relaxed family rule (${descriptor.agent})`,
          enforce
        )
        if (hit) {
          return hit
        }
      }
      continue
    }

    if (selector.rule === 'cheap-tier' || selector.rule === 'strong-tier') {
      const tier = selector.rule === 'cheap-tier' ? 'cheap' : 'strong'
      const candidates = resolveTierCandidates(tier, enabledAgentIds, input.tierOverrides)
      for (const candidate of candidates) {
        const hit = tryCandidate(
          selector,
          candidate.agent,
          candidate.model ?? null,
          candidate.effort ?? null,
          `${selector.rule} (${candidate.agent})`,
          false
        )
        if (hit) {
          return hit
        }
      }
      continue
    }

    for (const descriptor of input.enabledAgents) {
      const hit = tryCandidate(
        selector,
        descriptor.agent,
        descriptor.defaultModel ?? null,
        null,
        `any enabled agent (${descriptor.agent})`,
        false
      )
      if (hit) {
        return hit
      }
    }
  }

  return { ok: false, kind: 'no-agent-fits', tried }
}
