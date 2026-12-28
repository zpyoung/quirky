import { describe, expect, it } from 'vitest'
import { DEFAULT_STAGE_LIMITS, type PipelineStage } from './domain/pipeline-schema'
import {
  createInitialStageState,
  type PipelineRunRecord,
  type StageRunState,
  type StageSessionBinding
} from './engine/run-state'
import { enrichRunDetailWithLiveState } from './worker-run-detail'

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('missing fixture value')
  }
  return value
}

function detail() {
  return {
    run: { runId: 'run_1' },
    stages: [
      {
        stageId: 'discover',
        name: 'Discover',
        status: 'passed',
        sessions: [{ sessionId: 'sess_1' }],
        decisions: [{ id: 'dec_1' }]
      },
      {
        stageId: 'build',
        name: 'Build',
        status: 'in-round',
        sessions: [{ sessionId: 'sess_2' }],
        decisions: []
      }
    ]
  }
}

function stageDef(
  overrides: Partial<PipelineStage> & Pick<PipelineStage, 'id' | 'name' | 'gate'>
): PipelineStage {
  return {
    skill: null,
    prompt: null,
    interactive: false,
    cast: null,
    continueSession: false,
    rounds: null,
    inputs: [],
    outputs: [],
    handoffTemplate: null,
    handoffApproval: false,
    skipConditions: [],
    required: false,
    limits: DEFAULT_STAGE_LIMITS,
    ...overrides
  }
}

function stageState(stage: PipelineStage, overrides: Partial<StageRunState> = {}): StageRunState {
  return { ...createInitialStageState(stage), ...overrides }
}

function sessionBinding(
  overrides: Partial<StageSessionBinding> & Pick<StageSessionBinding, 'sessionId'>
): StageSessionBinding {
  return {
    role: 'work',
    memberKey: 'api',
    hostId: 'host_1',
    surface: 'chat',
    agent: 'claude',
    model: 'm1',
    family: null,
    castReason: '',
    round: 1,
    attempt: 1,
    relaunchOf: null,
    taintedAsAuthor: false,
    startedAt: '2026-01-01T00:00:00.000Z',
    endedAt: null,
    outcome: 'ended',
    ...overrides
  }
}

function run(overrides: Partial<PipelineRunRecord> = {}): PipelineRunRecord {
  const discover = stageDef({
    id: 'discover',
    name: 'Discover',
    gate: { kind: 'evidence', check: 'tests-pass', timeoutSeconds: 600, attempts: 3 },
    required: true
  })
  const build = stageDef({
    id: 'build',
    name: 'Build',
    gate: { kind: 'reviewer' },
    interactive: true,
    skill: 'builder',
    rounds: {
      mode: 'check-then-fix',
      max: 3,
      stopOnNoProgress: true,
      check: { cast: null, skill: null, prompt: null },
      fix: { cast: null, skill: null, prompt: null }
    }
  })
  return {
    projectKey: 'project:p1',
    runId: 'run_1',
    scopeId: 'scope_1',
    pipelineId: 'feature',
    pipelineName: 'Feature',
    definitionRevision: 1,
    definitionDigest: 'digest',
    definition: {
      id: 'feature',
      name: 'Feature',
      description: '',
      defaultFor: [],
      stages: [discover, build]
    },
    oneOff: {
      workspaceId: 'ws_1',
      hostId: 'host_1',
      workspaceLabel: 'WS',
      goal: 'Ship it',
      startedBy: 'user',
      outcome: null,
      prUrl: 'https://example.invalid/pr/1',
      trackerRef: null
    },
    status: 'running',
    currentStageId: 'build',
    revision: 7,
    scopeEpoch: 1,
    membershipRevision: 1,
    lease: null,
    stages: {
      discover: stageState(discover, {
        status: 'passed',
        handoffNote: 'Design is in logic.md',
        outputs: { design: 'docs/logic.md' },
        sessions: [
          sessionBinding({
            sessionId: 'sess_1',
            castReason: 'strong-tier',
            taintedAsAuthor: true,
            endedAt: '2026-01-01T01:00:00.000Z'
          })
        ]
      }),
      build: stageState(build, {
        status: 'in-round',
        relaunches: 2,
        extraRounds: 1,
        sessions: [sessionBinding({ sessionId: 'sess_2', surface: 'terminal' })],
        verdicts: [
          {
            memberKey: 'api',
            status: 'fail',
            round: 1,
            summary: 'Needs work token=supersecretvalue123',
            bySessionId: 'sess_2',
            relayed: false,
            reviewedHeadOid: null,
            findingKeys: ['f1', 'f2'],
            at: '2026-01-01T00:00:00.000Z'
          }
        ],
        decisions: [
          {
            decisionId: 'dec_2',
            correlationId: 'corr_2',
            kind: 'stage-approval',
            state: 'settled',
            by: 'you',
            at: '2026-01-01T00:00:00.000Z',
            round: 1,
            optionId: 'yes',
            reply: 'ok'
          }
        ]
      })
    },
    authorSessionIds: [],
    authorFamiliesByMember: {},
    orchestratorUnresponsiveSince: null,
    rewakeSentAt: null,
    startedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: null,
    archivedAt: null,
    ...overrides
  }
}

describe('enrichRunDetailWithLiveState', () => {
  it('merges gate, rounds cap, cast and verdicts from the live run', () => {
    const enriched = must(enrichRunDetailWithLiveState(detail(), run()))
    const discover = must(enriched.stages[0])
    const build = must(enriched.stages[1])
    expect(discover).toMatchObject({
      gateLabel: 'evidence · tests-pass',
      required: true,
      handoffNote: 'Design is in logic.md',
      declaredOutputs: [{ key: 'design', path: 'docs/logic.md' }],
      sessions: [
        {
          sessionId: 'sess_1',
          castReason: 'strong-tier',
          taintedAsAuthor: true,
          endedAt: '2026-01-01T01:00:00.000Z'
        }
      ]
    })
    expect(build).toMatchObject({
      gateLabel: 'reviewer',
      interactive: true,
      skill: 'builder',
      roundsMode: 'check-then-fix',
      roundsMax: 4,
      relaunches: 2,
      sessions: [{ sessionId: 'sess_2', surface: 'terminal', endedAt: null }],
      previousHandoff: { stageName: 'Discover', note: 'Design is in logic.md' }
    })
    expect(build.verdicts).toMatchObject([{ status: 'fail', findingCount: 2 }])
    expect(must(build.verdicts)[0]?.summary).not.toContain('supersecretvalue123')
    expect(enriched).toMatchObject({
      advance: { stageId: 'build', expectedRevision: 7 },
      goal: 'Ship it'
    })
  })

  it('skips a skipped stage when choosing the previous handoff', () => {
    const live = run()
    must(live.stages['discover']).status = 'skipped'
    const enriched = must(enrichRunDetailWithLiveState(detail(), live))
    expect(must(enriched.stages[1])).not.toHaveProperty('previousHandoff')
  })

  it('offers no advance for a finished run', () => {
    const enriched = must(
      enrichRunDetailWithLiveState(detail(), run({ status: 'completed', currentStageId: null }))
    )
    expect(enriched).not.toHaveProperty('advance')
  })

  it('leaves a history-only run (no live record) with its own fields', () => {
    const enriched = must(enrichRunDetailWithLiveState(detail(), null))
    expect(enriched.stages[0]).toEqual(detail().stages[0])
    expect(enriched).not.toHaveProperty('advance')
  })

  it('redacts secrets from the handoff note', () => {
    const live = run()
    must(live.stages['discover']).handoffNote = 'see token=supersecretvalue123 in the log'
    const enriched = must(enrichRunDetailWithLiveState(detail(), live))
    expect(must(enriched.stages[0]).handoffNote).not.toContain('supersecretvalue123')
  })
})
