import { afterEach, expect, it, vi } from 'vitest'
import { type BackgroundStep, runBackgroundSteps } from './section-commands'

const step = (): BackgroundStep => ({ run: async () => {}, reset: () => {} })
afterEach(() => vi.restoreAllMocks())

it('goes on with the next step when one fails, and shares the time that is left', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  let now = 1000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const [failing, slow, last] = [step(), step(), step()]
  const deadlines = new Map<BackgroundStep, number>()
  await runBackgroundSteps(
    [failing, slow, last],
    async (each, deadline) => {
      deadlines.set(each, deadline)
      if (each === failing) {
        throw new Error('broken')
      }
      now += 100
    },
    1300,
    () => {}
  )
  expect([failing, slow, last].map((each) => deadlines.get(each))).toEqual([1100, 1150, 1300])
  expect(log).toHaveBeenCalledOnce()
})

it('starts nothing after the deadline or once another worker has taken over', async () => {
  const run = vi.fn(async () => {
    throw new Error('stale')
  })
  await runBackgroundSteps([step()], run, Date.now(), () => {})
  expect(run).not.toHaveBeenCalled()

  const isStale = () => {
    throw new Error('worker_stopped')
  }
  await expect(
    runBackgroundSteps([step(), step()], run, Date.now() + 60_000, isStale)
  ).rejects.toThrow('worker_stopped')
  expect(run).toHaveBeenCalledOnce()
})
