import type { AskAnswers, AskStatus } from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import type {
  AskRegistryEvent,
  AskSpec
} from '../../shared/fork-ask-question-tool/ask-question-schema'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { DEFAULT_STAGE_LIMITS } from '../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  PipelineDefinition,
  PipelineStage
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { PipelineCaller } from './pipeline-stage-helpers'
import type { EscalationAskRegistry } from './workstream-escalation'

export const ORCHESTRATOR = 'claude_orch_1'
export const USER_CALLER: PipelineCaller = { agentSessionId: null, userTransport: true }
export const UNVERIFIED_CALLER: PipelineCaller = { agentSessionId: null }
export const ORCH_CALLER: PipelineCaller = { agentSessionId: ORCHESTRATOR }
export const MEMBER_API: WorkspaceKey = 'worktree:wt-api'
export const MEMBER_WEB: WorkspaceKey = 'worktree:wt-web'
export const MEMBER_FOLDER: WorkspaceKey = 'folder:notes'

export function makeStage(
  overrides: Partial<PipelineStage> & { id: string; name: string }
): PipelineStage {
  return {
    skill: null,
    prompt: `Do ${overrides.name}`,
    interactive: false,
    cast: null,
    continueSession: false,
    gate: { kind: 'orchestrator' },
    rounds: null,
    inputs: [],
    outputs: [],
    handoffTemplate: null,
    handoffApproval: false,
    skipConditions: [],
    required: false,
    limits: { ...DEFAULT_STAGE_LIMITS },
    ...overrides
  }
}

export function bugFixDefinition(overrides: Partial<PipelineDefinition> = {}): PipelineDefinition {
  return {
    id: 'bug-fix',
    name: 'Bug fix',
    description: 'Standard bug fix',
    defaultFor: ['bug'],
    stages: [
      makeStage({
        id: 'reproduce',
        name: 'Reproduce',
        required: true,
        gate: { kind: 'evidence', check: 'test-fails-now', timeoutSeconds: 600, attempts: 3 }
      }),
      makeStage({
        id: 'fix',
        name: 'Fix',
        gate: {
          kind: 'evidence',
          check: 'fails-at-base-passes-now',
          timeoutSeconds: 600,
          attempts: 3
        }
      }),
      makeStage({
        id: 'simplify',
        name: 'Simplify',
        gate: { kind: 'orchestrator' },
        rounds: {
          mode: 'single-agent',
          max: 2,
          stopOnNoProgress: true,
          agent: { cast: null, skill: null, prompt: 'Simplify' }
        },
        skipConditions: [{ kind: 'diff-lines-lt', lines: 20 }]
      }),
      makeStage({
        id: 'review',
        name: 'Review',
        required: true,
        gate: { kind: 'reviewer' },
        rounds: {
          mode: 'check-then-fix',
          max: 3,
          stopOnNoProgress: true,
          check: {
            cast: { primary: { kind: 'rule', rule: 'different-family' }, fallbacks: [] },
            skill: null,
            prompt: 'Review code'
          },
          fix: { cast: null, skill: null, prompt: 'Fix findings', continueSession: true }
        }
      }),
      makeStage({
        id: 'draft-pr',
        name: 'Draft PR',
        gate: { kind: 'evidence', check: 'draft-pr-open', timeoutSeconds: 120, attempts: 3 }
      })
    ],
    ...overrides
  }
}

export function featureDefinition(): PipelineDefinition {
  return {
    id: 'feature',
    name: 'Feature',
    description: 'Feature flow',
    defaultFor: ['task'],
    stages: [
      makeStage({
        id: 'brainstorm',
        name: 'Brainstorm',
        skill: 'brainstorming',
        interactive: true,
        gate: { kind: 'approval' },
        outputs: [{ key: 'logic', path: 'logic.md' }]
      }),
      makeStage({
        id: 'tech-spec',
        name: 'Tech spec',
        gate: { kind: 'reviewer' },
        handoffApproval: true,
        inputs: [{ stageId: 'brainstorm', output: 'logic' }],
        outputs: [{ key: 'tech', path: 'tech.md' }],
        rounds: {
          mode: 'check-then-fix',
          max: 3,
          stopOnNoProgress: true,
          check: { cast: null, skill: null, prompt: 'Review spec' },
          fix: { cast: null, skill: null, prompt: 'Update spec' }
        }
      }),
      makeStage({
        id: 'implement',
        name: 'Implement',
        gate: { kind: 'orchestrator' },
        inputs: [{ stageId: 'tech-spec', output: 'tech' }]
      })
    ]
  }
}

export class FakeAskRegistry implements EscalationAskRegistry {
  readonly asks: {
    askId: string
    requestId: string
    spec: AskSpec
    status: AskStatus
    answers?: AskAnswers
  }[] = []
  private readonly listeners = new Set<(event: AskRegistryEvent) => void>()

  register: EscalationAskRegistry['register'] = async (spec, _origin, options) => {
    const existing = this.asks.find((a) => a.requestId === options.requestId)
    if (existing) {
      return { askId: existing.askId }
    }
    const ask: (typeof this.asks)[number] = {
      askId: `ask_${this.asks.length + 1}`,
      requestId: options.requestId,
      spec,
      status: 'registered'
    }
    this.asks.push(ask)
    return { askId: ask.askId }
  }

  answer: EscalationAskRegistry['answer'] = (askId, answers) => {
    const ask = this.asks.find((a) => a.askId === askId)
    if (!ask || ask.status !== 'registered') {
      return { committed: false }
    }
    ask.status = 'answered'
    ask.answers = answers
    for (const l of this.listeners) {
      l({
        seq: 1,
        epoch: 'test',
        askId,
        paneKey: null,
        status: 'answered',
        result: { answers, skipped: [], summary: '' }
      })
    }
    return { committed: true }
  }

  cancel: EscalationAskRegistry['cancel'] = (askId) => {
    const ask = this.asks.find((a) => a.askId === askId)
    if (!ask || ask.status !== 'registered') {
      return { committed: false }
    }
    ask.status = 'unavailable'
    return { committed: true }
  }

  onAskChanged = (listener: (event: AskRegistryEvent) => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getAnswer: EscalationAskRegistry['getAnswer'] = async (askId) => {
    const ask = this.asks.find((a) => a.askId === askId)
    return ask ? { status: ask.status, answers: ask.answers } : null
  }

  touch(): void {}
}
