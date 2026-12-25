import {
  DEFAULT_MAX_AGENT_CHANGES,
  LoopAgentPlanSchema,
  MAIN_MEMBER_ID,
  type LoopAgentPlan,
  type LoopCritic
} from '../../../../shared/fork-loops/loop-agent-plan'
import type { LoopConfig } from '../../../../shared/fork-loops/loop-types'
import type { TuiAgent } from '../../../../shared/tui-agent'

export type AgentMemberDraft = {
  key: string
  /** The id the loop's history uses; null until it's saved, and again once the agent changes. */
  id: string | null
  agent: TuiAgent | null
  model?: string
  effort?: string
  permissionMode?: string
}

export type CriticDraft = {
  agent: TuiAgent
  model: string
  readsChanges: boolean
  readsCheckOutput: boolean
  /** Files to read, one per line. */
  files: string
  maxRounds: string
}

export type AgentPlanDraft = {
  exploration: LoopAgentPlan['exploration']
  members: AgentMemberDraft[]
  rotateEvery: string
  maxChanges: string
  critic: CriticDraft | null
}

export type AgentPlanFieldError =
  | 'agentMembers'
  | 'rotateEvery'
  | 'maxChanges'
  | 'criticModel'
  | 'criticEvidence'
  | 'criticRounds'

const DEFAULT_CRITIC_ROUNDS = 3
const MEMBER_ID_SLUG_LENGTH = 28

export function createAgentPlanDraft(): AgentPlanDraft {
  return {
    exploration: 'keep-going',
    members: [],
    rotateEvery: '',
    maxChanges: String(DEFAULT_MAX_AGENT_CHANGES),
    critic: null
  }
}

/** A folder has no diff, so the person names what the critic reads there. */
export function createCriticDraft(isFolderWorkspace: boolean): CriticDraft {
  return {
    agent: 'claude',
    model: '',
    readsChanges: !isFolderWorkspace,
    readsCheckOutput: false,
    files: '',
    maxRounds: String(DEFAULT_CRITIC_ROUNDS)
  }
}

function criticDraftFrom({ agent, model, artifacts, maxRounds }: LoopCritic): CriticDraft {
  return {
    agent,
    model,
    readsChanges: artifacts.some(({ kind }) => kind === 'diff'),
    readsCheckOutput: artifacts.some(({ kind }) => kind === 'test-report'),
    files: artifacts
      .flatMap((artifact) => (artifact.kind === 'text' ? [artifact.path] : []))
      .join('\n'),
    maxRounds: String(maxRounds)
  }
}

/** Null when a newer Quirky wrote a plan this version can't show. */
export function agentPlanDraftFrom(stored: LoopConfig['agents']): AgentPlanDraft | null {
  if (stored === undefined) {
    return createAgentPlanDraft()
  }
  const { data: plan } = LoopAgentPlanSchema.safeParse(stored)
  return plan
    ? {
        exploration: plan.exploration,
        members: plan.pool.map((member) => ({ ...member, key: member.id })),
        rotateEvery: plan.rotateEvery === undefined ? '' : String(plan.rotateEvery),
        maxChanges: String(plan.maxChanges),
        critic: plan.critic ? criticDraftFrom(plan.critic) : null
      }
    : null
}

/** Only "Keep going" can also change agents on a schedule. */
export function hasFixedRotation({ exploration, rotateEvery }: AgentPlanDraft): boolean {
  return exploration === 'keep-going' && rotateEvery.trim() !== ''
}

export function countsChanges(draft: AgentPlanDraft): boolean {
  return draft.exploration !== 'keep-going' || hasFixedRotation(draft)
}

export function usesAgentPlan(draft: AgentPlanDraft): boolean {
  return countsChanges(draft) || draft.members.length > 0 || draft.critic !== null
}

function firstFree(base: string, taken: Set<string>): string {
  let id = base
  for (let index = 2; taken.has(id); index += 1) {
    id = `${base}-${index}`
  }
  taken.add(id)
  return id
}

function poolFrom(members: readonly AgentMemberDraft[], stored: LoopAgentPlan | undefined) {
  const taken = new Set([MAIN_MEMBER_ID, ...(stored?.pool ?? []).map(({ id }) => id)])
  return members.map(({ key: _key, id, agent, ...binding }) => ({
    ...binding,
    agent,
    id: id ?? firstFree((agent ?? '').slice(0, MEMBER_ID_SLUG_LENGTH), taken)
  }))
}

function criticFrom(draft: CriticDraft, stored: LoopCritic | undefined) {
  const kept = stored?.artifacts ?? []
  const taken = new Set(kept.map(({ id }) => id))
  const idOf = (kind: 'diff' | 'test-report'): string =>
    kept.find((artifact) => artifact.kind === kind)?.id ?? firstFree(kind, taken)
  const paths = [
    ...new Set(
      draft.files
        .split('\n')
        .map((path) => path.trim())
        .filter((path) => path !== '')
    )
  ]
  return {
    agent: draft.agent,
    model: draft.model.trim(),
    artifacts: [
      ...(draft.readsChanges ? [{ id: idOf('diff'), kind: 'diff' }] : []),
      ...(draft.readsCheckOutput ? [{ id: idOf('test-report'), kind: 'test-report' }] : []),
      ...paths.map(
        (path) =>
          kept.find((artifact) => artifact.kind === 'text' && artifact.path === path) ?? {
            id: firstFree('file', taken),
            kind: 'text',
            path
          }
      )
    ],
    maxRounds: Number(draft.maxRounds.trim() || Number.NaN)
  }
}

function fieldOf([field, part]: readonly PropertyKey[]): AgentPlanFieldError {
  switch (field) {
    case 'rotateEvery':
      return 'rotateEvery'
    case 'maxChanges':
      return 'maxChanges'
    case 'critic':
      return part === 'model'
        ? 'criticModel'
        : part === 'maxRounds'
          ? 'criticRounds'
          : 'criticEvidence'
    default:
      return 'agentMembers'
  }
}

/** The plan the visible fields describe, or undefined when they ask for nothing. */
export function agentPlanFrom(
  draft: AgentPlanDraft | null,
  stored: LoopAgentPlan | undefined
): { plan: LoopAgentPlan | undefined } | { errors: AgentPlanFieldError[] } {
  if (!draft || !usesAgentPlan(draft)) {
    return { plan: undefined }
  }
  const { exploration, members, rotateEvery, maxChanges, critic } = draft
  const { data: plan, error } = LoopAgentPlanSchema.safeParse({
    version: 1,
    exploration,
    pool: exploration === 'new-approach' ? [] : poolFrom(members, stored),
    ...(hasFixedRotation(draft) ? { rotateEvery: Number(rotateEvery) } : {}),
    maxChanges: countsChanges(draft)
      ? Number(maxChanges.trim() || Number.NaN)
      : (stored?.maxChanges ?? DEFAULT_MAX_AGENT_CHANGES),
    ...(critic ? { critic: criticFrom(critic, stored?.critic) } : {})
  })
  return plan ? { plan } : { errors: [...new Set(error.issues.map(({ path }) => fieldOf(path)))] }
}
