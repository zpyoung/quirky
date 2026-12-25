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

it('pauses instead of sending a Loop prompt again when the send writes it and then fails', async () => {
  const loop = await runLoopWithFailedSend('after writing')

  expect(loop.delivered).toEqual(['session-0'])
  expect(loop.sessionsStarted).toBe(0)
  expect(loop.endings).toEqual([[1, 0, 'interrupted']])
  expect(loop.state).toBe('paused')
  expect(loop.pauseReason).toBe('unverifiable')
  recordObservation({
    request: 'native Loop prompt',
    owner: 'local folder',
    exit: 'after the side effect',
    lost: 'reply',
    outcome: 'driver pauses the loop and sends nothing more until a person resumes',
    counters: { sessionsStarted: loop.sessionsStarted, promptsDelivered: loop.delivered.length }
  })

  const resumed = await loop.resume()

  expect(resumed.delivered).toEqual(['session-0', 'session-1'])
  expect(resumed.prompts[1]).toContain('prefer small diffs')
  expect(resumed.endings).toEqual([
    [1, 0, 'interrupted'],
    [1, 1, 'settled']
  ])
})
