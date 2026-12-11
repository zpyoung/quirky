import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type { GateRecord } from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { Member } from '../../shared/fork-workstreams/workstream-types'
import { NOW, runtimeCtx, seedRun, signalKinds, type Harness } from './lens-round-test-fixtures'
import { gateCacheKey } from './pipeline-gate-cache'
import type { RunGateCommandsInput, RunGateCommandsResult } from './pipeline-gate-commands'
import { createEmptyStageState } from './pipeline-stage-helpers'
import {
  createHarness,
  makeStage,
  MEMBER_API,
  MEMBER_FOLDER,
  MEMBER_WEB
} from './pipeline-test-harness'
import { openReviewStage, REVIEW_STAGE_DEPS, type ReviewStageDeps } from './review-stage-ops'

const COMMAND = 'pnpm test'
const HEAD = 'head_api_1'
const MERGE_BASE = 'merge_base_1'

let h: Harness
let gateCalls: RunGateCommandsInput[]
let gateResult: GateRecord['result']
let treeHash: string | null
let mergeBase: string | null

beforeEach(async () => {
  h = createHarness()
  gateCalls = []
  gateResult = 'passed'
  treeHash = 'tree_1'
  mergeBase = MERGE_BASE
  await seedRun(h)
  await setEntryCommand(COMMAND)
})

afterEach(() => h.cleanup())

async function setEntryCommand(command: string | null): Promise<void> {
  await h.mutateWorkstream((draft) => {
    const entryGate = draft.pipelineRun?.definition.stages.at(0)?.review?.entryGate
    if (entryGate) {
      entryGate.command = command
    }
  })
}

function deps(): ReviewStageDeps {
  return {
    ...REVIEW_STAGE_DEPS,
    cleanTreeHash: async () => treeHash,
    readMergeBase: async () => mergeBase,
    runGateCommands: async (input): Promise<RunGateCommandsResult> => {
      gateCalls.push(input)
      return {
        record: {
          id: 'gate_fake',
          kind: input.kind,
          memberKey: input.memberKey,
          base: input.base,
          head: input.head,
          commands: input.commands,
          result: gateResult,
          via: 'local',
          ciRunUrl: null,
          failedCommand: gateResult === 'passed' ? null : (input.commands.at(0) ?? null),
          outputTail: null,
          at: NOW
        },
        cacheUpdates:
          gateResult === 'passed'
            ? {
                [gateCacheKey('tree_1', COMMAND)]: {
                  status: 'passed',
                  exitCode: 0,
                  ranAt: NOW,
                  via: 'local',
                  ciRunUrl: null,
                  outputTail: null
                }
              }
            : {}
      }
    }
  }
}

function open(): Promise<void> {
  return openReviewStage(runtimeCtx(h), 'ws_1', 'review', deps())
}

function reviewState() {
  return h.getWorkstream().pipelineRun?.stages['review']?.review
}

async function seedCachedPass(tree: string): Promise<void> {
  await h.mutateWorkstream((draft) => {
    if (draft.pipelineRun) {
      draft.pipelineRun.gateCache = {
        [gateCacheKey(tree, COMMAND)]: {
          status: 'passed',
          exitCode: 0,
          ranAt: NOW,
          via: 'local',
          ciRunUrl: null,
          outputTail: null
        }
      }
    }
  })
}

describe('openReviewStage entry gate', () => {
  it('records the stage start, gates the member HEAD, and starts a full deep round 1', async () => {
    await open()

    expect(gateCalls).toHaveLength(1)
    expect(gateCalls.at(0)).toMatchObject({
      repoPath: h.apiDir,
      memberKey: MEMBER_API,
      kind: 'entry',
      commands: [COMMAND],
      head: HEAD
    })
    expect(reviewState()?.stageStartByMember).toEqual({ [MEMBER_API]: HEAD })
    expect(reviewState()?.entryGate).toMatchObject({ result: 'passed', memberKey: MEMBER_API })
    expect(reviewState()?.rounds).toMatchObject([
      { round: 1, mode: 'full', rangeBase: MERGE_BASE, rangeHead: HEAD }
    ])
    expect(h.launchedWorkers).toHaveLength(2)
    expect(h.launchedWorkers.at(0)?.brief).toContain('depth: deep')
  })

  it('falls back to the stage start when the merge-base cannot be resolved', async () => {
    mergeBase = null

    await open()

    expect(reviewState()?.rounds).toMatchObject([{ round: 1, rangeBase: HEAD }])
  })

  it('stores the gate cache a green run produced', async () => {
    await open()

    const cache = h.getWorkstream().pipelineRun?.gateCache ?? {}
    expect(Object.keys(cache)).toContain(gateCacheKey('tree_1', COMMAND))
  })

  it('reuses a cached pass for the same clean tree without running the gate', async () => {
    await seedCachedPass('tree_1')

    await open()

    expect(gateCalls).toHaveLength(0)
    expect(reviewState()?.entryGate).toMatchObject({ result: 'passed', commands: [COMMAND] })
    expect(reviewState()?.rounds).toHaveLength(1)
  })

  it('runs the gate when the tree differs from the cached one', async () => {
    await seedCachedPass('tree_old')

    await open()

    expect(gateCalls).toHaveLength(1)
  })

  it('holds with a commit-first signal and runs nothing while a changed member is dirty', async () => {
    await seedCachedPass('tree_1')
    treeHash = null

    await open()

    expect(gateCalls).toHaveLength(0)
    expect(h.launchedWorkers).toHaveLength(0)
    expect(reviewState()?.rounds).toEqual([])
    expect(reviewState()?.entryGate).toBeNull()
    const signal = h.signals.find((s) => s.signal.kind === 'stage-gate-failed')
    expect(signal?.signal.summary).toContain('Commit first')
    expect(signal?.signal.summary).toContain(MEMBER_API)
  })

  it('proceeds on a second open once the member is committed', async () => {
    treeHash = null
    await open()
    treeHash = 'tree_1'

    await open()

    expect(gateCalls).toHaveLength(1)
    expect(reviewState()?.rounds).toHaveLength(1)
  })

  it.each(['failed', 'check-error'] as const)(
    'holds the stage and wakes the orchestrator on a %s entry gate',
    async (result) => {
      gateResult = result

      await open()

      expect(h.launchedWorkers).toHaveLength(0)
      expect(reviewState()?.rounds).toEqual([])
      expect(reviewState()?.entryGate).toMatchObject({ result })
      expect(signalKinds(h)).toContain('stage-gate-failed')
    }
  )

  it('re-runs the gate on a second open while no round exists', async () => {
    gateResult = 'failed'
    await open()
    gateResult = 'passed'

    await open()

    expect(gateCalls).toHaveLength(2)
    expect(reviewState()?.entryGate).toMatchObject({ result: 'passed' })
    expect(reviewState()?.rounds).toHaveLength(1)
  })

  it('does nothing once a round exists', async () => {
    await open()

    await open()

    expect(gateCalls).toHaveLength(1)
    expect(h.launchedWorkers).toHaveLength(2)
  })

  it('reports a busy member as a check error instead of running over the lease', async () => {
    const release = h.lease.tryAcquire(MEMBER_API)

    await open()
    release?.()

    expect(gateCalls).toHaveLength(0)
    expect(reviewState()?.entryGate).toMatchObject({ result: 'check-error' })
    expect(h.launchedWorkers).toHaveLength(0)
  })
})

describe('openReviewStage with several changed members', () => {
  beforeEach(async () => {
    h.cleanup()
    h = createHarness({
      members: [member(MEMBER_API, 'repo-api'), member(MEMBER_WEB, 'repo-web')]
    })
    await seedRun(h)
    await setEntryCommand(COMMAND)
  })

  function member(workspaceKey: WorkspaceKey, repoIdentity: string): Member {
    return {
      hostId: 'local',
      workspaceKey,
      ownership: 'owned',
      repoIdentity,
      branch: 'you/qrk-91',
      addedAt: NOW,
      addedBy: 'orchestrator'
    }
  }

  it('gates every member and starts one round whose brief names each member range', async () => {
    await open()

    expect(gateCalls.map((call) => call.memberKey).toSorted()).toEqual([MEMBER_API, MEMBER_WEB])
    expect(reviewState()?.rounds).toHaveLength(1)
    expect(h.launchedWorkers).toHaveLength(2)
    for (const worker of h.launchedWorkers) {
      expect(worker.brief).toContain(`git diff ${MERGE_BASE}..${HEAD}`)
      expect(worker.brief).toContain(
        `${MEMBER_WEB} at ${h.webDir}: git diff ${MERGE_BASE}..head_web_1`
      )
      expect(worker.additionalDirectories).toEqual([h.webDir])
    }
    expect(reviewState()?.rounds.at(0)?.launch?.extraMembers).toEqual([
      {
        memberKey: MEMBER_WEB,
        memberPath: h.webDir,
        rangeBase: MERGE_BASE,
        rangeHead: 'head_web_1'
      }
    ])
  })

  it('holds without any gate when only one of the changed members is dirty', async () => {
    const dirtyOnly = {
      ...deps(),
      cleanTreeHash: async (path: string) => (path === h.webDir ? null : 'tree_1')
    }

    await openReviewStage(runtimeCtx(h), 'ws_1', 'review', dirtyOnly)

    expect(gateCalls).toHaveLength(0)
    expect(h.launchedWorkers).toHaveLength(0)
    expect(h.signals.find((s) => s.signal.kind === 'stage-gate-failed')?.signal.summary).toContain(
      MEMBER_WEB
    )
  })
})

describe('openReviewStage opening', () => {
  it('owns the transition from waiting to open on the review stage', async () => {
    await h.mutateWorkstream((draft) => {
      const run = draft.pipelineRun
      const state = run?.stages['review']
      if (run && state) {
        run.currentStageId = null
        state.status = 'waiting'
      }
    })

    await open()

    const run = h.getWorkstream().pipelineRun
    expect(run?.currentStageId).toBe('review')
    expect(run?.stages['review']).toMatchObject({ status: 'open', openedAt: expect.any(String) })
  })

  it('holds with a signal when no member has a local git workspace to review', async () => {
    h.cleanup()
    h = createHarness({
      members: [
        {
          hostId: 'local',
          workspaceKey: MEMBER_FOLDER,
          ownership: 'owned',
          repoIdentity: null,
          branch: null,
          addedAt: NOW,
          addedBy: 'orchestrator'
        }
      ]
    })
    await seedRun(h)

    await open()

    expect(gateCalls).toHaveLength(0)
    expect(h.launchedWorkers).toHaveLength(0)
    expect(signalKinds(h)).toContain('stage-gate-failed')
  })
})

describe('openReviewStage criteria', () => {
  async function wireInputs(
    output: { path: string } | null,
    prior: { handoffNote: string | null }
  ): Promise<void> {
    await h.mutateWorkstream((draft) => {
      const run = draft.pipelineRun
      const review = run?.definition.stages.at(0)
      if (!run || !review) {
        return
      }
      const upstream = makeStage({ id: 'upstream', name: 'Upstream' })
      run.definition.stages.unshift(upstream)
      run.stages['upstream'] = {
        ...createEmptyStageState('upstream'),
        status: 'passed',
        handoffNote: prior.handoffNote,
        outputs: output ? { taskContracts: output.path } : {}
      }
      review.inputs = [{ stageId: 'upstream', output: 'taskContracts' }]
    })
  }

  it('uses the task contracts an earlier stage published, verbatim', async () => {
    const path = join(h.homeDir, 'task-contracts.json')
    writeFileSync(path, '[{"id":"T1","contract":"CONTRACT-TEXT"}]')
    writeFileSync(join(h.homeDir, 'logic.md'), 'LOGIC-SPEC-TEXT')
    await wireInputs({ path }, { handoffNote: 'UPSTREAM-HANDOFF' })

    await open()

    const brief = h.launchedWorkers.at(0)?.brief ?? ''
    expect(brief).toContain('[{"id":"T1","contract":"CONTRACT-TEXT"}]')
    expect(brief).not.toContain('LOGIC-SPEC-TEXT')
    expect(brief).not.toContain('UPSTREAM-HANDOFF')
  })

  it('falls back to the specs and the previous handoff note after a plain stage (SC-8)', async () => {
    writeFileSync(join(h.homeDir, 'logic.md'), 'LOGIC-SPEC-TEXT')
    writeFileSync(join(h.homeDir, 'tech.md'), 'TECH-SPEC-TEXT')
    await wireInputs(null, { handoffNote: 'FIX-HANDOFF-NOTE' })

    await open()

    const brief = h.launchedWorkers.at(0)?.brief ?? ''
    expect(brief).toContain('LOGIC-SPEC-TEXT')
    expect(brief).toContain('TECH-SPEC-TEXT')
    expect(brief).toContain('FIX-HANDOFF-NOTE')
    expect(reviewState()?.rounds.at(0)).toMatchObject({ rangeBase: MERGE_BASE })
    expect(brief).toContain(`git diff ${MERGE_BASE}..${HEAD}`)
  })

  it('falls back when the published contracts file cannot be read', async () => {
    writeFileSync(join(h.homeDir, 'logic.md'), 'LOGIC-SPEC-TEXT')
    await wireInputs({ path: join(h.homeDir, 'missing.json') }, { handoffNote: null })

    await open()

    expect(h.launchedWorkers.at(0)?.brief).toContain('LOGIC-SPEC-TEXT')
  })
})
