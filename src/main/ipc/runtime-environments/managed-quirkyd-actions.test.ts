import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../shared/runtime-environment-store', () => ({
  resolveEnvironment: () => ({ id: 'env-1' })
}))
vi.mock('../../ssh/quirkyd-runtime-maintenance', () => ({
  updateManagedQuirkydEnvironment: vi.fn(async () => ({ outcome: 'deferred' })),
  recoverManagedQuirkydEnvironment: vi.fn(async () => ({ outcome: 'refused' })),
  rollbackManagedQuirkydEnvironment: vi.fn(async () => ({ outcome: 'refused' }))
}))
vi.mock('../../managed-server/lifecycle/quirkyd-managed-launch-session', () => ({
  restartManagedQuirkydEnvironment: vi.fn(async () => ({ outcome: 'refused' }))
}))

import { getManagedQuirkydCrashLoopBrake } from '../../managed-server/lifecycle/quirkyd-managed-crash-loop'
import { createManagedQuirkydActions, restartManagedQuirkyd } from './managed-quirkyd-actions'

const CRASHED = { pid: 4242, version: '1.2.3', acquiredAt: '2026-11-04T10:00:00.000Z' }
const options = {
  getUserDataPath: () => '/user-data',
  getActiveEnvironmentId: () => null,
  invalidateTransport: () => {},
  clearHostServerNotes: () => {},
  clearHostServerStatus: () => {},
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these actions never reach the removal store.
  store: {} as never
}

function brakeHost(): void {
  const brake = getManagedQuirkydCrashLoopBrake()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only previousUnexpectedExit is read.
  const health = { previousUnexpectedExit: CRASHED } as never
  for (let i = 0; i < 3; i++) {
    brake.noteStarted('env-1', brake.resetEpoch('env-1'), health)
  }
  expect(brake.engaged('env-1')).toBe(true)
}

beforeEach(() => {
  getManagedQuirkydCrashLoopBrake().forget('env-1')
})

// A user's server action is explicit, like Connect.
describe('explicit server actions on a host braked for crashing', () => {
  it('Restart re-arms automatic starts', async () => {
    brakeHost()
    await restartManagedQuirkyd(options, 'env-1')
    expect(getManagedQuirkydCrashLoopBrake().engaged('env-1')).toBe(false)
  })

  it.each([
    ['Update', () => createManagedQuirkydActions(options).update('env-1', false)],
    ['Rollback', () => createManagedQuirkydActions(options).rollback('env-1')],
    ['Recover', () => createManagedQuirkydActions(options).recover('env-1', false)]
  ])('%s re-arms automatic starts', async (_action, run) => {
    brakeHost()
    await run()
    expect(getManagedQuirkydCrashLoopBrake().engaged('env-1')).toBe(false)
  })
})
