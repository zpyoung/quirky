import { describe, expect, it } from 'vitest'
import {
  completeObjective,
  improveObjective,
  maintainObjective
} from './adaptive-loop.test-fixture'
import type { AcceptanceSignal, HardConstraint, LoopObjective } from './adaptive-objective'
import { LoopAgentPlanSchema } from './loop-agent-plan'
import {
  agentPlanSetupProblem,
  agentPlanSetupProblemText,
  type AgentPlanSetup
} from './loop-agent-plan-setup'

const CODEX = { id: 'codex', agent: 'codex' }
const TEXT = { id: 'brief', kind: 'text', path: 'brief.md' }
const DIFF = { id: 'diff', kind: 'diff' }
const REPORT = { id: 'tests', kind: 'test-report' }
const EVALUATOR: AcceptanceSignal = {
  id: 'condition-1',
  required: true,
  runWhen: 'every-iteration',
  probe: { kind: 'evaluator', condition: 'No test was skipped' }
}
const LINT: HardConstraint = {
  id: 'lint',
  probe: { kind: 'command', command: 'pnpm lint', timeoutSeconds: 60 }
}
const CRITIC = { agent: 'claude', model: 'opus', artifacts: [DIFF], maxRounds: 3 }
const FOLDER = { workspaceKind: 'folder' } as const

type Change = {
  plan?: Record<string, unknown>
  objective?: LoopObjective | null
  constraints?: HardConstraint[]
  config?: Partial<AgentPlanSetup['config']>
  setup?: Partial<Omit<AgentPlanSetup, 'config'>>
}

function problem({ plan, objective = completeObjective, constraints, config, setup }: Change) {
  return agentPlanSetupProblem({
    workspaceKind: 'git',
    callsAreMetered: true,
    ...setup,
    config: {
      caps: {},
      noProgress: true,
      agents: LoopAgentPlanSchema.parse({
        version: 1,
        exploration: 'keep-going',
        maxChanges: 4,
        ...plan
      }),
      ...(objective
        ? { adaptive: { version: 1, evidenceScope: 'loop', objective, constraints } }
        : {}),
      ...config
    }
  })
}

const critic = (change: Record<string, unknown> = {}) => ({ critic: { ...CRITIC, ...change } })

describe('agentPlanSetupProblem', () => {
  it.each<[string, Change, string | null]>([
    ['a level on a Standard loop', { objective: null }, 'needs-adaptive'],
    [
      'a level that waits for a pause that is off',
      { plan: { exploration: 'new-approach' }, config: { noProgress: false } },
      'needs-no-progress'
    ],
    ['the first level with that pause off', { config: { noProgress: false } }, null],
    [
      'two causes for one handover',
      { plan: { exploration: 'other-agents', rotateEvery: 2, pool: [CODEX] } },
      'rotation-with-level'
    ],
    ['nobody to bring in', { plan: { exploration: 'other-agents' } }, 'pool-empty'],
    ['nobody to rotate with', { plan: { rotateEvery: 2 } }, 'pool-empty'],
    [
      'an agent the level never uses',
      { plan: { exploration: 'new-approach', pool: [CODEX] } },
      'pool-unused'
    ],
    ['a fixed rotation', { plan: { rotateEvery: 2, pool: [CODEX] } }, null],
    [
      'an effort the launch would drop',
      { plan: { rotateEvery: 2, pool: [{ ...CODEX, effort: 'high' }] } },
      'effort-needs-model'
    ],
    ['a critic of a finished goal', { plan: critic() }, null],
    [
      'a critic of a watch that never finishes',
      { plan: critic(), objective: maintainObjective },
      'critic-goal'
    ],
    [
      'a critic of an open-ended improvement',
      { plan: critic(), objective: { ...improveObjective, target: undefined } },
      'critic-goal'
    ],
    ['a critic of a target', { plan: critic(), objective: improveObjective }, null],
    ['a critic with tools', { plan: critic({ agent: 'codex' }) }, 'critic-agent'],
    ['a diff in a folder', { plan: critic(), setup: FOLDER }, 'critic-folder-diff'],
    ['a named file in a folder', { plan: critic({ artifacts: [TEXT] }), setup: FOLDER }, null],
    [
      'a screenshot',
      { plan: critic({ artifacts: [{ id: 'shot', kind: 'screenshot', path: 'a.png' }] }) },
      'critic-screenshot'
    ],
    [
      'a test report of a goal without a check',
      { plan: critic({ artifacts: [REPORT] }), objective: improveObjective },
      'critic-no-checks'
    ],
    [
      'a test report of a goal that only a model judges',
      {
        plan: critic({ artifacts: [REPORT] }),
        objective: { kind: 'complete', signals: [EVALUATOR] }
      },
      'critic-no-checks'
    ],
    [
      'a test report of a check among the constraints',
      {
        plan: critic({ artifacts: [REPORT] }),
        objective: improveObjective,
        constraints: [LINT]
      },
      null
    ],
    ['a test report of a goal with a check', { plan: critic({ artifacts: [REPORT] }) }, null],
    [
      'protected paths nothing checks',
      {
        plan: critic({ artifacts: [TEXT] }),
        config: { protectedPaths: ['.env'] },
        setup: FOLDER
      },
      'critic-protected-paths'
    ],
    [
      'a cost cap the critic would escape',
      { plan: critic(), config: { caps: { maxCostUsd: 5 } }, setup: { callsAreMetered: false } },
      'critic-unmetered'
    ],
    [
      'a cost cap that counts the critic',
      { plan: critic(), config: { caps: { maxCostUsd: 5 } } },
      null
    ]
  ])('answers for %s', (_name, change, expected) => {
    expect(problem(change)?.code ?? null).toBe(expected)
  })

  it('names the agent in the text a person reads', () => {
    const found = problem({ plan: critic({ agent: 'codex' }) })
    expect(found && agentPlanSetupProblemText(found)).toBe(
      "Codex can't be a critic, because Quirky can't run it without tools."
    )
  })
})

describe('LoopAgentPlanSchema', () => {
  const parses = (plan: Record<string, unknown>) =>
    LoopAgentPlanSchema.safeParse({
      version: 1,
      exploration: 'other-agents',
      maxChanges: 4,
      ...plan
    }).success

  it('keeps every id pointing at one agent or artifact', () => {
    expect(parses({ pool: [CODEX, { ...CODEX, id: 'codex-2' }] })).toBe(true)
    expect(parses({ pool: [CODEX, CODEX] })).toBe(false)
    // `main` is the agent the person started the loop with
    expect(parses({ pool: [{ ...CODEX, id: 'main' }] })).toBe(false)
    expect(parses(critic({ artifacts: [DIFF, { ...TEXT, id: 'diff' }] }))).toBe(false)
  })

  it('refuses raw arguments, which could widen permissions out of sight', () => {
    expect(parses({ pool: [{ ...CODEX, agentArgs: '--full-auto' }] })).toBe(false)
  })
})
