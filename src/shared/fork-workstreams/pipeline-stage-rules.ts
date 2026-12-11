import { globToRegExp } from '../fork-loops/loop-progress'
import type { GlobalSettings } from '../global-settings-types'
import { sha256 } from '../sha256'
import type { TuiAgent } from '../tui-agent'
import { resolveModelFamily, resolveTierCandidates } from './pipeline-model-families'
import type { DecisionFloor, DecisionOption } from './workstream-decision-types'
import type {
  CastOverride,
  CastSelector,
  ModelFamily,
  PipelineRun,
  PipelineStage,
  StageCast,
  StageDecisionMeta,
  StageRunState,
  StageSessionRole,
  StageSkipCondition
} from './workstream-pipeline-types'

export function isInteractiveBrainstormStage(stage: PipelineStage): boolean {
  return (
    stage.interactive && (stage.skill === 'brainstorming' || stage.skill === 'quirk:brainstorming')
  )
}

export type SkipConditionFacts = {
  diffLines: number | null
  changedFiles: readonly string[] | null
  hasFolderOnly: boolean
  hasAnyFolder: boolean
  shellExitCode?: number | null
}

export function evaluateSkipConditionResult(
  condition: StageSkipCondition,
  facts: SkipConditionFacts
): { met: boolean; reason: string } {
  switch (condition.kind) {
    case 'diff-lines-lt': {
      if (facts.hasFolderOnly || facts.diffLines === null) {
        return { met: false, reason: 'diff line count unavailable' }
      }
      if (facts.diffLines < condition.lines) {
        return {
          met: true,
          reason: `diff under ${condition.lines} lines (${facts.diffLines})`
        }
      }
      return {
        met: false,
        reason: `diff is ${facts.diffLines} lines (threshold < ${condition.lines})`
      }
    }
    case 'changed-files-match': {
      if (!facts.changedFiles || facts.changedFiles.length === 0) {
        return { met: false, reason: 'no changed files to match' }
      }
      const matcher = globToRegExp(condition.glob)
      const allMatch = facts.changedFiles.every((file) =>
        matcher.test(file.replaceAll('\\', '/').replace(/^(\.\/)+/, ''))
      )
      return allMatch
        ? { met: true, reason: `changed files match ${condition.glob}` }
        : { met: false, reason: `not all changed files match ${condition.glob}` }
    }
    case 'workspace-kind': {
      const isFolder = facts.hasFolderOnly || facts.hasAnyFolder
      return isFolder
        ? { met: true, reason: 'workspace uses folder members' }
        : { met: false, reason: 'workspace has only git members' }
    }
    case 'shell': {
      const exitCode = facts.shellExitCode ?? null
      return exitCode === 0
        ? { met: true, reason: 'skip shell command exited 0' }
        : { met: false, reason: `skip shell command exited ${exitCode ?? 'unknown'}` }
    }
  }
}

export type EnabledAgentDescriptor = {
  agent: TuiAgent
  defaultModel?: string | null
  isStructuredNativeChat: boolean
}

export type AgentSkillSupport = {
  canLoad: boolean
  reason?: string
}

export type SkillAvailabilityLookup = {
  existsOnHost: boolean
  forAgent: (agent: TuiAgent) => AgentSkillSupport
}

export type CastAttemptNote = {
  selector: CastSelector
  agent?: string
  reason: string
}

export type CastResolutionInput = {
  cast: StageCast | null
  defaultWorkerAgent?: TuiAgent | null
  override: CastOverride | null
  role: StageSessionRole
  stageSkill: string | null
  allowPromptOnly: boolean
  isRemoteMember: boolean
  authorFamilies: readonly ModelFamily[]
  enabledAgents: readonly EnabledAgentDescriptor[]
  tierOverrides?: GlobalSettings['pipelineTierOverrides']
  skillAvailability?: SkillAvailabilityLookup | null
}

export type CastResolutionResult =
  | {
      ok: true
      agent: TuiAgent
      model: string | null
      effort: string | null
      family: ModelFamily
      surface: 'chat' | 'terminal'
      reason: string
    }
  | { ok: false; kind: 'missing-skill'; skill: string }
  | { ok: false; kind: 'no-agent-fits'; tried: CastAttemptNote[]; options: DecisionOption[] }

export function resolveCastFromCandidates(input: CastResolutionInput): CastResolutionResult {
  const needsSkill = input.stageSkill !== null && !input.allowPromptOnly
  if (needsSkill && input.stageSkill !== null && !input.skillAvailability?.existsOnHost) {
    return { ok: false, kind: 'missing-skill', skill: input.stageSkill }
  }

  const enabledByAgent = new Map<string, EnabledAgentDescriptor>()
  const enabledAgentIds: TuiAgent[] = []
  for (const descriptor of input.enabledAgents) {
    if (!enabledByAgent.has(descriptor.agent)) {
      enabledByAgent.set(descriptor.agent, descriptor)
      enabledAgentIds.push(descriptor.agent)
    }
  }

  const relaxFamilyRule = input.override?.selector.kind === 'relax'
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
  let usedDifferentFamily = false

  const tryCandidate = (
    selector: CastSelector,
    agent: TuiAgent,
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
      tried.push({
        selector,
        agent,
        reason: `local check requires native-chat engine (${agent} is terminal-only)`
      })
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
      if (family === 'unknown') {
        tried.push({ selector, agent, reason: `model family for ${agent} is unknown` })
        return null
      }
      if (input.authorFamilies.includes(family)) {
        tried.push({
          selector,
          agent,
          reason: `model family ${family} matches an author`
        })
        return null
      }
    }

    const surface: 'chat' | 'terminal' =
      input.isRemoteMember || !descriptor.isStructuredNativeChat ? 'terminal' : 'chat'

    return {
      ok: true,
      agent,
      model,
      effort,
      family,
      surface,
      reason
    }
  }

  for (const selector of selectors) {
    if (selector.kind === 'agent') {
      const resolved = tryCandidate(
        selector,
        selector.agent,
        selector.model ?? null,
        selector.effort ?? null,
        `configured agent ${selector.agent}`,
        false
      )
      if (resolved) {
        return resolved
      }
      continue
    }

    if (selector.rule === 'different-family') {
      usedDifferentFamily = true
      if (!relaxFamilyRule && input.authorFamilies.includes('unknown')) {
        tried.push({
          selector,
          reason: 'author model family is unknown; different-family cannot verify independence'
        })
        continue
      }

      for (const descriptor of input.enabledAgents) {
        const resolved = tryCandidate(
          selector,
          descriptor.agent,
          descriptor.defaultModel ?? null,
          null,
          relaxFamilyRule ? `relaxed cast rule (${descriptor.agent})` : 'different-family',
          !relaxFamilyRule
        )
        if (resolved) {
          return resolved
        }
      }
      continue
    }

    if (selector.rule === 'cheap-tier' || selector.rule === 'strong-tier') {
      const tier = selector.rule === 'cheap-tier' ? 'cheap' : 'strong'
      const candidates = resolveTierCandidates(tier, enabledAgentIds, input.tierOverrides)
      if (candidates.length === 0) {
        tried.push({ selector, reason: `no enabled agents in ${selector.rule}` })
        continue
      }
      for (const candidate of candidates) {
        const resolved = tryCandidate(
          selector,
          candidate.agent,
          candidate.model ?? null,
          candidate.effort ?? null,
          selector.rule,
          false
        )
        if (resolved) {
          return resolved
        }
      }
      continue
    }

    for (const descriptor of input.enabledAgents) {
      const resolved = tryCandidate(
        selector,
        descriptor.agent,
        descriptor.defaultModel ?? null,
        null,
        'any enabled agent',
        false
      )
      if (resolved) {
        return resolved
      }
    }
  }

  const options: DecisionOption[] = []
  for (const descriptor of input.enabledAgents) {
    if (input.role === 'check' && !input.isRemoteMember && !descriptor.isStructuredNativeChat) {
      continue
    }
    if (needsSkill && input.stageSkill !== null) {
      const support = input.skillAvailability?.forAgent(descriptor.agent)
      if (!support?.canLoad) {
        continue
      }
    }
    options.push({
      id: `allow:${descriptor.agent}`,
      label: `Allow ${descriptor.agent} this time`
    })
  }
  if (usedDifferentFamily && !relaxFamilyRule) {
    options.push({ id: 'relax', label: 'Relax different-family rule' })
  }
  options.push({ id: 'stop', label: 'Stop pipeline' })

  return {
    ok: false,
    kind: 'no-agent-fits',
    tried,
    options
  }
}

export function stageDecisionFloor(
  stage: Pick<PipelineStage, 'required'>,
  meta: Pick<StageDecisionMeta, 'kind' | 'degradedFrom'>
): DecisionFloor | null {
  if (!stage.required) {
    return null
  }
  if (meta.kind === 'handoff-approval' || meta.kind === 'unanswered-question') {
    return null
  }
  if (meta.kind === 'stage-approval' && meta.degradedFrom.length === 0) {
    return null
  }
  return 'required-stage'
}

export function nextNonSkippedHandoff(run: PipelineRun, beforeStageId: string): string | null {
  const beforeIndex = run.definition.stages.findIndex((stage) => stage.id === beforeStageId)
  const endIndex = beforeIndex === -1 ? run.definition.stages.length : beforeIndex
  for (let i = endIndex - 1; i >= 0; i -= 1) {
    const stage = run.definition.stages[i]
    const state = run.stages[stage.id]
    if (!state || state.status === 'skipped') {
      continue
    }
    if (state.handoffNote !== null) {
      return state.handoffNote
    }
  }
  return null
}

export function findingsSignature(findingKeys: readonly string[]): string {
  const normalized = findingKeys
    .map((key) => key.trim().toLowerCase())
    .filter((key) => key.length > 0)
    .sort()
  const digest = sha256(new TextEncoder().encode(JSON.stringify(normalized)))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function isOneShotReviewer(stage: PipelineStage): boolean {
  return stage.gate.kind === 'reviewer' && stage.rounds === null
}

export function effectiveRoundCap(stage: PipelineStage, state: StageRunState): number {
  return (stage.rounds?.max ?? 0) + state.extraRounds
}

export function effectiveAttempts(stage: PipelineStage, state: StageRunState): number {
  return (stage.gate.kind === 'evidence' ? stage.gate.attempts : 3) + state.extraAttempts
}

export function effectiveRelaunches(stage: PipelineStage, state: StageRunState): number {
  return stage.limits.relaunches + state.extraRelaunches
}
