import { expect, test } from 'vitest'

import { closeProcessRegistry } from '../../close-process-registry'

test('closes every entry and retries only those that remain', async () => {
  const remaining = new Set(['worker-a', 'worker-b', 'worker-c'])
  const closed: string[] = []

  await expect(
    closeProcessRegistry({
      attempts: 3,
      hasEntries: () => remaining.size > 0,
      entryIds: () => remaining,
      closeEntry: async (id) => {
        const firstClose = !closed.includes(id)
        closed.push(id)
        if (firstClose && id === 'worker-a') {
          throw new Error('exit probe unavailable')
        }
        if (firstClose && id === 'worker-b') {
          return false
        }
        remaining.delete(id)
        return true
      },
      failureMessage: 'workers remain live'
    })
  ).resolves.toBeUndefined()

  expect([...remaining]).toEqual([])
  expect(closed.sort()).toEqual(['worker-a', 'worker-a', 'worker-b', 'worker-b', 'worker-c'])
})

test.each([0, 3])('succeeds with an empty registry and %i allowed attempts', async (attempts) => {
  const remaining = new Set<string>()
  const closed: string[] = []

  await expect(
    closeProcessRegistry({
      attempts,
      hasEntries: () => remaining.size > 0,
      entryIds: () => remaining,
      closeEntry: async (id) => {
        closed.push(id)
        return remaining.delete(id)
      },
      failureMessage: 'workers remain live'
    })
  ).resolves.toBeUndefined()

  expect(closed).toEqual([])
})

test.each([0, 1])('reports an unclosed entry after %i allowed attempts', async (attempts) => {
  const closed: string[] = []
  const closing = closeProcessRegistry({
    attempts,
    hasEntries: () => true,
    entryIds: () => ['worker-a'],
    closeEntry: async (id) => {
      closed.push(id)
      return false
    },
    failureMessage: 'worker still registered'
  })

  await expect(closing).rejects.toBeInstanceOf(Error)
  await expect(closing).rejects.toHaveProperty('message', 'worker still registered')
  await expect(closing).rejects.not.toHaveProperty('errors')
  expect(closed).toEqual(attempts === 0 ? [] : ['worker-a'])
})

test('reports the close errors from all exhausted attempts', async () => {
  const failures = [new Error('exit probe unavailable'), false, new Error('exit probe denied')]
  const closed: string[] = []
  const closing = closeProcessRegistry({
    attempts: 3,
    hasEntries: () => true,
    entryIds: () => ['worker-a'],
    closeEntry: async (id) => {
      closed.push(id)
      const failure = failures.shift()
      if (failure instanceof Error) {
        throw failure
      }
      return false
    },
    failureMessage: 'worker still registered'
  })

  await expect(closing).rejects.toBeInstanceOf(AggregateError)
  await expect(closing).rejects.toMatchObject({
    message: 'worker still registered',
    errors: [{ message: 'exit probe unavailable' }, { message: 'exit probe denied' }]
  })
  expect(closed).toEqual(['worker-a', 'worker-a', 'worker-a'])
})
