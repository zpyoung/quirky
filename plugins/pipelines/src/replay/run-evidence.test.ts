import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EvidenceRecord } from '../contracts/replay-records-v2'
import { DefinitionLibrary } from '../library/definition-library'
import { DAY_MS, saveReplaySettings } from './replay-settings'
import { runSnapshotV2 } from './run-exports-v2'
import {
  AUDIT_ONLY_MARKER,
  FIXTURE_PROJECT,
  SEEDED_SECRET,
  TwoRepositoryRun
} from './two-repository-run-fixture'

const opened: TwoRepositoryRun[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const fixture of opened.splice(0)) {
    fixture.dispose()
  }
})

async function played(keepContent: boolean): Promise<TwoRepositoryRun> {
  const fixture = new TwoRepositoryRun(keepContent)
  opened.push(fixture)
  await fixture.play()
  await fixture.readDiffs()
  fixture.restart()
  return fixture
}

function recordsOf<Kind extends EvidenceRecord['record']>(fixture: TwoRepositoryRun, kind: Kind) {
  return fixture.runs.replay.ledger
    .records(FIXTURE_PROJECT, fixture.runId)
    .filter((record): record is Extract<EvidenceRecord, { record: Kind }> => record.record === kind)
}

const snapshotOf = (fixture: TwoRepositoryRun) =>
  runSnapshotV2(fixture.runs, FIXTURE_PROJECT, fixture.runId)

describe('replay evidence of a two-repository run', () => {
  it('tells the retry, the rejection and the fix apart after a restart', async () => {
    const f = await played(true)

    const diffs = recordsOf(f, 'output').flatMap(({ member, stageId, attempt, diff }) =>
      diff && 'id' in diff ? [{ member: member.key, stageId, attempt, text: f.body(diff.id) }] : []
    )
    expect(diffs).toEqual([
      expect.objectContaining({ member: 'service', stageId: 'build', attempt: 1 }),
      expect.objectContaining({ member: 'web', stageId: 'build', attempt: 1 }),
      expect.objectContaining({ member: 'service', stageId: 'build', attempt: 2 }),
      expect.objectContaining({ member: 'service', stageId: 'review', attempt: 2 })
    ])
    const added = [
      'service first change',
      'web first change',
      'service retry',
      'service review fix'
    ]
    for (const [index, line] of added.entries()) {
      expect(diffs.filter(({ text }) => text.includes(`+${line}`))).toEqual([diffs[index]])
    }

    const checks = recordsOf(f, 'check').filter(
      ({ stageId, member }) => stageId === 'build' && member.key === 'service'
    )
    expect(checks.map(({ outcome, retryOf }) => [outcome, retryOf])).toEqual([
      ['failed', null],
      ['passed', checks[0]?.key]
    ])
    const retry = recordsOf(f, 'attempt').find(({ key }) => key === checks[1]?.repairs[0])
    expect(retry).toMatchObject({ resetReason: 'checks-failed', attempt: 2 })
    expect(recordsOf(f, 'attempt').find(({ role }) => role === 'fix')).toMatchObject({
      resetReason: 'review-rejected',
      checkpoint: { commit: checks[1]?.commit, changes: 'clean' }
    })
    expect(snapshotOf(f)?.members.map(({ finalCommit }) => finalCommit)).toEqual([
      f.head('service'),
      f.head('web')
    ])
  })

  it('links the same finding from two reviewers, prices each once and settles both', async () => {
    const f = await played(true)
    const reviews = recordsOf(f, 'review').filter(({ member }) => member.key === 'service')
    const findings = recordsOf(f, 'finding')

    expect(reviews.map(({ outcome }) => outcome)).toEqual(['failed', 'failed', 'passed'])
    const charges = reviews.flatMap(({ chargeIds }) => (Array.isArray(chargeIds) ? chargeIds : []))
    expect(new Set(charges).size).toBe(3)
    expect(findings).toMatchObject([
      { findingId: 'orders-lost', criterion: 'orders-saved', firstReported: null },
      { findingId: 'orders-lost', firstReported: findings[0]?.key }
    ])
    expect(JSON.parse(f.body(findings[0]?.detail.id ?? ''))).toMatchObject({
      expected: 'A saved order is listed.',
      reproduction: 'Save an order, then list orders.',
      evidence: null
    })
    expect(
      recordsOf(f, 'resolution').map(({ finding, outcome, by }) => [finding, outcome, by])
    ).toEqual(findings.map(({ key }) => [key, 'review-passed', reviews[2]?.key]))

    const before = f.runs.replay.ledger.keys(FIXTURE_PROJECT, f.runId).size
    const run = f.runs.getRun(FIXTURE_PROJECT, f.runId)
    if (!run) {
      throw new Error('Expected the run')
    }
    f.runs.replay.recordProgress(run)
    expect(f.runs.replay.ledger.keys(FIXTURE_PROJECT, f.runId).size).toBe(before)
  })

  it('rebuilds what a fresh worker was given without the secret or anything for audit only', async () => {
    const f = await played(true)
    const attempts = recordsOf(f, 'attempt')
    const fix = attempts.findIndex(({ role }) => role === 'fix')
    expect(attempts[fix]?.previousAttempts).toEqual(
      attempts
        .slice(0, fix)
        .filter(({ member }) => member.key === 'service')
        .map(({ key }) => key)
    )

    const given = attempts.flatMap(({ allowedArtifacts }) =>
      allowedArtifacts.map(({ id }) => f.body(id))
    )
    expect(given).toContain('Orders are saved.')
    expect(given).toContain('Guide at v7')
    expect(JSON.stringify(given)).not.toContain(AUDIT_ONLY_MARKER)
    expect(JSON.stringify(attempts)).not.toContain(AUDIT_ONLY_MARKER)
    const audited = f.db.db
      .prepare("SELECT kind FROM run_artifacts WHERE audience = 'audit' AND instr(body, ?) > 0")
      .all(AUDIT_ONLY_MARKER)
    expect(new Set(audited.map(({ kind }) => kind))).toEqual(
      new Set(['handoff-note', 'check-output', 'finding', 'review-summary'])
    )

    for (const table of ['run_artifacts', 'run_evidence', 'run_snapshots']) {
      const rows = f.db.db.prepare(`SELECT * FROM ${table}`).all()
      expect(JSON.stringify(rows)).not.toContain(SEEDED_SECRET)
    }
    expect(snapshotOf(f)?.replay).toMatchObject({
      exact: false,
      missing: expect.arrayContaining([
        { part: 'brief', reason: 'redacted', count: 1 },
        { part: 'resource', reason: 'not-supplied', count: 1 }
      ])
    })
  })

  it('keeps the launch as it was when the pipeline and the requirements change later', async () => {
    const f = await played(true)
    const before = snapshotOf(f)
    const library = new DefinitionLibrary(f.db, { persistFiles: false })
    const current = library.get(FIXTURE_PROJECT, 'ship')
    if (!current?.definition) {
      throw new Error('Expected the pipeline')
    }
    library.saveDefinition(FIXTURE_PROJECT, {
      definition: { ...current.definition, name: 'Ship differently' },
      expectedRevision: current.revision,
      actor: 'owner'
    })
    const next = await f.engine.apply(FIXTURE_PROJECT, {
      scopeId: 'ws_shop',
      pipelineId: 'ship',
      operationId: 'start-again',
      launchContext: {
        requirements: {
          source: 'lab.objectives',
          id: 'shop-orders',
          revision: 'r2',
          digest: '2'.repeat(64),
          snapshot: null,
          criteria: []
        }
      }
    })

    expect(runSnapshotV2(f.runs, FIXTURE_PROJECT, next.runId)?.snapshot).toMatchObject({
      requirements: { revision: 'r2' }
    })
    expect(snapshotOf(f)).toEqual(before)
    expect(before?.snapshot).toMatchObject({ requirements: { revision: 'r1' } })
    expect(recordsOf(f, 'check').map(({ result }) => result.requirementRevision)).not.toContain(
      'r2'
    )
  })

  it('keeps facts but no content, and asks the host for nothing more, until the owner opts in', async () => {
    const off = await played(false)
    const on = await played(true)
    expect(off.db.db.prepare('SELECT * FROM run_artifacts WHERE body IS NOT NULL').all()).toEqual(
      []
    )
    expect(off.hostCalls).toBeLessThan(on.hostCalls)
    expect(recordsOf(off, 'check').map(({ outcome }) => outcome)).toEqual(
      recordsOf(on, 'check').map(({ outcome }) => outcome)
    )
    expect(recordsOf(off, 'attempt')[0]).toMatchObject({
      checkpoint: { unknown: 'workspace_not_observed' },
      runtime: { unknown: 'not_reported_by_host' }
    })
    expect(snapshotOf(off)?.members[0]?.finalCommit).toBe(off.head('service'))
    expect(snapshotOf(off)?.replay.missing).toContainEqual({
      part: 'instructions',
      reason: 'not_captured',
      count: recordsOf(off, 'attempt').length
    })
  })

  it('says what was altered, expired or deleted instead of filling the gap', async () => {
    const f = await played(true)
    const { artifacts, ledger } = f.runs.replay
    const [first] = recordsOf(f, 'attempt')
    const guide = first?.resources[0]?.content
    if (first?.record !== 'attempt' || guide?.state !== 'retained') {
      throw new Error('Expected the retained resource')
    }
    const reason = (id: string) => {
      const read = artifacts.read(FIXTURE_PROJECT, id, 0)
      return read?.state === 'unavailable' ? read.reason : read?.state
    }

    f.db.db
      .prepare("UPDATE run_artifacts SET body = 'Guide at v8' WHERE artifact_id = ?")
      .run(guide.artifact.id)
    f.db.db
      .prepare(`UPDATE run_evidence SET body_json = replace(body_json, '"fix"', '"work"')`)
      .run()
    expect(reason(guide.artifact.id)).toBe('altered')
    expect(ledger.records(FIXTURE_PROJECT, f.runId)).toContainEqual(
      expect.objectContaining({ record: 'unreadable', reason: 'altered' })
    )
    expect(artifacts.read('project:other', first.instructions.id, 0)).toBeNull()

    vi.useFakeTimers({ now: Date.now() + 8 * DAY_MS, toFake: ['Date'] })
    expect(reason(first.instructions.id)).toBe('available')
    saveReplaySettings(f.db, FIXTURE_PROJECT, { keepContent: true, retentionDays: 7 }, Date.now())
    expect(reason(first.instructions.id)).toBe('expired')
    saveReplaySettings(f.db, FIXTURE_PROJECT, { keepContent: true, retentionDays: 30 }, Date.now())
    artifacts.deleteContent(FIXTURE_PROJECT)
    expect(reason(first.instructions.id)).toBe('deleted')
    expect(artifacts.usage(FIXTURE_PROJECT)).toEqual({ count: 0, bytes: 0 })
    expect(recordsOf(f, 'attempt')[0]).toEqual(first)
  })
})
