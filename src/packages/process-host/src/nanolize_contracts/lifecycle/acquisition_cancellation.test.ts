import { expect, test } from 'vitest'

import { cancelProcessAcquisition } from '../../cancel-process-acquisition'

test.each([true, false])(
  'returns the replacement close verdict %s when the connection changes',
  async (verdict) => {
    const events: string[] = []
    let current = {
      close: async () => {
        events.push('close original')
        return true
      }
    }
    let finish!: () => void
    const finished = new Promise<void>((resolve) => {
      finish = resolve
    })

    const cancellation = cancelProcessAcquisition({
      cancel: () => events.push('cancel'),
      connection: () => current,
      exitProven: () => false,
      finished
    })
    current = {
      close: async () => {
        events.push('close replacement')
        return verdict
      }
    }
    finish()

    await expect(cancellation).resolves.toBe(verdict)
    expect(events).toEqual(['cancel', 'close original', 'close replacement'])
  }
)

test('closes an unchanged connection only once', async () => {
  const events: string[] = []
  const connection = {
    close: async () => {
      events.push('close')
      return true
    }
  }

  await expect(
    cancelProcessAcquisition({
      cancel: () => events.push('cancel'),
      connection: () => connection,
      exitProven: () => false,
      finished: Promise.resolve()
    })
  ).resolves.toBe(true)

  expect(events).toEqual(['cancel', 'close'])
})

test('returns false when the initial connection cannot close, even if acquisition fails', async () => {
  const events: string[] = []
  const finished = Promise.reject(new Error('acquisition failed'))
  void finished.catch(() => {})
  const connection = {
    close: async () => {
      events.push('close')
      return false
    }
  }

  await expect(
    cancelProcessAcquisition({
      cancel: () => events.push('cancel'),
      connection: () => connection,
      exitProven: () => true,
      finished
    })
  ).resolves.toBe(false)

  expect(events).toEqual(['cancel', 'close'])
})

test.each([
  { proven: false, result: false, eventsAfterFinish: ['close late connection'] },
  { proven: true, result: true, eventsAfterFinish: [] }
])(
  'handles a late connection when exit proof is $proven',
  async ({ proven, result, eventsAfterFinish }) => {
    const events: string[] = []
    const lateConnection = {
      close: async () => {
        events.push('close late connection')
        return false
      }
    }
    let current: typeof lateConnection | null = null
    let exitAlreadyProven = false
    let finish!: () => void
    const finished = new Promise<void>((resolve) => {
      finish = resolve
    })

    const cancellation = cancelProcessAcquisition({
      cancel: () => events.push('cancel'),
      connection: () => current,
      exitProven: () => exitAlreadyProven,
      finished
    })
    current = lateConnection
    exitAlreadyProven = proven
    finish()

    await expect(cancellation).resolves.toBe(result)
    expect(events).toEqual(['cancel', ...eventsAfterFinish])
  }
)

test('cancels successfully when no connection exists', async () => {
  let cancellations = 0

  await expect(
    cancelProcessAcquisition({
      cancel: () => {
        cancellations += 1
      },
      connection: () => null,
      exitProven: () => false,
      finished: Promise.resolve()
    })
  ).resolves.toBe(true)

  expect(cancellations).toBe(1)
})

test('reports a failed acquisition when there is no initial connection to close', async () => {
  let cancellations = 0
  const finished = Promise.reject(new Error('acquisition failed'))
  void finished.catch(() => {})

  const cancellation = cancelProcessAcquisition({
    cancel: () => {
      cancellations += 1
    },
    connection: () => null,
    exitProven: () => false,
    finished
  })

  await expect(cancellation).rejects.toBeInstanceOf(Error)
  await expect(cancellation).rejects.toHaveProperty('message', 'acquisition failed')
  expect(cancellations).toBe(1)
})
