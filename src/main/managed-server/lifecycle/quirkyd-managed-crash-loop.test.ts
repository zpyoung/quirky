import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getRemoteHostPlatform } from '../../ssh/ssh-remote-platform'

vi.mock('../install/quirkyd-remote-context', () => ({
  resolveQuirkydRemoteContext: vi.fn(async () => ({
    connection: {},
    host: executionHost,
    remoteHome: '/home/u',
    userDataDir: '/home/u/.quirky'
  }))
}))
vi.mock('./quirkyd-managed-wake', () => ({ wakeStoppedManagedQuirkyd: vi.fn() }))
vi.mock('../activation/quirkyd-activation-record-store', () => ({
  readQuirkydActivationRecord: vi.fn(async () => ({ active: 'quirkyd-1.2.3' }))
}))
vi.mock('../../ssh/quirkyd-recovery-slot', () => ({
  quirkydSlotDir: (_slot: unknown, version: string) => `/home/u/.quirky-remote/${version}`
}))
vi.mock('../install/quirkyd-remote-record-file', () => ({
  // The latched run's lock: left behind when it died, removed when it stopped cleanly.
  readBoundedQuirkydRemoteRecord: vi.fn(async () => ({ state: 'present', raw: '{}' }))
}))
vi.mock('../install/quirkyd-remote-runtime-control', () => ({
  // The answering machine's boot id, hostname, machine id, boot time and clock (seconds).
  execQuirkydRemote: vi.fn(async () => 'boot-a\nnode-1\nmachine-1\n1000\n2000\n')
}))
vi.mock('../install/quirkyd-remote-log-tail', () => ({
  withQuirkydLogTail: vi.fn(
    async (_target: unknown, _slotDir: string, message: string) =>
      `${message}\nLast lines of quirkyd.log:\n# Fatal process out of memory`
  )
}))

import { wakeStoppedManagedQuirkyd } from './quirkyd-managed-wake'
import { readBoundedQuirkydRemoteRecord } from '../install/quirkyd-remote-record-file'
import { execQuirkydRemote } from '../install/quirkyd-remote-runtime-control'
import { QuirkydLaunchReadinessError } from '../../ssh/quirkyd-active-readiness'
import {
  ensureManagedQuirkydServing,
  setManagedQuirkydStartListener,
  type QuirkydManagedServingInput
} from './quirkyd-managed-serving'
import { getManagedQuirkydCrashLoopBrake } from './quirkyd-managed-crash-loop'
import { forgetManagedQuirkydAutomaticFailures } from './quirkyd-managed-tunnel'

const listener = { starting: vi.fn(), settled: vi.fn() }
let generation = 1
let executionHost = getRemoteHostPlatform('linux-x64')
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the transport generation is read; the remote context is mocked.
const connection = { getConnectGeneration: () => generation } as never

function input(): QuirkydManagedServingInput {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the id is read.
    environment: { id: 'env-1' } as never,
    target: { id: 'ssh-1', label: 'Box', host: 'box', port: 22, username: 'me' },
    connection,
    remotePort: 6768,
    probe: vi.fn(async () => false)
  }
}

type Wake = Awaited<ReturnType<typeof wakeStoppedManagedQuirkyd>>

/** A stopped slot: the wake consults the launch gate, then launches as `launch` does. */
let launches = 0
function stoppedSlotLaunches(launch: (onStarting?: () => void) => Promise<Wake>): void {
  vi.mocked(wakeStoppedManagedQuirkyd).mockImplementation(async (_slot, onStarting, mayLaunch) => {
    if (mayLaunch && !mayLaunch()) {
      return { outcome: 'launch-refused' }
    }
    launches += 1
    return launch(onStarting)
  })
}

/** Each restarted quirkyd reports how the run before it ended. */
function startsReporting(previousUnexpectedExit: unknown): void {
  stoppedSlotLaunches(async (onStarting) => {
    onStarting?.()
    const health = { previousIdleStop: null, previousUnexpectedExit }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only health is read.
    return { outcome: 'started', readiness: { health } as never }
  })
}

// A fresh transport each time, as a reconnect after each crash would give.
async function findStopped() {
  generation += 1
  return ensureManagedQuirkydServing(input())
}

const CRASHED = { pid: 4242, version: '1.2.3', acquiredAt: '2026-11-04T10:00:00.000Z' }

afterEach(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  vi.clearAllMocks()
  launches = 0
  executionHost = getRemoteHostPlatform('linux-x64')
  // Drop one-shot answers a test left unread.
  vi.mocked(execQuirkydRemote)
    .mockReset()
    .mockResolvedValue('boot-a\nnode-1\nmachine-1\n1000\n2000\n')
  vi.mocked(readBoundedQuirkydRemoteRecord)
    .mockReset()
    .mockResolvedValue({ state: 'present', raw: '{}' })
  getManagedQuirkydCrashLoopBrake().forget('env-1')
  setManagedQuirkydStartListener(listener)
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('a managed quirkyd that keeps exiting unexpectedly', () => {
  it('stops restarting it after three unexpected exits and shows why and how to recover', async () => {
    startsReporting(CRASHED)
    for (let i = 0; i < 3; i++) {
      expect(await findStopped()).toMatchObject({ state: 'started' })
    }

    const serving = await findStopped()

    expect(launches).toBe(3)
    expect(serving).toEqual({
      state: 'unverifiable',
      detail: expect.stringContaining(
        'Check /home/u/.quirky-remote/quirkyd-1.2.3/quirkyd.log on the host, fix the cause, then disconnect and reconnect the host to try again.\nLast lines of quirkyd.log:\n# Fatal process out of memory'
      )
    })
    expect(listener.settled).toHaveBeenLastCalledWith(expect.anything(), 'env-1', serving)
  })

  it('keeps restarting a server whose earlier runs stopped cleanly or predate the report', async () => {
    for (const report of [null, undefined, null, undefined]) {
      startsReporting(report)
      expect(await findStopped()).toMatchObject({ state: 'started' })
    }
    expect(launches).toBe(4)
  })

  it('also stops after starts that die before becoming ready, counting each run once', async () => {
    stoppedSlotLaunches(async (onStarting) => {
      onStarting?.()
      throw new QuirkydLaunchReadinessError('rejected', 'quirkyd did not become ready')
    })
    await findStopped()
    // The next quirkyd reports the run that just failed to start; it is already counted.
    startsReporting(CRASHED)
    await findStopped()
    await findStopped()
    expect(await findStopped()).toMatchObject({ state: 'started' })

    expect(await findStopped()).toMatchObject({ state: 'unverifiable' })
    expect(launches).toBe(4)
  })

  it.each(['fenced', 'recovery-refused'] as const)(
    'counts starts that fail while recovering an interrupted activation (%s)',
    async (outcome) => {
      stoppedSlotLaunches(async () => ({
        outcome,
        reason: 'The host remains fenced.',
        launchFailure: new QuirkydLaunchReadinessError('rejected', 'quirkyd did not become ready')
      }))
      for (let i = 0; i < 3; i++) {
        await findStopped()
      }

      expect(await findStopped()).toMatchObject({
        detail: expect.stringContaining('Quirky stopped restarting its server on Box')
      })
      expect(launches).toBe(3)
    }
  )

  it('still reports a braked host whose server is running as it is', async () => {
    startsReporting(CRASHED)
    for (let i = 0; i < 3; i++) {
      await findStopped()
    }
    // A live slot never reaches the launch decision.
    vi.mocked(wakeStoppedManagedQuirkyd).mockResolvedValueOnce({ outcome: 'serving' })

    expect(await findStopped()).toEqual({
      state: 'unverifiable',
      detail: 'This host’s Quirky server process is live but is not answering.'
    })
  })

  // A pong from just before the brake engaged may be from a run that has since gone.
  it('does not count an answer from before the brake engaged as served', async () => {
    const brakeEngagesAt = Date.parse('2026-11-05T12:00:00.000Z')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(brakeEngagesAt)
    stoppedSlotLaunches(async () => {
      throw new QuirkydLaunchReadinessError('rejected', 'quirkyd did not become ready')
    })
    for (let i = 0; i < 3; i++) {
      await findStopped()
    }
    const beforeBrake = brakeEngagesAt - 1_000
    generation += 1
    await ensureManagedQuirkydServing({ ...input(), answeredAt: () => beforeBrake })
    vi.mocked(readBoundedQuirkydRemoteRecord).mockResolvedValueOnce({ state: 'absent' })

    expect(await findStopped()).toMatchObject({ state: 'unverifiable' })
    expect(launches).toBe(3)
  })

  it('does not count a live but unanswering run as served', async () => {
    stoppedSlotLaunches(async () => {
      throw new QuirkydLaunchReadinessError('rejected', 'quirkyd did not become ready')
    })
    for (let i = 0; i < 3; i++) {
      await findStopped()
    }
    vi.mocked(wakeStoppedManagedQuirkyd).mockResolvedValueOnce({ outcome: 'serving' })
    await findStopped()
    // Its lock going away is not a served run's clean exit.
    vi.mocked(readBoundedQuirkydRemoteRecord).mockResolvedValueOnce({ state: 'absent' })

    expect(await findStopped()).toMatchObject({ state: 'unverifiable' })
    expect(launches).toBe(3)
  })

  it.each([
    ['crashed after serving', () => startsReporting(CRASHED)],
    [
      'never became ready',
      () =>
        stoppedSlotLaunches(async () => {
          throw new QuirkydLaunchReadinessError('rejected', 'quirkyd did not become ready')
        })
    ]
  ])(
    'wakes it again once the same machine rebooted after runs that %s',
    async (_case, failEachRun) => {
      failEachRun()
      for (let i = 0; i < 3; i++) {
        await findStopped()
      }
      startsReporting(null)

      expect(await findStopped()).toMatchObject({ state: 'unverifiable' })
      vi.mocked(execQuirkydRemote).mockResolvedValueOnce('boot-b\nnode-1\nmachine-1\n3000\n3100\n')
      expect(await findStopped()).toMatchObject({ state: 'started' })
    }
  )

  it('wakes a macOS host only after fresh boot evidence from the same machine', async () => {
    executionHost = getRemoteHostPlatform('darwin-arm64')
    const machine = '"IOPlatformUUID" = "A1234567-1234-1234-1234-123456789ABC"'
    const otherMachine = '"IOPlatformUUID" = "B1234567-1234-1234-1234-123456789ABC"'
    let output = `boot-a\nnode-1\n${machine}\n1000\n2000\n`
    vi.mocked(execQuirkydRemote).mockImplementation(async (_slot, command) =>
      command.includes('/proc/') ? '' : output
    )
    stoppedSlotLaunches(async () => {
      throw new QuirkydLaunchReadinessError('rejected', 'quirkyd did not become ready')
    })
    for (let i = 0; i < 3; i++) {
      await findStopped()
    }
    startsReporting(null)

    expect(await findStopped()).toMatchObject({ state: 'unverifiable' })
    output = `boot-b\nnode-1\n${otherMachine}\n3000\n3100\n`
    expect(await findStopped()).toMatchObject({ state: 'unverifiable' })
    output = `boot-b\nnode-1\n${machine}\n3000\n3100\n`
    expect(await findStopped()).toMatchObject({ state: 'started' })
    expect(launches).toBe(4)
  })

  // A lock from before the loop (or from another machine) says nothing about this machine's boot.
  it('stays braked when only the leftover lock comes from another boot', async () => {
    stoppedSlotLaunches(async () => {
      throw new QuirkydLaunchReadinessError('rejected', 'quirkyd did not become ready')
    })
    for (let i = 0; i < 3; i++) {
      await findStopped()
    }
    const oldBootLock = JSON.stringify({
      pid: 4343,
      startedAtMs: 1,
      bootId: 'boot-old',
      identity: '1000',
      version: '1.2.3',
      acquiredAt: '2026-11-03T10:05:00.000Z',
      nonce: 'n'
    })
    vi.mocked(readBoundedQuirkydRemoteRecord).mockResolvedValueOnce({
      state: 'present',
      raw: oldBootLock
    })

    expect(await findStopped()).toMatchObject({ state: 'unverifiable' })
    expect(launches).toBe(3)
  })

  it('stays braked without a machine id to tell this machine apart', async () => {
    vi.mocked(execQuirkydRemote).mockResolvedValue('boot-a\nnode-1\n\n1000\n2000\n')
    startsReporting(CRASHED)
    for (let i = 0; i < 3; i++) {
      await findStopped()
    }
    vi.mocked(execQuirkydRemote).mockResolvedValue('boot-b\nnode-1\n\n3000\n3100\n')

    expect(await findStopped()).toMatchObject({ state: 'unverifiable' })
  })

  // Cloned machines share hostname and machine id; one booted before the brake engaged is not a reboot.
  it('stays braked when a clone that booted earlier answers', async () => {
    startsReporting(CRASHED)
    for (let i = 0; i < 3; i++) {
      await findStopped()
    }
    vi.mocked(execQuirkydRemote).mockResolvedValueOnce('boot-b\nnode-1\nmachine-1\n500\n3100\n')

    expect(await findStopped()).toMatchObject({ state: 'unverifiable' })
    expect(launches).toBe(3)
  })

  // Shared homes: login nodes behind one hostname may answer, each with its own boot.
  it('stays braked when a different machine answers', async () => {
    startsReporting(CRASHED)
    for (let i = 0; i < 3; i++) {
      await findStopped()
    }
    vi.mocked(execQuirkydRemote).mockResolvedValueOnce('boot-b\nnode-1\nmachine-2\n3000\n3100\n')

    expect(await findStopped()).toMatchObject({ state: 'unverifiable' })
    expect(launches).toBe(3)
  })

  it('wakes it again once a start that timed out later served and then stopped cleanly', async () => {
    stoppedSlotLaunches(async () => {
      throw new QuirkydLaunchReadinessError('rejected', 'quirkyd did not become ready')
    })
    for (let i = 0; i < 3; i++) {
      await findStopped()
    }
    // The last of them came up after all.
    generation += 1
    expect(await ensureManagedQuirkydServing({ ...input(), probe: async () => true })).toEqual({
      state: 'serving'
    })
    startsReporting(null)
    vi.mocked(readBoundedQuirkydRemoteRecord).mockResolvedValueOnce({ state: 'absent' })

    expect(await findStopped()).toMatchObject({ state: 'started' })
  })

  it('wakes it again once the run it braked on later stopped cleanly', async () => {
    startsReporting(CRASHED)
    for (let i = 0; i < 3; i++) {
      await findStopped()
    }
    vi.mocked(readBoundedQuirkydRemoteRecord).mockResolvedValueOnce({ state: 'absent' })

    expect(await findStopped()).toMatchObject({ state: 'started' })
  })

  it('does not let overlapping checks launch past the cap', async () => {
    startsReporting(CRASHED)
    await findStopped()
    await findStopped()

    generation += 1
    const first = ensureManagedQuirkydServing(input())
    generation += 1
    const second = ensureManagedQuirkydServing(input())
    await Promise.all([first, second])

    expect(launches).toBe(3)
  })

  it('does not let a start begun before a reconnect count against it', async () => {
    let finish = (): void => {}
    vi.mocked(wakeStoppedManagedQuirkyd).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (finish = resolve))
      const health = { previousUnexpectedExit: CRASHED }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only health is read.
      return { outcome: 'started', readiness: { health } as never }
    })
    const pending = findStopped()
    await vi.waitFor(() => expect(wakeStoppedManagedQuirkyd).toHaveBeenCalledOnce())
    forgetManagedQuirkydAutomaticFailures('/unused-user-data', 'env-1')
    finish()
    await pending

    startsReporting(CRASHED)
    await findStopped()
    await findStopped()
    expect(await findStopped()).toMatchObject({ state: 'started' })
  })

  it('restarts it again once the user reconnects', async () => {
    startsReporting(CRASHED)
    for (let i = 0; i < 3; i++) {
      await findStopped()
    }
    expect(await findStopped()).toMatchObject({ state: 'unverifiable' })

    // What an explicit Connect on the host runs.
    forgetManagedQuirkydAutomaticFailures('/unused-user-data', 'env-1')

    expect(await findStopped()).toMatchObject({ state: 'started' })
  })
})
