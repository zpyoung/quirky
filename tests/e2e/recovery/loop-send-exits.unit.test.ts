import { expect, it } from 'vitest'
import { runLoopWithFailedSend } from './loop-send-failure'
import { recordObservation } from './recovery-observation'

it('delivers a Loop prompt once when the first send fails before writing', async () => {
  const loop = await runLoopWithFailedSend('before writing')

  expect(loop.delivered).toEqual(['session-1'])
  expect(loop.state).toBe('completed')
  recordObservation({
    request: 'native Loop prompt',
    owner: 'local folder',
    exit: 'before intent',
    lost: 'reply',
    outcome: 'driver retries in a fresh session, one prompt delivered',
    counters: { sessionsStarted: loop.sessionsStarted, promptsDelivered: loop.delivered.length }
  })
})

// Known exception, not a goal: docs/reference/recovery-guarantees.md lists it as a gap.
it('delivers a Loop prompt twice when the first send writes it and then fails', async () => {
  const loop = await runLoopWithFailedSend('after writing')

  expect(loop.delivered).toEqual(['session-0', 'session-1'])
  expect(loop.endings).toEqual([
    [0, 'crashed'],
    [1, 'settled']
  ])
  recordObservation({
    request: 'native Loop prompt',
    owner: 'local folder',
    exit: 'after the side effect',
    lost: 'reply',
    outcome: 'KNOWN GAP: driver sends the prompt again in a fresh session',
    counters: { sessionsStarted: loop.sessionsStarted, promptsDelivered: loop.delivered.length }
  })
})
