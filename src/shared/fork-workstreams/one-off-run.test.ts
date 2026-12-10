import { describe, expect, it } from 'vitest'
import {
  isOneOffWorkstream,
  oneOffPipelineBlock,
  oneOffPipelineBlockReason,
  oneOffWaitingDecisionCount,
  pipelineNeedsGit
} from './one-off-run'
import type { Decision } from './workstream-decision-types'
import { DEFAULT_STAGE_LIMITS } from './workstream-pipeline-schema'
import type {
  PipelineDefinition,
  PipelineLibraryEntry,
  PipelineStage,
  StageGate
} from './workstream-pipeline-types'
import { workstreamSchema, workstreamSummarySchema } from './workstream-schema'
import type { OneOffRunInfo } from './workstream-types'

function stage(gate: StageGate): PipelineStage {
  return {
    id: 'stage-1',
    name: 'Stage 1',
    skill: null,
    prompt: null,
    interactive: false,
    cast: null,
    continueSession: false,
    gate,
    rounds: null,
    inputs: [],
    outputs: [],
    handoffTemplate: null,
    handoffApproval: false,
    skipConditions: [],
    required: false,
    limits: { ...DEFAULT_STAGE_LIMITS }
  }
}

function evidence(check: 'tests-pass' | 'fails-at-base-passes-now' | 'draft-pr-open'): StageGate {
  return { kind: 'evidence', check, command: 'pnpm test', timeoutSeconds: 60, attempts: 1 }
}

function definition(...gates: StageGate[]): PipelineDefinition {
  return { id: 'p', name: 'P', description: '', defaultFor: [], stages: gates.map(stage) }
}

function entry(overrides: Partial<PipelineLibraryEntry>): PipelineLibraryEntry {
  return {
    id: 'p',
    filePath: '/tmp/p.yaml',
    rawYaml: '',
    valid: true,
    definition: definition(evidence('tests-pass')),
    issues: [],
    updatedAt: '2026-12-10T00:00:00.000Z',
    ...overrides
  }
}

function decision(overrides: Partial<Decision>): Decision {
  return {
    id: 'dec_1',
    number: 1,
    question: 'q',
    options: [],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
    settlement: null,
    history: [],
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
    state: 'waiting-on-you',
    retired: false,
    batchId: null,
    sentAt: null,
    askId: null,
    ...overrides
  }
}

const RUN: OneOffRunInfo = {
  workspaceKey: 'worktree:w1',
  hostId: 'h1',
  workspaceLabel: 'feature',
  goal: 'fix it',
  startedBy: { kind: 'user' },
  startedAt: '2026-12-10T00:00:00.000Z',
  outcome: null,
  prUrl: null
}

describe('pipelineNeedsGit', () => {
  it('is true for a base-commit or draft-PR evidence gate', () => {
    expect(pipelineNeedsGit(definition(evidence('fails-at-base-passes-now')))).toBe(true)
    expect(pipelineNeedsGit(definition(evidence('tests-pass'), evidence('draft-pr-open')))).toBe(
      true
    )
  })

  it('is false for gates that run in any directory', () => {
    expect(
      pipelineNeedsGit(
        definition(evidence('tests-pass'), { kind: 'approval' }, { kind: 'orchestrator' })
      )
    ).toBe(false)
  })
})

describe('oneOffPipelineBlock', () => {
  it('blocks an invalid entry whether or not the workspace is a folder', () => {
    const bad = entry({ valid: false, definition: null })
    expect(oneOffPipelineBlock(bad, false)).toBe('invalid')
    expect(oneOffPipelineBlock(bad, true)).toBe('invalid')
  })

  it('blocks a git-only pipeline on a folder only', () => {
    const gitOnly = entry({ definition: definition(evidence('draft-pr-open')) })
    expect(oneOffPipelineBlock(gitOnly, true)).toBe('needs-git')
    expect(oneOffPipelineBlock(gitOnly, false)).toBeNull()
  })

  it('allows a pipeline with no git-only gate on a folder', () => {
    expect(oneOffPipelineBlock(entry({}), true)).toBeNull()
  })
})

describe('oneOffPipelineBlockReason', () => {
  it('names the gate that needs git', () => {
    expect(
      oneOffPipelineBlockReason('needs-git', definition(evidence('fails-at-base-passes-now')))
    ).toBe('needs git (base-commit check)')
    expect(oneOffPipelineBlockReason('needs-git', definition(evidence('draft-pr-open')))).toBe(
      'needs git (draft PR gate)'
    )
  })

  it('points an invalid pipeline at settings', () => {
    expect(oneOffPipelineBlockReason('invalid', null)).toBe(
      'Fix this pipeline in Settings › Pipelines'
    )
  })
})

describe('isOneOffWorkstream', () => {
  it('is true only when a oneOff block is present', () => {
    expect(isOneOffWorkstream({ oneOff: RUN })).toBe(true)
    expect(isOneOffWorkstream({ oneOff: null })).toBe(false)
    expect(isOneOffWorkstream({})).toBe(false)
  })
})

describe('oneOffWaitingDecisionCount', () => {
  it('counts only live decisions waiting on the user', () => {
    expect(
      oneOffWaitingDecisionCount({
        decisions: [
          decision({ id: 'a' }),
          decision({ id: 'b', retired: true }),
          decision({ id: 'c', state: 'settled' }),
          decision({ id: 'd', batchId: 'batch', sentAt: null }),
          decision({ id: 'e', batchId: 'batch', sentAt: '2026-12-10T00:01:00.000Z' })
        ]
      })
    ).toBe(2)
  })

  it('is zero when the record has no decisions', () => {
    expect(oneOffWaitingDecisionCount({})).toBe(0)
  })
})

describe('oneOff schema', () => {
  const record = {
    id: 'ws_01J0000000000000000000000',
    schemaVersion: 1,
    name: 'Run',
    slug: 'run',
    ownerHostId: 'h1',
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'main',
    settings: { workerCap: 4, defaultWorkerAgent: null },
    home: { hostId: 'h1', workspaceKey: 'folder:f1', folderPath: '/tmp/ws' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: null,
      providerSessionId: null,
      state: 'stopped',
      restarts: []
    },
    runId: 'run1',
    members: [],
    todos: [],
    activity: []
  }

  it('parses a record without oneOff to null', () => {
    expect(workstreamSchema.parse(record).oneOff).toBeNull()
  })

  it('tolerates an outcome and starter kind this build does not know', () => {
    const parsed = workstreamSchema.parse({
      ...record,
      oneOff: { ...RUN, outcome: 'paused-by-future-build', startedBy: { kind: 'robot' } }
    })
    expect(parsed.oneOff?.outcome).toBe('finished')
    expect(parsed.oneOff?.startedBy).toEqual({ kind: 'user' })
  })

  it('keeps an agent starter with its label', () => {
    const parsed = workstreamSchema.parse({
      ...record,
      oneOff: { ...RUN, startedBy: { kind: 'agent', agentSessionId: 's1', label: 'Claude' } }
    })
    expect(parsed.oneOff?.startedBy).toEqual({
      kind: 'agent',
      agentSessionId: 's1',
      label: 'Claude'
    })
  })

  it('keeps an agent starter that lacks a session id as an agent', () => {
    const parsed = workstreamSchema.parse({
      ...record,
      oneOff: { ...RUN, startedBy: { kind: 'agent' } }
    })
    expect(parsed.oneOff?.startedBy).toEqual({ kind: 'agent', agentSessionId: '', label: null })
  })

  it('carries oneOff on summaries and defaults it to null', () => {
    const summary = {
      id: 'ws_1',
      name: 'Run',
      tracker: null,
      archivedAt: null,
      rollup: { needsYou: 0, working: 0, done: 0 },
      liveWorkerCount: 0,
      home: record.home,
      orchestrator: { agentSessionId: null, state: 'stopped' }
    }
    expect(workstreamSummarySchema.parse(summary).oneOff).toBeNull()
    expect(workstreamSummarySchema.parse({ ...summary, oneOff: RUN }).oneOff).toEqual(RUN)
  })
})
