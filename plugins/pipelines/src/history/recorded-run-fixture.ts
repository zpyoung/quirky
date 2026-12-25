import type { AgentUsageSample, ResourceCursor, ResourceProviderFrame } from '@quirky/plugin-sdk'
import { pipelineDefinitionSchema } from '../domain/pipeline-schema'
import { createInitialStagesMap, type PipelineRunRecord } from '../engine/run-state'
import { PipelineRunStore } from '../engine/run-store'
import { PipelinesDb } from '../store/pipelines-db'
import type { RunLiveChange } from '../store/run-live-positions'
import { readLiveRun } from './live-run-frames'
import { LIVE_RUN_TYPES } from './live-run-records'

export const PROJECT = 'project:p1'
export const RUN = 'run_followed'
export const SESSION = 'session_build'
const MEMBER_KEY = 'attached:0:worktree:repo::/srv/private/checkout'
export const STARTED_AT = Date.parse('2026-12-14T00:00:00.000Z')

const definition = pipelineDefinitionSchema.parse({
  id: 'feature',
  name: 'Feature',
  stages: [
    { id: 'build', name: 'Build', gate: { kind: 'approval' } },
    { id: 'review', name: 'Review', gate: { kind: 'reviewer' } }
  ]
})

function runRecord(projectKey: string, runId: string): PipelineRunRecord {
  const at = new Date(STARTED_AT).toISOString()
  const stages = createInitialStagesMap(definition)
  stages.build = {
    ...stages.build!,
    status: 'open',
    openedAt: at,
    sessions: [
      {
        sessionId: SESSION,
        role: 'work',
        memberKey: MEMBER_KEY,
        hostId: 'local',
        surface: 'terminal',
        agent: 'claude',
        model: null,
        family: null,
        castReason: 'default',
        round: null,
        attempt: 1,
        relaunchOf: null,
        taintedAsAuthor: false,
        startedAt: at,
        endedAt: null,
        outcome: 'running'
      }
    ]
  }
  return {
    projectKey,
    runId,
    scopeId: 'ws_1',
    pipelineId: definition.id,
    pipelineName: definition.name,
    definitionRevision: 1,
    definitionDigest: 'a'.repeat(64),
    definition,
    oneOff: null,
    status: 'running',
    currentStageId: 'build',
    revision: 1,
    scopeEpoch: 1,
    membershipRevision: 1,
    lease: null,
    stages,
    authorSessionIds: [],
    authorFamiliesByMember: {},
    orchestratorUnresponsiveSince: null,
    rewakeSentAt: null,
    startedAt: at,
    updatedAt: at,
    finishedAt: null,
    archivedAt: null
  }
}

export function usageSample(
  micros: string,
  revision: number,
  change: Partial<AgentUsageSample> = {}
): AgentUsageSample {
  return {
    sampleId: 'usage_1',
    cursor: 'usage_1',
    sessionId: SESSION,
    projectKey: PROJECT,
    workspaceId: null,
    agent: 'claude',
    model: null,
    revision,
    capturedAt: STARTED_AT + 60_000,
    micros,
    currency: 'USD',
    quality: 'reported',
    ...change
  }
}

/** The real store with one run in it, and what each commit reported as changed. */
export function recordedRuns(
  options: {
    projectKey?: string
    directory?: string
    onRunChanges?: (changes: RunLiveChange[]) => void
  } = {}
) {
  const { projectKey = PROJECT, directory, onRunChanges } = options
  const changes: RunLiveChange[] = []
  const store = new PipelinesDb(directory ?? ':memory:', {
    inMemory: directory === undefined,
    onRunChanges: (latest) => {
      changes.push(...latest)
      onRunChanges?.(latest)
    }
  })
  const runs = new PipelineRunStore(store)
  const { history } = runs
  runs.commitRun(runRecord(projectKey, RUN))
  let minutes = 0
  return {
    store,
    runs,
    history,
    changes,
    add: (runId: string, inProject = projectKey) => runs.commitRun(runRecord(inProject, runId)),
    /** Commits one more revision of the run, the way the engine does. */
    update(change: (run: PipelineRunRecord, at: string) => void) {
      const run = runs.getRun(projectKey, RUN)
      if (!run) {
        throw new Error('not_found')
      }
      minutes += 1
      const at = new Date(STARTED_AT + minutes * 60_000).toISOString()
      const { revision } = run
      change(run, at)
      runs.commitRun({ ...run, revision: revision + 1, updatedAt: at }, revision)
    },
    /** Ends the run and archives it in the same commit, as a finished one-off run does. */
    archive() {
      this.update((run, at) => {
        Object.assign(run.stages.build!, { status: 'passed', finishedAt: at })
        Object.assign(run.stages.review!, { status: 'passed', finishedAt: at })
        Object.assign(run, {
          status: 'completed',
          currentStageId: null,
          finishedAt: at,
          archivedAt: at
        })
      })
    },
    /** Records what the reviewer said about a commit, with the proof that the engine saves for a pass. */
    review(digest: string, outcome: 'verified' | 'failed' = 'verified') {
      this.update((run, at) => {
        const review = run.stages.review!
        const { attempts, round } = review
        review.gateResults = [
          {
            memberKey: MEMBER_KEY,
            hostId: 'local',
            check: 'reviewer',
            command: null,
            outcome,
            reason: outcome === 'verified' ? 'reviewer_passed' : 'reviewer_failed',
            diagnostic: `Read ${MEMBER_KEY}`,
            inputFingerprint: digest,
            attempt: attempts + 1,
            round,
            at
          }
        ]
        delete review.applicability
        if (outcome === 'verified') {
          review.applicability = { [MEMBER_KEY]: { applicability: 'applies', reasons: [], at } }
        }
      })
    },
    usage: (micros: string, revision: number, change: Partial<AgentUsageSample> = {}) =>
      history.usage.save(change.projectKey ?? projectKey, [
        usageSample(micros, revision, { projectKey, ...change })
      ]),
    read(
      typeName: string,
      key: string,
      since: ResourceCursor | null,
      { inProject = projectKey, now = STARTED_AT } = {}
    ): ResourceProviderFrame {
      const type = LIVE_RUN_TYPES.find((candidate) => candidate === typeName)
      if (!type) {
        throw new Error(typeName)
      }
      return readLiveRun(store, history, inProject, { type, key, schema: 1, since }, now)
    }
  }
}
export type RecordedRuns = ReturnType<typeof recordedRuns>
