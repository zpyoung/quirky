import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fixtureRun, fixtureStage, RunHistoryFixture } from '../contracts/run-history-fixture'
import { buildOverview } from '../overview/run-overview'
import { createPipelineRunClient } from '../pipeline-run-client'
import { EvaluationsDb } from '../store/evaluations-db'
import { RunObservations } from '../store/run-observations'
import { syncRunHistory } from './run-history-sync'

const first = 'project:p1'
const second = 'folder:p2'
const minute = 60_000

let directory: string
let db: EvaluationsDb
let observations: RunObservations
let provider: RunHistoryFixture
let clock: number

function open() {
  db = new EvaluationsDb(directory)
  observations = new RunObservations(db)
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'evaluations-sync-'))
  provider = new RunHistoryFixture()
  clock = Date.parse('2026-08-02T00:00:00.000Z')
  open()
})
afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

const sync = (projectKey = first) =>
  syncRunHistory({
    observations,
    client: createPipelineRunClient({ send: provider.send }, Date.now() + 10_000),
    projectKey,
    now: () => clock
  })
const at = (offset: number) =>
  new Date(Date.parse('2026-08-01T10:00:00.000Z') + offset).toISOString()
const overview = (projectKey = first) =>
  buildOverview(observations.runs(projectKey), {}, clock, 500)

function commitMany(count: number, projectKey = first) {
  for (let index = 0; index < count; index += 1) {
    provider.commit(
      projectKey,
      fixtureRun(`run-${String(index).padStart(3, '0')}`, { updatedAt: at(index * minute) })
    )
  }
}

describe('observing pipeline runs', () => {
  it('keeps two projects with the same run and event IDs apart', async () => {
    provider.commit(first, fixtureRun('run-1', { pipelineName: 'Feature' }))
    provider.commit(
      second,
      fixtureRun('run-1', { pipelineName: 'Bug fix', status: 'completed', revision: 4 })
    )
    await sync(first)
    await sync(second)

    expect(observations.run(first, 'run-1')).toMatchObject({
      pipelineName: 'Feature',
      status: 'running',
      revision: 1
    })
    expect(observations.run(second, 'run-1')).toMatchObject({
      pipelineName: 'Bug fix',
      status: 'completed',
      revision: 4
    })
    observations.deleteProject(first)
    expect(observations.runs(first)).toEqual([])
    expect(observations.runs(second)).toHaveLength(1)
    expect(observations.stages(second, 'run-1')).toHaveLength(1)
  })

  it('reads every page, then resumes from the last event instead of the end-of-feed null', async () => {
    commitMany(130)
    expect(await sync()).toEqual({ state: 'ok', complete: true })
    expect(overview().measures.runs).toBe(130)
    expect(observations.observation(first).event_cursor).toBe('event-130')

    provider.requests.length = 0
    provider.commit(first, fixtureRun('run-new', { updatedAt: at(200 * minute) }))
    await sync()
    expect(overview().measures.runs).toBe(131)
    const changes = provider.requests.filter(({ name }) => name === 'runs.changes')
    expect(changes[0]?.cursor).toBe('event-130')
    expect(changes.every(({ cursor }) => cursor !== undefined)).toBe(true)
  })

  it('keeps a run that starts and finishes while the backfill is being read', async () => {
    commitMany(30)
    let listed = 0
    provider.onRequest = ({ name }) => {
      if (name === 'runs.list' && (listed += 1) === 2) {
        provider.commit(first, fixtureRun('run-gap', { updatedAt: at(90 * minute) }))
        provider.commit(
          first,
          fixtureRun('run-000', {
            status: 'completed',
            revision: 2,
            updatedAt: at(91 * minute),
            finishedAt: at(91 * minute)
          })
        )
      }
    }
    await sync()
    expect(overview().measures.runs).toBe(31)
    expect(observations.run(first, 'run-gap')?.detailState).toBe('loaded')
    expect(observations.run(first, 'run-000')).toMatchObject({ status: 'completed', revision: 2 })
  })

  it('repeats a page after a crash that stored neither its events nor its position', async () => {
    commitMany(3)
    db.db.exec(`CREATE TRIGGER crash BEFORE UPDATE OF event_cursor ON project_observation
                BEGIN SELECT RAISE(ABORT, 'crashed'); END`)
    await expect(sync()).rejects.toThrow('crashed')
    db.close()
    open()
    expect(observations.observation(first).event_cursor).toBeNull()
    expect(observations.unresolvedRuns(first)).toBe(0)

    db.db.exec('DROP TRIGGER crash')
    await sync()
    expect(overview().measures.runs).toBe(3)
    expect(observations.observation(first).event_cursor).toBe('event-3')
  })

  it('ignores repeated events and never lets an older revision replace a newer one', async () => {
    const finished = fixtureRun('run-1', {
      status: 'completed',
      revision: 3,
      finishedAt: at(minute),
      updatedAt: at(minute)
    })
    provider.commit(first, finished)
    await sync()
    provider.requests.length = 0

    const [event] = provider.history(first).events
    if (!event) {
      throw new Error('Expected the fixture event')
    }
    observations.commitEvents(first, [
      { ...event, eventId: 'late', cursor: 'late', revision: 1, status: 'running' },
      event
    ])
    observations.commitRuns(first, [fixtureRun('run-1')])
    await sync()

    expect(observations.runs(first)).toMatchObject([{ status: 'completed', revision: 3 }])
    expect(provider.requests.some(({ name }) => name === 'runs.get')).toBe(false)
  })

  it('reads the whole feed again after a stale position and keeps runs Pipelines no longer lists', async () => {
    commitMany(2)
    await sync()
    const history = provider.history(first)
    history.events.length = 0
    history.runs.clear()
    provider.commit(first, fixtureRun('run-after-reset'))
    history.events[0] = {
      eventId: 'fresh-1',
      cursor: 'fresh-1',
      runId: 'run-after-reset',
      revision: 1,
      status: 'running',
      at: at(0)
    }

    expect(await sync()).toEqual({ state: 'ok', complete: true })
    expect(observations.runs(first).map(({ runId }) => runId)).toEqual([
      'run-000',
      'run-001',
      'run-after-reset'
    ])
    expect(observations.observation(first).event_cursor).toBe('fresh-1')
  })

  it('applies a late charge to a completed run without an event or another run', async () => {
    commitMany(40)
    provider.commit(
      first,
      fixtureRun('run-000', {
        status: 'completed',
        revision: 2,
        finishedAt: at(minute),
        updatedAt: at(minute)
      })
    )
    await sync()
    const events = observations.observation(first).event_cursor
    provider.chargeLate(first, 'run-000', {
      currency: 'USD',
      micros: '1250000',
      quality: 'reported'
    })
    clock += 31 * minute
    await sync()

    expect(observations.run(first, 'run-000')).toMatchObject({
      revision: 2,
      cost: { currency: 'USD', micros: '1250000', quality: 'reported' }
    })
    expect(overview().measures).toMatchObject({
      runs: 40,
      cost: { totals: [{ currency: 'USD', micros: '1250000' }], quality: 'partial', unpriced: 39 }
    })
    expect(observations.observation(first).event_cursor).toBe(events)
  })

  it('agrees with a fresh backfill after changes were coalesced while it was away', async () => {
    commitMany(3)
    await sync()
    for (const revision of [2, 3, 4]) {
      provider.commit(
        first,
        fixtureRun('run-001', {
          revision,
          status: revision === 4 ? 'completed' : 'running',
          updatedAt: at(revision * minute),
          finishedAt: revision === 4 ? at(revision * minute) : null
        })
      )
    }
    await sync()
    const followed = observations.runs(first)
    observations.deleteProject(first)
    observations.setObserving(first, true)
    await sync()
    expect(observations.runs(first)).toEqual(followed)
  })

  it('says when a run was removed, is too large or may have dropped records', async () => {
    const decision = {
      id: 'decision',
      kind: 'approval',
      state: 'settled',
      by: 'owner',
      at: at(0),
      round: 1,
      optionId: 'approve'
    }
    provider.commit(first, fixtureRun('run-full'), [
      fixtureStage({ decisions: Array.from({ length: 50 }, () => decision) })
    ])
    provider.commit(first, fixtureRun('run-large'))
    provider.commit(first, fixtureRun('run-gone'))
    provider.history(first).runs.delete('run-gone')
    const { send } = provider
    await syncRunHistory({
      observations,
      client: createPipelineRunClient(
        {
          send: async (request) => {
            if (request.name === 'runs.get' && request.input.runId === 'run-large') {
              throw new Error('payload_too_large')
            }
            return send(request)
          }
        },
        Date.now() + 10_000
      ),
      projectKey: first,
      now: () => clock
    })

    expect(observations.run(first, 'run-full')).toMatchObject({
      detailState: 'loaded',
      detailTruncated: true,
      interventions: 50
    })
    expect(observations.run(first, 'run-large')).toMatchObject({
      detailState: 'too_large',
      interventions: null
    })
    expect(observations.unresolvedRuns(first)).toBe(1)
    expect(overview().measures.interventions).toEqual({ count: 50, counted: 0, uncounted: 2 })
  })

  it('fills in the purpose and the records version 1 left out once Pipelines has version 2', async () => {
    const [check] = fixtureStage().checks
    if (!check) {
      throw new Error('Expected the fixture check')
    }
    const recent = fixtureStage({ checks: Array.from({ length: 50 }, () => check) })
    const all = fixtureStage({ checks: Array.from({ length: 60 }, () => check) })
    provider.commit(first, fixtureRun('run-1'), [recent])
    await sync()
    expect(observations.run(first, 'run-1')).toMatchObject({
      purpose: null,
      detailTruncated: true
    })

    provider.runsVersion = 2
    provider.commit(first, fixtureRun('run-1', { revision: 2, purpose: 'replay' }), [all])
    await sync()
    expect(observations.run(first, 'run-1')).toMatchObject({
      purpose: 'replay',
      detailTruncated: false
    })
    expect(observations.stages(first, 'run-1')[0]?.checks).toHaveLength(60)
  })

  it('reads the other runs when one can never be read', async () => {
    commitMany(3)
    const failing = createPipelineRunClient(
      {
        send: async (request) => {
          if (request.name === 'runs.get' && request.input.runId === 'run-000') {
            throw new Error('Unexpected end of JSON input')
          }
          return provider.send(request)
        }
      },
      Date.now() + 10_000
    )
    const pass = () =>
      syncRunHistory({ observations, client: failing, projectKey: first, now: () => clock })
    expect(await pass()).toEqual({ state: 'unreachable', complete: false })
    expect(await pass()).toEqual({ state: 'ok', complete: true })
    expect(observations.runs(first).map(({ runId, detailState }) => [runId, detailState])).toEqual([
      ['run-000', 'pending'],
      ['run-001', 'loaded'],
      ['run-002', 'loaded']
    ])

    clock += minute
    await sync()
    expect(observations.run(first, 'run-000')?.detailState).toBe('loaded')
  })

  it.each([
    ['not_enabled', () => (provider.unavailable = 'not_enabled')],
    ['incompatible', () => (provider.unavailable = 'incompatible')],
    [
      'access_denied',
      () =>
        (provider.onRequest = () => {
          throw new Error('scope_denied')
        })
    ]
  ])('keeps stored runs and picks up again after Pipelines is %s', async (state, remove) => {
    commitMany(2)
    await sync()
    remove()
    expect(await sync()).toEqual({ state, complete: false })
    expect(observations.observation(first).provider_state).toBe(state)
    expect(overview().measures.runs).toBe(2)

    provider.unavailable = null
    provider.onRequest = () => {}
    provider.commit(first, fixtureRun('run-back'))
    expect(await sync()).toEqual({ state: 'ok', complete: true })
    expect(overview().measures.runs).toBe(3)
  })

  it('stops writing when the project is deleted while a request is in flight', async () => {
    commitMany(2)
    provider.onRequest = ({ name }) => {
      if (name === 'runs.list') {
        observations.deleteProject(first)
      }
    }
    expect(await sync()).toEqual({ state: 'paused', complete: false })
    expect(observations.runs(first)).toEqual([])

    provider.requests.length = 0
    await sync()
    expect(provider.requests).toEqual([])
  })
})
