import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DeliveryOutcomeFixture } from '../contracts/delivery-outcome-fixture'
import type { Actor } from '../evidence/evidence-records'
import { EvaluationsDb } from '../store/evaluations-db'
import { observeProject } from './observation-source'
import { snapshotDigest, toRunBasis } from './run-observation'
import {
  deleteTaskFamilies,
  familyGroupingOf,
  familyMapOf,
  recordEnteredFamily,
  recordTaskFamily,
  resolveIssueKeys,
  taskFamiliesOf,
  withdrawTaskFamily
} from './task-families'

const owner: Actor = { kind: 'user', id: 'owner' }

describe('recording families', () => {
  let db: EvaluationsDb
  beforeEach(() => {
    db = new EvaluationsDb(null)
  })
  afterEach(() => db.close())

  it('groups issues, repeats itself and refuses a second grouping', () => {
    const recorded = recordTaskFamily(db, 'project:shop', ['SHOP-2', 'SHOP-1'], owner, 10)
    expect(recorded.ok).toBe(true)
    expect(taskFamiliesOf(db, 'project:shop')).toMatchObject([
      { issueKeys: ['SHOP-1', 'SHOP-2'], by: owner, at: 10 }
    ])
    expect(familyMapOf(db, 'project:shop').get('SHOP-1')).toBe(
      taskFamiliesOf(db, 'project:shop')[0].familyId
    )
    const again = recordTaskFamily(db, 'project:shop', ['SHOP-1', 'SHOP-2'], owner, 20)
    expect(again).toMatchObject({ ok: true, revision: 1 })
    expect(recordTaskFamily(db, 'project:shop', ['SHOP-1', 'SHOP-9'], owner, 30)).toMatchObject({
      ok: false,
      reasons: [{ code: 'family_already_grouped', subject: 'SHOP-1' }]
    })
    expect(recordTaskFamily(db, 'project:shop', [' '], owner, 40)).toMatchObject({
      ok: false,
      reasons: [{ code: 'family_issues_needed' }]
    })
  })

  it('withdraws a grouping, bumps the revision and forgets nothing else', () => {
    recordTaskFamily(db, 'project:shop', ['SHOP-1'], owner, 10)
    const [family] = taskFamiliesOf(db, 'project:shop')
    const before = familyGroupingOf(db, 'project:shop')
    expect(withdrawTaskFamily(db, 'project:shop', family.familyId, owner, 20)).toMatchObject({
      ok: true,
      revision: 2
    })
    expect(taskFamiliesOf(db, 'project:shop')).toEqual([])
    expect(familyMapOf(db, 'project:shop').size).toBe(0)
    expect(familyGroupingOf(db, 'project:shop')?.digest).not.toBe(before?.digest)
    expect(withdrawTaskFamily(db, 'project:shop', family.familyId, owner, 30)).toMatchObject({
      ok: true,
      revision: 2
    })
    expect(withdrawTaskFamily(db, 'project:shop', 'family-missing', owner, 40)).toMatchObject({
      ok: false,
      reasons: [{ code: 'family_unknown', subject: 'family-missing' }]
    })
    deleteTaskFamilies(db, 'project:shop')
    expect(familyGroupingOf(db, 'project:shop')).toBeNull()
  })
})

describe('observing with recorded families', () => {
  let fixture: DeliveryOutcomeFixture
  beforeEach(() => {
    fixture = new DeliveryOutcomeFixture()
  })
  afterEach(() => fixture.close())

  const observe = () => {
    const snapshot = observeProject(fixture.db, fixture.project, fixture.clock)
    if (snapshot === null) {
      throw new Error('no_rule')
    }
    return snapshot
  }

  it('gives recorded issues a family and leaves the rest ungrouped', async () => {
    fixture.commit('SHOP-1', { runId: 'run-1' })
    fixture.commit('SHOP-2', { runId: 'run-2' })
    fixture.commit('SHOP-3', { runId: 'run-3' })
    await fixture.sync()
    // Ordinary entered IDs resolve to the qualified keys the observer looks up.
    expect(
      recordEnteredFamily(fixture.db, fixture.project, ['SHOP-1', 'SHOP-2'], owner, fixture.clock)
    ).toMatchObject({ ok: true })

    const snapshot = observe()
    const byRun = new Map(snapshot.observations.map((entry) => [entry.runId, entry]))
    expect(byRun.get('run-1')?.familyId).not.toBeNull()
    expect(byRun.get('run-1')?.familyId).toBe(byRun.get('run-2')?.familyId)
    expect(byRun.get('run-3')?.familyId).toBeNull()
    expect(snapshot.familyGrouping).toMatchObject({ revision: 1, assignedTasks: 2, totalTasks: 3 })

    // The stamp alone moves the digest, so a correction cannot reuse an earlier confirmation.
    const { familyGrouping: _grouping, ...unstamped } = snapshot
    expect(snapshotDigest(snapshot)).not.toBe(snapshotDigest(unstamped))
    expect(snapshotDigest(unstamped)).toBe(snapshotDigest({ ...unstamped, asOf: snapshot.asOf }))
    // A drafted source goes stale when its family's grouping changes under it.
    const run1 = (entries: typeof snapshot.observations) => {
      const found = entries.find(({ runId }) => runId === 'run-1')
      if (!found) {
        throw new Error('run-1 missing')
      }
      return found
    }
    const beforeBasis = toRunBasis(run1(snapshot.observations))
    const [family] = taskFamiliesOf(fixture.db, fixture.project)
    withdrawTaskFamily(fixture.db, fixture.project, family.familyId, owner, fixture.clock + 1)
    const afterBasis = toRunBasis(run1(observe().observations))
    expect(afterBasis.measured).not.toBe(beforeBasis.measured)
  })

  it('refuses entered IDs nobody knows or several issues share', async () => {
    fixture.commit('SHOP-1', { runId: 'run-1' })
    await fixture.sync()
    expect(resolveIssueKeys(fixture.db, fixture.project, ['SHOP-9'])).toMatchObject({
      ok: false,
      reasons: [{ code: 'family_issue_unknown', subject: 'SHOP-9' }]
    })
    expect(
      recordEnteredFamily(fixture.db, fixture.project, ['SHOP-9'], owner, fixture.clock)
    ).toMatchObject({ ok: false, reasons: [{ code: 'family_issue_unknown' }] })
    expect(taskFamiliesOf(fixture.db, fixture.project)).toEqual([])

    fixture.ledger.write(() =>
      fixture.ledger.addIssue({ namespace: 'other', id: 'SHOP-1', uid: null }, fixture.clock)
    )
    expect(resolveIssueKeys(fixture.db, fixture.project, ['SHOP-1'])).toMatchObject({
      ok: false,
      reasons: [{ code: 'family_issue_ambiguous', subject: 'SHOP-1' }]
    })
    expect(resolveIssueKeys(fixture.db, fixture.project, ['linear:SHOP-1'])).toEqual({
      ok: true,
      keys: ['linear:SHOP-1']
    })
  })

  it('keeps a shared task ungrouped until every issue in it is recorded', async () => {
    fixture.commit('SHOP-1', { runId: 'run-1' })
    fixture.commit('SHOP-2', { runId: 'run-2' })
    await fixture.sync()
    fixture.ledger.write(() =>
      fixture.ledger.link({
        kind: 'run-issue',
        from: 'run-1',
        to: 'linear:SHOP-2',
        state: 'confirmed',
        source: 'manual',
        evidence: null,
        by: 'owner',
        note: null,
        at: fixture.clock
      })
    )
    recordEnteredFamily(fixture.db, fixture.project, ['SHOP-1'], owner, fixture.clock)
    expect(observe().observations.every(({ familyId }) => familyId === null)).toBe(true)

    recordEnteredFamily(fixture.db, fixture.project, ['linear:SHOP-2'], owner, fixture.clock + 1)
    // Still one task, but its issues are in two families, so it stays ungrouped.
    expect(observe().observations.every(({ familyId }) => familyId === null)).toBe(true)
  })
})
