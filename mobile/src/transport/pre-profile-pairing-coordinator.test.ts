import { describe, expect, it, vi } from 'vitest'
import {
  PairingCodeRejectedError,
  pairingFailureMessage,
  startPreProfilePairing
} from './pre-profile-pairing-coordinator'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { AUTH_REJECTED } from './rpc-client-authentication-retry'
import type { HostProfile, PairingOffer, RpcResponse } from './types'
import type { connect, RpcClient } from './rpc-client'

vi.mock('expo-crypto', () => ({ getRandomBytes: (length: number) => new Uint8Array(length) }))

vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED' }))

const now = Date.UTC(2026, 6, 13)
const directOffer: PairingOffer = {
  v: 2,
  endpoint: 'ws://192.168.1.10:6768',
  deviceToken: 'device-token',
  publicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
}

const HOST_ID = `host-${now}`
const paired = () => rpcTestClient([rpcOk({ version: '1.0.0' })])
const answering = (result: unknown) => rpcTestClient([rpcOk(result)])
const refusing = () => rpcTestClient([rpcFail('unauthorized', 'unauthorized')])

function dependencies(client: RpcClient, events: string[]) {
  return {
    connectDirect: vi.fn(
      (..._args: Parameters<typeof connect>) => (events.push('connect'), client)
    ),
    resolveHostIdentity: vi.fn(async (_publicKeyB64: string, hostId: string) => ({
      id: hostId,
      name: 'Blue Whale'
    })),
    savePairedHost: vi.fn(async (_host: HostProfile) => {
      events.push('save-host')
    }),
    recordDescriptorFromStatus: vi.fn(() => {
      events.push('record-descriptor')
    }),
    exchangeTicket: vi.fn(async (args: { ticket: string }) => args.ticket),
    now: () => now
  }
}

function savedRow(id: string, name: string): HostProfile {
  return {
    id,
    name,
    endpoint: directOffer.endpoint,
    deviceToken: directOffer.deviceToken,
    publicKeyB64: directOffer.publicKeyB64,
    lastConnected: now
  }
}

function pair(
  deps: ReturnType<typeof dependencies>,
  offer: PairingOffer = directOffer
): ReturnType<typeof startPreProfilePairing> {
  return startPreProfilePairing({ offer, timeoutMs: 5_000, dependencies: deps })
}

describe('pre-profile pairing coordinator', () => {
  it('rejects runtime access links before dialing or saving a host', async () => {
    const events: string[] = []
    const attempt = pair(dependencies(answering(null), events), {
      ...directOffer,
      scope: 'runtime'
    })

    await expect(attempt.result).rejects.toThrow('Settings → Mobile')
    expect(events).toEqual([])
  })

  it('pairs over the direct endpoint and saves the host', async () => {
    const events: string[] = []
    const client = paired()
    const deps = dependencies(client, events)

    const attempt = pair(deps)

    await expect(attempt.result).resolves.toEqual({ hostId: HOST_ID })
    expect(deps.savePairedHost).toHaveBeenCalledWith(savedRow(HOST_ID, 'Blue Whale'))
    expect(events).toEqual(['connect', 'save-host', 'record-descriptor'])
  })

  it('saves the token the desktop accepted in exchange for the scanned code', async () => {
    const events: string[] = []
    const deps = dependencies(paired(), events)
    deps.exchangeTicket.mockResolvedValue('f'.repeat(48))

    await pair(deps).result

    expect(deps.savePairedHost).toHaveBeenCalledWith(
      expect.objectContaining({ deviceToken: 'f'.repeat(48), endpoint: directOffer.endpoint })
    )
  })

  it('reports an expired or replaced code when the desktop refuses it, and saves nothing', async () => {
    const refusedReply = dependencies(refusing(), [])
    const refusedRequest = rpcTestClient([])
    refusedRequest.sendRequest.mockRejectedValue(new Error(AUTH_REJECTED))
    const refusedThrow = dependencies(refusedRequest, [])

    for (const deps of [refusedReply, refusedThrow]) {
      const attempt = pair(deps)
      const error = await attempt.result.catch((e: unknown) => e)
      expect(error).toBeInstanceOf(PairingCodeRejectedError)
      expect(pairingFailureMessage(error, false, 5_000)).toMatch(
        /expired, was already used, or was replaced/
      )
      expect(deps.savePairedHost).not.toHaveBeenCalled()
    }
  })

  it('reuses the existing host id and name when re-pairing the same desktop key (no duplicate)', async () => {
    // STA-1840: re-pairing a desktop already stored under a different id must
    // merge into that card, not mint a new host-${now} and duplicate the row.
    const events: string[] = []
    const client = paired()
    const deps = dependencies(client, events)
    deps.resolveHostIdentity = vi.fn(async (publicKeyB64: string, newHostId: string) => {
      expect(publicKeyB64).toBe(directOffer.publicKeyB64)
      expect(newHostId).toBe(HOST_ID)
      return { id: 'host-existing', name: 'Studio Mac' }
    })

    const attempt = pair(deps)

    await expect(attempt.result).resolves.toEqual({ hostId: 'host-existing' })
    expect(deps.savePairedHost).toHaveBeenCalledWith(savedRow('host-existing', 'Studio Mac'))
  })

  it('hands the winning status to the descriptor recorder only after the host is saved', async () => {
    const events: string[] = []
    const client = answering({ machineName: 'm4airs-Air', hostPlatform: 'darwin' })
    const deps = dependencies(client, events)
    const attempt = pair(deps)

    await expect(attempt.result).resolves.toEqual({ hostId: HOST_ID })
    expect(events).toEqual(['connect', 'save-host', 'record-descriptor'])
    expect(deps.recordDescriptorFromStatus).toHaveBeenCalledWith(
      HOST_ID,
      expect.objectContaining({ machineName: 'm4airs-Air', hostPlatform: 'darwin' })
    )
  })

  it('pairs a desktop whose status reply is unreadable, recording no descriptor', async () => {
    const deps = dependencies(answering(null), [])
    const attempt = pair(deps)

    await expect(attempt.result).resolves.toEqual({ hostId: HOST_ID })
    expect(deps.savePairedHost).toHaveBeenCalledOnce()
    expect(deps.recordDescriptorFromStatus).not.toHaveBeenCalled()
  })

  it('still resolves a saved pairing when descriptor recording throws', async () => {
    const events: string[] = []
    const client = answering({ machineName: 'm4airs-Air', hostPlatform: 'darwin' })
    const deps = dependencies(client, events)
    deps.recordDescriptorFromStatus.mockImplementation(() => {
      throw new Error('storage unavailable')
    })
    const attempt = pair(deps)

    await expect(attempt.result).resolves.toEqual({ hostId: HOST_ID })
    expect(deps.savePairedHost).toHaveBeenCalledOnce()
  })

  it('ignores relay material in an offer from an older desktop and pairs directly', async () => {
    const events: string[] = []
    const deps = dependencies(paired(), events)
    const offer: PairingOffer = {
      ...directOffer,
      relay: {
        v: 1,
        directorUrl: 'https://relay.example',
        cellUrl: 'https://relay-c1.example',
        assignmentEpoch: 7,
        relayHostId: 'AbCdEf0123_-xyZ9',
        inviteToken: 'abcdefghijklmnopqrstuvwxyzABCDEFGH012345678',
        inviteExpiresAt: now + 300_000,
        e2eeFraming: 2
      }
    }

    await expect(pair(deps, offer).result).resolves.toEqual({ hostId: HOST_ID })

    expect(deps.connectDirect).toHaveBeenCalledOnce()
    expect(deps.savePairedHost).toHaveBeenCalledWith(
      expect.not.objectContaining({ relay: expect.anything() })
    )
  })

  it('saves nothing when the desktop refuses the status probe', async () => {
    const deps = dependencies(refusing(), [])

    await expect(pair(deps).result).rejects.toThrow()

    expect(deps.savePairedHost).not.toHaveBeenCalled()
  })

  it('cancels the disposable physical client without publishing a host', async () => {
    let resolveStatus!: (response: RpcResponse) => void
    const status = new Promise<RpcResponse>((resolve) => {
      resolveStatus = resolve
    })
    const client = rpcTestClient(() => status)
    const deps = dependencies(client, [])
    const attempt = pair(deps)
    await vi.waitFor(() => expect(client.sendRequest).toHaveBeenCalledWith('status.get'))
    attempt.dispose()
    resolveStatus(rpcOk({ version: '1.0.0' }))

    await expect(attempt.result).rejects.toThrow(/cancelled/)
    expect(client.close).toHaveBeenCalledOnce()
    expect(deps.savePairedHost).not.toHaveBeenCalled()
  })
})
