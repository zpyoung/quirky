// A device of its own: no capture can stage a release asked for while the activate is in flight.
import { describe, expect, it } from 'vitest'
import { createMicrophoneScreenLock, type ScreenLockDevice } from './microphone-screen-lock'

/** A device whose calls a case can hold open and settle when it chooses. */
function createTestDevice() {
  const calls: string[] = []
  const settles: (() => void)[] = []
  let holdOpen = false
  const answer = (name: string): Promise<void> => {
    calls.push(name)
    if (!holdOpen) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => settles.push(resolve))
  }
  const device: ScreenLockDevice = {
    activate: (tag) => answer(`+${tag}`),
    deactivate: (tag) => answer(`-${tag}`)
  }
  return {
    device,
    calls,
    holdCallsOpen: () => {
      holdOpen = true
    },
    settleAll: () => {
      holdOpen = false
      for (const settle of settles.splice(0)) {
        settle()
      }
    }
  }
}

/** The queue is microtasks; a case reads the device after they have run. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function lockOn(device: ScreenLockDevice) {
  return createMicrophoneScreenLock(device, 'quirky-mic')
}

describe('the lock a microphone holds', () => {
  it('takes the tag once and gives it back once', async () => {
    const { device, calls } = createTestDevice()
    const lock = lockOn(device)
    lock.hold()
    lock.release()
    await flush()
    expect(calls).toEqual(['+quirky-mic', '-quirky-mic'])
  })

  it('asks the device nothing for a hold it already has', async () => {
    const { device, calls } = createTestDevice()
    const lock = lockOn(device)
    lock.hold()
    lock.hold()
    await flush()
    expect(calls).toEqual(['+quirky-mic'])
  })

  it('asks the device nothing for a release of a tag it never took', async () => {
    const { device, calls } = createTestDevice()
    const lock = lockOn(device)
    lock.release()
    await flush()
    expect(calls).toEqual([])
    lock.hold()
    lock.release()
    lock.release()
    await flush()
    expect(calls).toEqual(['+quirky-mic', '-quirky-mic'])
  })

  it('never lets a slow activate land after the release that followed it', async () => {
    const { device, calls, holdCallsOpen, settleAll } = createTestDevice()
    const lock = lockOn(device)
    holdCallsOpen()
    lock.hold()
    await flush()
    lock.release()
    await flush()
    expect(calls).toEqual(['+quirky-mic'])
    settleAll()
    await flush()
    expect(calls).toEqual(['+quirky-mic', '-quirky-mic'])
  })

  it('keeps working after a call the device refused', async () => {
    const calls: string[] = []
    const device: ScreenLockDevice = {
      activate: (tag) => {
        calls.push(`+${tag}`)
        return Promise.reject(new Error('no current activity'))
      },
      deactivate: (tag) => {
        calls.push(`-${tag}`)
        return Promise.resolve()
      }
    }
    const lock = lockOn(device)
    lock.hold()
    lock.release()
    await flush()
    expect(calls).toEqual(['+quirky-mic', '-quirky-mic'])
    lock.hold()
    await flush()
    expect(calls).toEqual(['+quirky-mic', '-quirky-mic', '+quirky-mic'])
  })
})
