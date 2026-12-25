import { readFileSync } from 'node:fs'
import type { ResourceProviderFrame, ResourceView } from '@quirky/plugin-sdk'
import { applyResourceFrame, readProviderFrame } from '@quirky/plugin-sdk/live-resources'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { runsChangesResult, runsGetResult, runsListResult } from '../contracts/pipelines-exports-v1'
import { reportRunChanges } from '../worker-live-runs'
import { RECENT_RUNS_KEY, RECENT_RUNS_LIMIT } from './live-recent-runs'
import { USAGE_LATE_MS } from './live-run-frames'
import { liveStageKey } from './live-run-records'
import {
  PROJECT,
  recordedRuns,
  RUN,
  SESSION,
  STARTED_AT,
  type RecordedRuns
} from './recorded-run-fixture'
import { exportRunDetailV1 } from './run-history'
import { usageSessionKeys } from './usage-cost-rollup'

const manifest = z
  .object({
    contributes: z.object({
      liveResources: z.array(
        z.object({
          type: z.string(),
          keyspace: z.number(),
          versions: z.tuple([z.object({ schema: z.literal(1), fields: z.array(z.string()) })])
        })
      )
    })
  })
  .parse(JSON.parse(readFileSync(new URL('../../quirky-plugin.json', import.meta.url), 'utf8')))
const STAGE = liveStageKey(RUN, 0)

let recorded: RecordedRuns
beforeEach(() => {
  recorded = recordedRuns()
})
afterEach(() => {
  recorded.store.close()
})

/** Holds a view the way a reader does, after the host's own check of the declared fields. */
function reader(type: string, key = RUN) {
  const declared = manifest.contributes.liveResources.find((entry) => entry.type === type)
  if (!declared) {
    throw new Error(type)
  }
  const [{ fields }] = declared.versions
  const resource = { provider: 'quirky.pipelines', type, key, projectKey: PROJECT }
  let view: ResourceView | null = null
  return {
    view(): ResourceView {
      if (!view) {
        throw new Error('no view')
      }
      return view
    },
    read(): Extract<ResourceProviderFrame, { kind: 'snapshot' | 'change' }> {
      const since = view?.cursor ?? null
      const answer = recorded.read(type, key, since)
      const reading = readProviderFrame(answer, { schema: 1, fields, since })
      if (!reading.ok || reading.frame.kind === 'missing') {
        throw new Error(reading.ok ? 'missing' : reading.reason)
      }
      const { frame } = reading
      const { keyspace } = declared
      const address = { ...resource, version: 1, hostId: 'local', keyspace, schema: 1 }
      const envelope = { contract: 1, address, expiresAt: STARTED_AT + 60_000 }
      const next = applyResourceFrame(view, { ...envelope, ...frame }, { resource, schemas: [1] })
      if (next.status !== 'updated') {
        throw new Error(next.reason)
      }
      view = next.view
      return frame
    }
  }
}

function changedIds(frame: ResourceProviderFrame): string[] {
  if (frame.kind !== 'change') {
    throw new Error(frame.kind)
  }
  return frame.changed.map(({ id }) => id)
}

const PASS_BUILD = () =>
  recorded.update((run, at) => {
    Object.assign(run.stages.build!, { status: 'passed', finishedAt: at })
    Object.assign(run.stages.review!, { status: 'open', openedAt: at })
    run.currentStageId = 'review'
  })

describe('following a run', () => {
  it('brings every reader to the same state as a fresh read after each change', () => {
    const readers = [
      { type: 'run', key: RUN },
      { type: 'run-status', key: RUN },
      { type: 'run-stage', key: STAGE },
      { type: 'run-cost', key: RUN },
      { type: 'run-verification', key: RUN },
      { type: 'recent-runs', key: RECENT_RUNS_KEY }
    ].map(({ type, key }) => ({ type, key, held: reader(type, key) }))
    readers.forEach(({ held }) => held.read())
    const steps: [string, () => void, string | null][] = [
      ['a stage update', PASS_BUILD, null],
      ['a review', () => recorded.review('c0ffee'), null],
      ['a review of a newer commit', () => recorded.review('beef00'), null],
      ['a first cost', () => recorded.usage('1000', 1), '1000'],
      ['the end and the archive', () => recorded.archive(), '1000'],
      ['a late correction', () => recorded.usage('4500', 2), '4500'],
      ['the same sample again', () => recorded.usage('4500', 2), '4500'],
      ['an older copy of the sample', () => recorded.usage('1000', 1), '4500']
    ]
    for (const [step, change, micros] of steps) {
      change()
      for (const { type, key, held } of readers) {
        held.read()
        const fresh = reader(type, key)
        fresh.read()
        expect(held.view().records, `${type} after ${step}`).toEqual(fresh.view().records)
      }
      const detail = recorded.history.getRunDetail(PROJECT, RUN)
      expect(detail?.run.cost.micros, step).toBe(micros)
      expect(readers[0].held.view().records.get('run')).toMatchObject({
        status: detail?.run.status,
        archivedAt: detail?.run.archivedAt,
        cost: detail?.run.cost
      })
      expect(readers[2].held.view().records.get('stage')).toMatchObject({
        cost: detail?.stages[0]?.cost
      })
      expect(readers[3].held.view().records.get('cost')).toMatchObject({ cost: detail?.run.cost })
    }
  })

  it('sends only the parts that changed', () => {
    const held = reader('run')
    held.read()
    recorded.update((run) => {
      run.stages.review!.round = 1
    })
    expect(changedIds(held.read())).toEqual(['run', 'stage.1'])
    expect(changedIds(held.read())).toEqual([])
  })

  it('moves the position for a correction that writes no run event, and not for a replay', () => {
    recorded.usage('1000', 1)
    recorded.archive()
    const held = reader('run')
    held.read()
    const events = recorded.history.listRunChanges(PROJECT).events.length
    recorded.usage('4500', 2)
    expect(changedIds(held.read())).toEqual(['run', 'stage.0'])
    expect(recorded.history.listRunChanges(PROJECT).events).toHaveLength(events)

    const { revision } = held.view().cursor
    recorded.usage('4500', 2)
    recorded.usage('1000', 1)
    expect(held.read().cursor.revision).toBe(revision)
  })

  const usageAs = (projectKey: string) => () =>
    recorded.usage('4500', 1, {
      projectKey,
      sampleId: 'usage_2',
      sessionId: usageSessionKeys(SESSION, [projectKey])[1]!,
      capturedAt: STARTED_AT + 120_000
    })
  it.each([
    ['usage that the host names by digest', usageAs(PROJECT), '4500'],
    ['usage reported after the repository moved project', usageAs('project:p2'), '4500'],
    ['a later run that resumes the session', () => recorded.add('run_resumed'), null]
  ])('moves the position for %s', (_change, change, micros) => {
    recorded.usage('1000', 1)
    const held = reader('run')
    held.read()
    change()
    expect(changedIds(held.read())).toEqual(['run', 'stage.0'])
    expect(held.view().records.get('run')).toMatchObject({ cost: { micros } })
    expect(held.view().records.get('stage.0')).toMatchObject({ cost: { micros } })
  })

  it('replaces a view whose cursor this database cannot continue', () => {
    const held = reader('run')
    held.read()
    const { cursor } = held.view()
    const read = (since: typeof cursor) => recorded.read('run', RUN, since)
    expect(read({ ...cursor, epoch: 'another-database' })).toMatchObject({
      kind: 'snapshot',
      reset: 'epoch_changed',
      cursor
    })
    expect(read({ ...cursor, revision: cursor.revision + 1 })).toMatchObject({
      kind: 'snapshot',
      reset: 'cursor_ahead'
    })
  })

  it('pages a long stage, and reports each page', () => {
    recorded.changes.length = 0
    recorded.update((run) => {
      const { sessions } = run.stages.build!
      const [first] = sessions
      for (let index = 1; index <= 60; index += 1) {
        sessions.push({ ...first!, sessionId: `session_${index}` })
      }
    })
    const sessionIds = (page: number) => {
      const held = reader('run-stage', liveStageKey(RUN, 0, page))
      held.read()
      return z
        .object({
          totals: z.object({ sessions: z.literal(61) }),
          sessions: z.array(z.looseObject({ sessionId: z.string() }))
        })
        .parse(held.view().records.get('stage'))
        .sessions.map(({ sessionId }) => sessionId)
    }
    expect(sessionIds(0)).toHaveLength(50)
    expect(sessionIds(1)).toHaveLength(11)
    expect(sessionIds(1).at(-1)).toBe('session_60')
    expect(new Set([...sessionIds(0), ...sessionIds(1)]).size).toBe(61)
    const v1 = recorded.history.getRunDetail(PROJECT, RUN)?.stages[0]?.sessions
    expect(v1).toHaveLength(50)
    expect(v1?.at(-1)?.sessionId).toBe('session_60')
    for (const key of [liveStageKey(RUN, 0, 2), `${STAGE}.0`, `${STAGE}.01`, `${STAGE}.x`]) {
      expect(recorded.read('run-stage', key, null), key).toEqual({ kind: 'missing' })
    }

    const reported: string[] = []
    const changed = async ({ type, key }: { type: string; key: string }) => {
      reported.push(`${type}:${key}`)
      return null
    }
    reportRunChanges({ liveResources: { changed } }, recorded.changes)
    expect(reported.filter((signal) => signal.startsWith('run-stage'))).toEqual([
      `run-stage:${STAGE}`,
      `run-stage:${STAGE}.1`
    ])
    expect(reported).toContain(`recent-runs:${RECENT_RUNS_KEY}`)
  })

  it('leaves the position and the report alone when a commit rolls back', () => {
    const held = reader('run')
    const { cursor } = held.read()
    const reports = recorded.changes.length
    expect(() =>
      recorded.store.transaction(() => {
        recorded.history.appendRunEvent(PROJECT, RUN, 9, 'stopped', 'later')
        throw new Error('lost')
      })
    ).toThrow('lost')
    expect(held.read().cursor).toEqual(cursor)
    expect(recorded.changes).toHaveLength(reports)
  })

  it('names the run event to read on from, and keeps the v1 answers valid', () => {
    const held = reader('run')
    held.read()
    const { lastEventId } = held.view().records.get('run') ?? {}
    PASS_BUILD()
    recorded.usage('1000', 1)
    const page = recorded.history.listRunChanges(PROJECT, { cursor: String(lastEventId) })
    expect(runsChangesResult.parse(page).events).toMatchObject([{ runId: RUN, revision: 2 }])
    const detail = exportRunDetailV1(recorded.history.getRunDetail(PROJECT, RUN)!)
    expect(runsGetResult.parse(detail).run.revision).toBe(2)
    expect(runsListResult.parse(recorded.history.listRuns(PROJECT)).runs).toHaveLength(1)
  })
})

describe('the list of recent runs', () => {
  const recent = () => reader('recent-runs', RECENT_RUNS_KEY)

  it('says where each run is, and what it waits for', () => {
    recorded.update((run, at) => {
      Object.assign(run.stages.build!, { status: 'passed', finishedAt: at })
      Object.assign(run.stages.review!, { status: 'open', openedAt: at })
      run.currentStageId = 'review'
    })
    const held = recent()
    held.read()
    expect([...held.view().records]).toEqual([
      [
        'recent.0',
        {
          runId: RUN,
          pipelineName: 'Feature',
          oneOff: false,
          status: 'running',
          stageName: 'Review',
          pendingDecision: null,
          progress: { done: 1, total: 2 },
          startedAt: new Date(STARTED_AT).toISOString(),
          updatedAt: new Date(STARTED_AT + 60_000).toISOString(),
          finishedAt: null
        }
      ]
    ])
  })

  it('keeps the newest runs when older ones drop off, without a reader holding both', () => {
    const held = recent()
    held.read()
    for (let index = 0; index < RECENT_RUNS_LIMIT; index += 1) {
      recorded.add(`run_later_${String(index).padStart(2, '0')}`)
      held.read()
    }
    recorded.update((run) => {
      run.stages.build!.round = 1
    })
    held.read()
    const listed = [...held.view().records.values()].map(({ runId }) => runId)
    expect(listed).toHaveLength(RECENT_RUNS_LIMIT)
    expect(new Set(listed).size).toBe(RECENT_RUNS_LIMIT)
    expect(listed[0]).toBe(RUN)
    expect(listed).not.toContain('run_later_00')
  })

  it('shows neither costs nor another project, and is empty before the first run', () => {
    const held = recent()
    const { cursor } = held.read()
    recorded.usage('1000', 1)
    recorded.add('run_elsewhere', 'project:p2')
    expect(held.read().cursor).toEqual(cursor)
    expect(
      recorded.read('recent-runs', RECENT_RUNS_KEY, null, { inProject: 'project:p3' })
    ).toMatchObject({ kind: 'snapshot', cursor: { revision: 0 }, records: [] })
    expect(recorded.read('recent-runs', RUN, null)).toEqual({ kind: 'missing' })
  })
})

describe('what a reader may learn', () => {
  it('answers a reader without costs exactly as if the cost had not changed', () => {
    const later = STARTED_AT + USAGE_LATE_MS * 2
    const read = () => recorded.read('run-status', RUN, null, { now: later })
    const before = read()
    const reports = recorded.changes.length
    recorded.usage('1000', 1)
    recorded.usage('4500', 2, { quality: 'partial' })
    expect(read()).toEqual(before)
    expect(JSON.stringify(before)).not.toMatch(/cost|micros|usage|partial|degraded/)
    const reported = recorded.changes.slice(reports)
    expect(reported.length).toBeGreaterThan(0)
    expect(reported.every(({ hasProgress }) => !hasProgress)).toBe(true)
  })

  it('keeps verification readers from learning about costs, and cost readers about progress', () => {
    const [verification, cost] = [reader('run-verification'), reader('run-cost')]
    const before = [verification.read(), cost.read()].map(({ cursor }) => cursor.revision)
    recorded.usage('1000', 1)
    expect(verification.read().cursor.revision).toBe(before[0])
    const { revision } = cost.read().cursor
    expect(revision).toBeGreaterThan(before[1])
    PASS_BUILD()
    expect(cost.read().cursor.revision).toBe(revision)
    expect(verification.read().cursor.revision).toBe(reader('run-status').read().cursor.revision)
  })

  it.each([
    ['stale', { applicability: 'stale', reasons: ['input_changed'] }],
    ['unverified', { applicability: 'unavailable', reasons: ['input_unavailable'] }],
    ['unverified', null]
  ] as const)('calls a pass %s when the engine last said %j of it', (outcome, said) => {
    recorded.review('c0ffee')
    const held = reader('run-verification')
    held.read()
    recorded.update((run, at) => {
      const review = run.stages.review!
      review.applicability = said
        ? { service: { applicability: said.applicability, reasons: [...said.reasons], at } }
        : undefined
    })
    held.read()
    expect(held.view().records.get('stage.1')).toMatchObject({ checks: [{ outcome }] })
  })

  it('shares what a gate found last, without a place, a command or an unproven pass', () => {
    recorded.review('c0ffee')
    const held = reader('run-verification')
    held.read()
    expect(held.view().records.get('stage.0')).toMatchObject({
      check: null,
      checks: [],
      hasNewerWork: true
    })
    expect(held.view().records.get('stage.1')).toMatchObject({
      check: 'reviewer',
      checks: [{ hostId: 'local', outcome: 'verified', digest: 'c0ffee' }],
      hasNewerWork: false
    })

    recorded.update((run, at) => {
      const { gateResults } = run.stages.review!
      const [first] = gateResults
      gateResults.push(
        { ...first!, hostId: 'ssh:olivia@build-box', reason: 'reviewer_pass_relayed', at },
        { ...first!, inputFingerprint: null, at }
      )
    })
    const text = JSON.stringify(held.read())
    expect(held.view().records.get('stage.1')).toMatchObject({
      checks: [{ outcome: 'unverified' }, { outcome: 'unverified', digest: null }]
    })
    expect(text).not.toMatch(/srv|private|olivia|build-box|diagnostic/)

    const startSession = (role: 'check' | 'fix') => {
      recorded.update(({ stages: { build, review } }, at) =>
        review!.sessions.push({ ...build!.sessions[0]!, role, startedAt: at })
      )
      held.read()
      return held.view().records.get('stage.1')
    }
    expect(startSession('check')).toMatchObject({ hasNewerWork: false })
    expect(startSession('fix')).toMatchObject({ hasNewerWork: true })
  })

  it('says when costs are missing or late instead of passing them off as current', () => {
    expect(recorded.read('run', RUN, null)).toMatchObject({
      coverage: { state: 'partial', missing: ['cost.micros'] },
      health: { state: 'healthy' }
    })
    recorded.usage('1000', 1)
    expect(recorded.read('run', RUN, null, { now: STARTED_AT + USAGE_LATE_MS + 1 })).toMatchObject({
      coverage: { state: 'complete' },
      health: { state: 'degraded', reason: 'usage_late' }
    })
  })

  it('gives another project the answer it gives for a run that never existed', () => {
    recorded.add('run_elsewhere', 'project:p2')
    expect(recorded.read('run', 'run_elsewhere', null)).toEqual({ kind: 'missing' })
    expect(recorded.read('run', 'run_never', null)).toEqual({ kind: 'missing' })
    expect(recorded.read('run-stage', liveStageKey('run_elsewhere', 0), null)).toEqual({
      kind: 'missing'
    })
    expect(recorded.read('run-stage', liveStageKey(RUN, 2), null)).toEqual({ kind: 'missing' })
    expect(recorded.read('run-status', STAGE, null)).toEqual({ kind: 'missing' })
  })

  it('starts positions at the same place whatever other runs and projects did', () => {
    const quiet = recordedRuns()
    try {
      for (let index = 0; index < 5; index += 1) {
        recorded.add(`run_${index}`, 'project:p2')
      }
      PASS_BUILD()
      quiet.update((run, at) =>
        Object.assign(run.stages.build!, { status: 'passed', finishedAt: at })
      )
      const revisionOf = (frame: ResourceProviderFrame) =>
        frame.kind === 'missing' ? null : frame.cursor.revision
      recorded.add('run_probe')
      quiet.add('run_probe')
      expect(revisionOf(recorded.read('run', 'run_probe', null))).toBe(
        revisionOf(quiet.read('run', 'run_probe', null))
      )
    } finally {
      quiet.store.close()
    }
  })

  it('puts no path or secret into the open stage', () => {
    recorded.update((run, at) => {
      run.stages.build!.gateResults.push({
        memberKey: 'attached:0:worktree:repo::/srv/private/checkout',
        hostId: 'local',
        check: 'tests-pass',
        command: null,
        outcome: 'failed',
        reason: 'failed',
        diagnostic: 'token=supersecret123',
        inputFingerprint: null,
        attempt: 1,
        round: 0,
        at
      })
    })
    const held = reader('run-stage', STAGE)
    const text = JSON.stringify(held.read())
    expect(text).not.toMatch(/srv|private|supersecret/)
    const stage = z
      .object({
        totals: z.object({ checks: z.number(), sessions: z.number() }),
        checks: z.tuple([z.object({ memberId: z.string(), diagnostic: z.string() })]),
        sessions: z.tuple([z.object({ memberId: z.string() })])
      })
      .parse(held.view().records.get('stage'))
    expect(stage.totals).toEqual({ checks: 1, sessions: 1 })
    expect(stage.checks[0].memberId).toBe(stage.sessions[0].memberId)
  })
})
