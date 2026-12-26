import { afterEach, describe, expect, it } from 'vitest'
import { RACE_WORKER_REASONS } from '../../shared/fork-loops/loop-race-reasons'
import { closeHarnessDatabases } from './loop-driver.test-support'
import {
  createRaceWorld,
  FILES,
  LOOP,
  passing,
  removeCheckpointDirectories
} from './loop-race.test-support'
import { heldBack, serve } from './loop-racing-service.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

/** Two workers whose agents ask a person something as soon as they are told to. */
async function askingWorkers() {
  const workers = [1, 2].map(() => {
    const [begin, answer] = [heldBack(), heldBack()]
    return { begin, answer }
  })
  const world = createRaceWorld({
    files: { ...FILES, 'goal.txt': 'no\n' },
    config: { adaptive: passing('goal.txt'), askBeforeNext: true },
    scripts: workers.map(({ begin, answer }) => async ({ signal, ask }) => {
      await begin.wait(signal)
      ask(true)
      await answer.wait(signal)
      ask(false)
    })
  })
  const h = serve(world)
  await h.workOnce()
  h.notifications.length = 0
  await h.ask()
  await h.until(() => workers.every(({ begin }) => begin.seen.hasBegun))
  const questions = (): unknown[] =>
    h.notifications.flatMap(({ event, detail }) => (event === 'needs-you' ? [detail] : []))
  const reasons = (): (string | null)[] => {
    const [race] = h.races.views(LOOP, 1)
    return race?.workers.map(({ reason }) => reason) ?? []
  }
  return { h, workers, questions, reasons }
}

const WAITS = RACE_WORKER_REASONS['waits-for-answer']

describe('a worker whose agent asks something', () => {
  it('is named to a person once, while the others go on', async () => {
    const { h, workers, questions, reasons } = await askingWorkers()
    const { revision } = h.service.get(LOOP)?.race ?? {}
    workers[1]?.begin.finish()
    await h.until(() => questions().length === 1)
    expect(questions()).toEqual([expect.stringContaining('worker 2')])
    expect(reasons()).toEqual([null, WAITS])
    expect(h.row().state).toBe('running')
    // or a client that shows the race would not read it again
    expect(h.service.get(LOOP)?.race?.revision).toBeGreaterThan(revision ?? Infinity)

    workers[1]?.answer.finish()
    await h.until(() => reasons()[1] === null)
    expect(questions()).toHaveLength(1)
    await h.service.stop(LOOP, 'now')
    await h.until(() => h.row().state === 'stopped')
  })

  it('makes the loop need them once nobody else is at work', async () => {
    const { h, workers, questions } = await askingWorkers()
    workers[0]?.begin.finish()
    await h.until(() => questions().length === 1)
    workers[1]?.begin.finish()
    await h.until(() => h.row().state === 'needs-you')
    expect(questions()).toHaveLength(2)

    workers[0]?.answer.finish()
    await h.until(() => h.row().state === 'running' || h.row().state === 'needs-you')
    // worker 1 is done, so the race waits for the answer to worker 2 alone
    await h.until(
      () => h.races.views(LOOP, 1)[0]?.workers[0]?.endedAt !== null && h.row().state === 'needs-you'
    )
    workers[1]?.answer.finish()
    await h.until(() => h.row().state === 'paused')
    expect(questions()).toHaveLength(2)
  })
})
