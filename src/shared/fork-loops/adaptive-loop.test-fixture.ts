import { describeRecoveryState, type RecoveryState } from '../../packages/plugin-sdk/recovery-state'
import type {
  AdaptiveLoopConfig,
  CompleteObjective,
  ImproveObjective,
  LoopObjective,
  MaintainObjective
} from './adaptive-objective'
import type { ObjectiveExplanation } from './adaptive-observation'
import { LOOPS_ADAPTIVE_RUNTIME_CAPABILITY, LOOPS_RUNTIME_CAPABILITY } from './capability'
import type { LoopActionId, LoopUnavailableReason } from './loop-action-availability'
import type { PendingLoopDecision } from './loop-owner-decision'
import type { LoopRaceConfig } from './loop-race-config'
import { LOOP_WAIT_TEXT, type LoopWaitCause } from './loop-recovery-text'
import type { LoopConfig, LoopSnapshot } from './loop-types'

export const completeObjective: CompleteObjective = {
  kind: 'complete',
  signals: [
    {
      id: 'check-1',
      label: 'Parser tests',
      required: true,
      runWhen: 'every-iteration',
      probe: { kind: 'command', command: 'pnpm test parser', timeoutSeconds: 60 }
    }
  ]
}

/** One rubric that a judge fails or passes on whether the text greets the reader. */
export const rubricObjective: CompleteObjective = {
  kind: 'complete',
  signals: [
    {
      id: 'rubric-1',
      required: true,
      runWhen: 'every-iteration',
      probe: {
        kind: 'rubric',
        rubric: {
          rubric: {
            version: 1,
            id: 'loop-rubric',
            revision: 1,
            criteria: [
              {
                id: 'criterion-1',
                name: 'Greeting',
                role: 'mandatory',
                anchors: [
                  { score: 0, observable: 'No greeting' },
                  { score: 1, observable: 'A greeting' }
                ],
                passAt: 1,
                evidence: ['text']
              }
            ],
            minimumScored: 0
          },
          artifacts: [{ id: 'greeting', kind: 'text', path: 'greeting.txt' }],
          maxSamples: 1,
          pairwise: false
        }
      }
    }
  ]
}

/** The reason a host stores when the judge failed that rubric, or gave it `status` and `detail`. */
export function rubricExplanation(
  status: 'failed' | 'unavailable' = 'failed',
  detail = 'mandatory_failed:criterion-1'
): ObjectiveExplanation {
  return makeExplanation({
    detail: `0 of 1 required signals pass; missing rubric-1 ${status} (${detail})`,
    unmet: [{ kind: 'signal', id: 'rubric-1', status, detail }]
  })
}

export const improveObjective: ImproveObjective = {
  kind: 'improve',
  metric: { command: 'node bench.mjs', timeoutSeconds: 60, unit: 'ms' },
  direction: 'decrease',
  minimumChange: 5,
  target: 100
}

export const maintainObjective: MaintainObjective = {
  kind: 'maintain',
  metric: { command: 'node latency.mjs', timeoutSeconds: 60, unit: 'ms' },
  healthy: { max: 200 },
  sampleEveryMinutes: 60,
  recovery: { consecutiveSamples: 1 }
}

const approach = { agent: 'claude', model: null, effort: null, hint: null } as const

/** `workers` side by side, each with ten minutes and a dollar. */
export function raceOf(workers: number, overrides: Partial<LoopRaceConfig> = {}): LoopRaceConfig {
  return {
    version: 1,
    approaches: Array.from({ length: workers }, () => approach),
    waves: 1,
    workerMinutes: 10,
    workerCostUsd: 1,
    wallMinutes: 60,
    onStall: false,
    maxRaces: 1,
    filesOnly: true,
    ...overrides
  }
}

export function makeExplanation(
  overrides: Partial<ObjectiveExplanation> = {}
): ObjectiveExplanation {
  return {
    outcome: 'iterating',
    reason: 'unmet',
    detail: 'The parser tests still fail.',
    objectiveRevision: 1,
    scope: 'loop',
    progress: 'no-material-change',
    unmet: [],
    baseline: null,
    current: null,
    best: null,
    evidence: [1],
    ...overrides
  }
}

export function makeReading(value: number): NonNullable<ObjectiveExplanation['current']> {
  return { value, unit: 'ms', readings: 2, iteration: 1, input: null, observations: [1] }
}

/** Two checks nobody named, as the setup form and `--check` make them. */
export const unlabelledObjective: CompleteObjective = {
  kind: 'complete',
  signals: [
    {
      id: 'check-1',
      required: true,
      runWhen: 'every-iteration',
      probe: { kind: 'command', command: 'pnpm test parser', timeoutSeconds: 60 }
    },
    {
      id: 'condition-1',
      required: true,
      runWhen: 'every-iteration',
      probe: { kind: 'evaluator', condition: 'No test was skipped' }
    }
  ]
}

/** A running loop with a goal; `explanation` null means the host has decided nothing yet. */
export function makeAdaptiveLoop(
  objective: LoopObjective,
  explanation: ObjectiveExplanation | null,
  overrides: Partial<LoopSnapshot> = {},
  settings: { config?: Partial<LoopConfig>; goal?: Partial<AdaptiveLoopConfig> } = {}
): LoopSnapshot {
  return {
    id: 'loop-1',
    worktreeId: 'folder:f1',
    name: 'Fix the parser',
    agent: 'claude',
    preset: 'until-done',
    config: {
      promptSource: { kind: 'repeat', body: 'keep going' },
      pacing: { kind: 'on-idle' },
      sessionPolicy: 'fresh',
      done: {},
      caps: { maxIterations: 10 },
      noProgress: true,
      checkpointCommits: false,
      askBeforeNext: false,
      resumeAtLimitReset: false,
      adaptive: { version: 1, evidenceScope: 'loop', objective, ...settings.goal },
      ...settings.config
    },
    state: 'running',
    iterationsCompleted: 4,
    detached: false,
    skippedTicks: 0,
    activeMs: 120_000,
    recentIterations: [],
    objective: { revision: 1, ...(explanation ? { decision: { at: 1000, explanation } } : {}) },
    ...overrides
  }
}

export const pendingRestore: PendingLoopDecision = {
  id: 'decision-1',
  kind: 'restore',
  objectiveRevision: 1,
  proposedAt: 2000,
  title: 'Restore the files from iteration 2',
  reason: 'The parser tests passed after iteration 2 and fail now.',
  evidenceIteration: { n: 4, attempt: 0 },
  preview: {
    files: [
      { path: 'src/parser.ts', change: 'restore' },
      { path: 'src/parser-cache.ts', change: 'remove' }
    ],
    moreFiles: 0,
    keeps: ['Notes'],
    cannotUndo: ['Sent messages']
  }
}

/** A result this client can show, on a host too old to take the answer to its decision. */
export const olderHostWithResult: { loop: LoopSnapshot; capabilities: string[] } = {
  loop: makeAdaptiveLoop(
    improveObjective,
    makeExplanation({
      progress: 'regression',
      unmet: [{ kind: 'target', id: 'target', status: 'failed' }],
      baseline: makeReading(180),
      current: makeReading(140),
      best: makeReading(120)
    }),
    {
      state: 'paused',
      pauseReason: 'ask-before-next',
      ownerDecisions: { pending: pendingRestore }
    }
  ),
  capabilities: [LOOPS_RUNTIME_CAPABILITY, LOOPS_ADAPTIVE_RUNTIME_CAPABILITY]
}

/** What both the desktop and the CLI must show for it. */
export const olderHostExpectation: {
  actions: LoopActionId[]
  reason: LoopUnavailableReason
  reasonText: string
  resultText: string[]
} = {
  actions: ['approve-decision', 'decline-decision'],
  reason: 'host-too-old',
  reasonText: "This host's Quirky version doesn't support this action. Update Quirky on the host.",
  resultText: ['180 ms', '140 ms', '120 ms']
}

/** What a host sends for a paused loop that waits for `causes`; revision 9 is the one it was read at. */
export function makeRecovery(...causes: LoopWaitCause[]): RecoveryState {
  return describeRecoveryState({
    owner: { engine: 'loops', projectKey: 'wt-1', runId: 'loop-1' },
    workHostId: 'local',
    status: 'paused',
    revision: 9,
    asOf: '2026-01-01T00:00:00.000Z',
    taskProgress: {
      stageId: null,
      status: 'interrupted',
      attempt: 0,
      round: 1,
      savedAt: '2026-01-01T00:00:00.000Z',
      revision: 9
    },
    fileRecovery: { state: 'not-recorded', commits: [] },
    conversation: { state: 'not-tracked', sessionId: null },
    requiredChildren: { state: 'not-tracked' },
    counters: {
      blockedSince: { state: 'unknown' },
      orphanedChildren: { state: 'unknown' },
      unknownEffects: { state: 'unknown' },
      duplicateSignals: { state: 'not-tracked' }
    },
    items: causes.map((cause, index) => ({
      id: `${cause}:${index}`,
      version: `9:${index}`,
      cause,
      text: LOOP_WAIT_TEXT[cause],
      subject: { kind: 'loop', id: 'loop-1' },
      attempt: null,
      since: null,
      uncertainty: 'none',
      nextWake: { kind: 'none' },
      scope: { workspaceIds: ['wt-1'], held: false },
      retryPolicy: 'person',
      tries: null,
      evidence: [],
      decisionId: null,
      blocked: {
        reconcile: 'not-offered',
        cancel: 'use-loop-stop',
        retry: cause === 'loop_decision_open' ? 'answer-loop-decision' : 'use-loop-resume'
      }
    }))
  })
}
