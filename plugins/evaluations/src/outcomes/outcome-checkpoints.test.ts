import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DeliveryOutcomeFixture } from '../contracts/delivery-outcome-fixture'
import type { CheckpointSources, Finding } from './outcome-checkpoints'

/** Answers like the host and Issues would, and keeps what it was asked. */
class FixtureSources implements CheckpointSources {
  readonly asked: string[] = []
  review: Finding<'open' | 'draft' | 'closed' | 'merged'> = { state: 'found', value: 'merged' }
  status: Finding<string> = { state: 'found', value: 'done' }
  onAsk: (() => void) | null = null

  readonly pullRequest: CheckpointSources['pullRequest'] = async ({ key }) => {
    this.asked.push(key)
    this.onAsk?.()
    return this.review
  }
  readonly issue: CheckpointSources['issue'] = async ({ id }) => {
    this.asked.push(id)
    return this.status
  }
}

let directory: string
let fixture: DeliveryOutcomeFixture
const sources = () => new FixtureSources()
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'quirky-outcomes-'))
  fixture = new DeliveryOutcomeFixture(directory)
  fixture.commit('SHOP-1', { runId: 'run-1' })
  await fixture.sync()
  fixture.pullRequest(1, { state: 'merged', title: 'Save orders (SHOP-1)' })
})
afterEach(async () => {
  fixture.close()
  await rm(directory, { recursive: true, force: true })
})
const checkpoints = () =>
  fixture.ledger.checkpoints().map(({ day, state, attempts }) => [day, state, attempts])

describe('the 7 and 30 day checks', () => {
  it('finds a reopened issue 7 days on, also when the plugin restarted in between', async () => {
    const found = sources()
    await fixture.reconcile(found)
    expect(found.asked).toEqual([])
    fixture.passDays(1)
    await fixture.reconcile(found)
    expect(found.asked).toEqual(['github:shop/app#1', 'SHOP-1'])
    expect(checkpoints()).toEqual([
      [0, 'done', 1],
      [7, 'waiting', 0],
      [30, 'waiting', 0]
    ])

    fixture = fixture.restart()
    // It was off for a while: the check runs late but counts from the day it was due.
    fixture.passDays(9)
    found.status = { state: 'found', value: 'todo' }
    await fixture.reconcile(found)
    await fixture.reconcile(found)
    expect(found.asked).toHaveLength(4)
    expect(fixture.issue('SHOP-1')).toMatchObject({ state: 'failed', reason: 'reopened' })
    expect(checkpoints()).toEqual([
      [0, 'done', 1],
      [7, 'done', 1],
      [30, 'waiting', 0]
    ])
  })

  it('doesn’t blame a reopening found late on work that someone had looked at since', async () => {
    const found = sources()
    fixture.passDays(1)
    await fixture.reconcile(found)
    fixture.passDays(7)
    fixture.say('SHOP-1', 'follow-up-clear')
    fixture.passDays(12)
    found.status = { state: 'found', value: 'todo' }
    await fixture.reconcile(found)
    expect(fixture.issue('SHOP-1')).toMatchObject({ state: 'confirmed', laterProblem: true })
  })

  it('makes a check again when a restart cut it short, and gives up without calling it a pass', async () => {
    const found = sources()
    fixture.passDays(1)
    let saved: unknown = null
    found.onAsk = () => {
      saved = checkpoints()[0]
      throw new Error('worker stopped')
    }
    await expect(fixture.reconcile(found)).rejects.toThrow('worker stopped')
    expect(saved).toEqual([0, 'checking', 1])

    fixture = fixture.restart()
    found.onAsk = null
    found.review = { state: 'unknown' }
    for (let day = 0; day < 6; day += 1) {
      await fixture.reconcile(found)
      fixture.passDays(1)
    }
    expect(checkpoints()[0]).toEqual([0, 'incomplete', 6])
    fixture.passDays(3)
    expect(fixture.issue('SHOP-1')).toMatchObject({ state: 'unknown', reason: 'follow-up-missing' })
  })

  it('asks nobody while outcomes are not followed', async () => {
    fixture.ledger.setTracking(false)
    fixture.passDays(40)
    const found = sources()
    await fixture.reconcile(found)
    fixture.pullRequest(2, { state: 'merged', title: 'Another (SHOP-1)' })
    expect(found.asked).toEqual([])
    expect(checkpoints()).toEqual([])
    expect(fixture.ledger.pullRequests()).toHaveLength(1)
  })
})
