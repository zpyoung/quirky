import { expect, it } from 'vitest'
import { agentSessionLeaseAdmitsWriter } from '../../shared/agent-session-lease-adjudication'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session-record.test-fixture'
import { proveAgentSessionOwner, reserveAgentSessionOwner } from './agent-session-lease-transitions'
import { applyAgentSessionRestartAdjudication } from './agent-session-restart-lease-transitions'

it('reattaches only to the proved daemon start and keeps the live turn on its fence', () => {
  const lease = agentSessionLeaseFixture({ unreconciled: true })
  const relay = { protocolVersion: 52, daemonInstance: 'owner-start', relayId: 'relay-1' }
  const process = lease.ownerProcess
  if (!process) {
    throw new Error('Fixture must hold a live process')
  }
  const before = agentSessionRecordFixture({ ...lease, ownerProcess: { ...process, relay } })
  const probe = { outcome: 'identity-matched', matchedOn: ['provider-relay'], relay } as const
  const recovering = applyAgentSessionRestartAdjudication({ record: before, probe, now: 10_000 })
  const reservation = {
    record: recovering,
    expectedFence: lease.runtimeFence,
    reservation: {
      spawnToken: 'new-token',
      claimKeyId: 'key-1',
      handoffOperationId: null,
      leaseTtlMs: 60_000,
      now: 10_001
    }
  }
  expect(() =>
    reserveAgentSessionOwner({
      ...reservation,
      probe: { ...probe, relay: { ...relay, daemonInstance: 'replacement-start' } }
    })
  ).toThrow('agent_session_ownership_unknown')

  const adopted = reserveAgentSessionOwner({ ...reservation, probe }).record
  expect(agentSessionLeaseAdmitsWriter(adopted.lease)).toBe(false)
  const ready = proveAgentSessionOwner({
    record: adopted,
    fence: lease.runtimeFence,
    now: 10_002,
    leaseTtlMs: 60_000
  })
  expect(agentSessionLeaseAdmitsWriter(ready.lease)).toBe(true)
  expect(ready.lease).toMatchObject({
    runtimeFence: lease.runtimeFence,
    ownerProcess: { ...process, relay },
    reservedSpawnToken: process.spawnToken,
    provenHandleLinkId: lease.provenHandleLinkId
  })
  expect(ready.providerHandleChain).toEqual(before.providerHandleChain)
})

it('never releases a relay reservation on an unconfirmed spawn reply', () => {
  const before = agentSessionRecordFixture(
    agentSessionLeaseFixture({
      ownerProcess: null,
      claimStatus: 'reserved',
      handoffStage: 'new-owner-proving',
      pendingRelay: {
        protocolVersion: 52,
        daemonInstance: 'owner-start',
        clientId: 'launch-client'
      },
      unreconciled: true
    })
  )
  const held = applyAgentSessionRestartAdjudication({
    record: before,
    probe: { outcome: 'indeterminate', reason: 'no reply from daemon' },
    now: 10_000
  })
  expect(held.lease.handoffStage).toBe('recovering')
  expect(held.lease.pendingRelay).toEqual(before.lease.pendingRelay)
  const released = applyAgentSessionRestartAdjudication({
    record: held,
    probe: { outcome: 'reservation-unused' },
    now: 10_001
  })
  expect(released.lease.claimStatus).toBe('released')
  expect(released.lease.pendingRelay).toBeUndefined()
  expect(released.lease.runtimeFence).toBeGreaterThan(before.lease.runtimeFence)
})
