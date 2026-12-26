import { afterEach, describe, expect, it, vi } from 'vitest'
import { raceOf } from '../../shared/fork-loops/adaptive-loop.test-fixture'
import {
  createCheckpointHarness,
  createWorkspace,
  removeCheckpointDirectories
} from './loop-checkpoint.test-support'
import { closeHarnessDatabases } from './loop-driver.test-support'
import { raceScope } from './loop-race-records'

const LOOP = 'loop-1'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

/** A loop that measured each of `scores`, then saved `rows` results of a race that has ended. */
async function loopWithRace(
  scores: readonly number[],
  rows: number,
  { hasEnded = true, outputs = [] }: { hasEnded?: boolean; outputs?: string[] } = {}
) {
  const workspace = createWorkspace('git', { 'score.txt': '100\n', 'valid.txt': 'yes\n' })
  const h = createCheckpointHarness({
    workspace,
    work: scores.map((score) => () => workspace.write('score.txt', `${score}\n`)),
    policy: { explorationIterations: 100, ...(outputs.length > 0 ? { outputs } : {}) },
    config: { noProgress: false }
  })
  await h.run()
  const { checkpoints, races } = h.recording
  const race = races.create(LOOP, {
    id: 'race-1',
    config: raceOf(2),
    purpose: 'apply',
    trigger: 'person',
    compareWith: null
  })
  const saved: number[] = []
  for (let row = 0; row < rows; row += 1) {
    workspace.write('raced.txt', `result ${row}\n`)
    const snapshot = await h.evidence.snapshotTree((await h.targets()).workspace)
    const { seq } = await checkpoints.recordRaceFiles(h.row(), {
      scope: raceScope(race.id),
      workspace: (await h.targets()).workspace,
      input: `tree:${snapshot?.treeId}`,
      parentSeq: null
    })
    saved.push(seq)
  }
  workspace.remove('raced.txt')
  if (hasEnded) {
    races.move(race, 'kept')
  }
  await checkpoints.releaseUnwanted(LOOP)
  return { h, workspace, saved }
}

describe('the checkpoints of a loop that raced', () => {
  it('lets go of race results without counting them against the ones of the loop', async () => {
    const { h, saved } = await loopWithRace([90, 97, 80], 21)
    const { checkpoints } = await h.checkpoints.list(LOOP)
    expect(
      checkpoints.map(({ reference }) => reference.checkpoint).filter((seq) => saved.includes(seq))
    ).toEqual([])
    expect(checkpoints.map(({ recovery }) => recovery.state)).toEqual(checkpoints.map(() => 'full'))
    expect(checkpoints.length).toBeGreaterThan(3)
    await expect(h.checkpoints.preview(LOOP, saved[0] ?? 0)).rejects.toThrow('cannot be restored')
  })

  it('keeps what a running race filed, even before the race has named it', async () => {
    const { h, saved } = await loopWithRace([90], 2, { hasEnded: false })
    const kept = saved.map((seq) => h.recording.store.get(LOOP, seq)?.releasedAt)
    expect(kept).toEqual([null, null])
  })

  it('loses nothing it is just saving while an ended race is let go of', async () => {
    const outputs = ['score.txt']
    const { h, workspace } = await loopWithRace([90], 1, { hasEnded: false, outputs })
    const { artifacts, checkpoints, races, store } = h.recording
    const save = artifacts.save.bind(artifacts)
    let releasing: Promise<void> | undefined
    vi.spyOn(artifacts, 'save').mockImplementation(async (...args) => {
      const saved = await save(...args)
      if (!releasing) {
        races.move(races.require('race-1'), 'kept')
        releasing = checkpoints.releaseUnwanted(LOOP)
        await Promise.race([releasing, new Promise((resolve) => setTimeout(resolve, 500))])
      }
      return saved
    })
    h.steps.push(() => {
      workspace.write('score.txt', '70\n')
      return { kind: 'settled', settledAt: h.state.clock }
    })
    await h.service.edit(LOOP, { caps: { maxIterations: 2 } })
    await h.run()
    await releasing
    expect(store.list(LOOP).filter(({ releasedAt }) => releasedAt !== null)).toHaveLength(1)
    const { checkpoints: rows } = await h.checkpoints.list(LOOP)
    expect(rows.map(({ recovery }) => recovery.state)).toEqual(rows.map(() => 'full'))
  })

  it('goes on from its own last result, and never applies a race result the ordinary way', async () => {
    const { h, workspace, saved } = await loopWithRace([90], 1)
    await expect(
      h.checkpoints.apply(LOOP, { checkpoint: saved[0] ?? 0, token: '', paths: ['score.txt'] })
    ).rejects.toThrow('belongs to a race')
    const own = (await h.checkpoints.list(LOOP)).checkpoints.map(
      ({ reference }) => reference.checkpoint
    )
    h.steps.push(() => {
      workspace.write('score.txt', '70\n')
      return { kind: 'settled', settledAt: h.state.clock }
    })
    await h.service.edit(LOOP, { caps: { maxIterations: 2 } })
    await h.run()
    const newest = h.recording.store.get(LOOP, Math.max(...saved) + 1)
    expect(newest?.parentSeq).toBe(Math.max(...own))
  })
})
