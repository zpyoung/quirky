import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPair, publicKeyToBase64 } from '../../../shared/e2ee-crypto'
import { encodePairingOffer, type PairingOffer } from '../../../shared/pairing'
import { addEnvironmentFromPairingCode } from '../../../shared/runtime-environment-store'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/electron-remote-runtime-client-capabilities'
import {
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../shared/agent-session-runtime-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../shared/remote-runtime-client-capabilities'
import { candidateCheckpointRequestCapabilities } from '../../../shared/rpc-contract/structured-agent-session-candidate-checkpoint-params'
import { parseRuntimeClientCapabilities } from '../../runtime/rpc/runtime-client-capabilities'
import {
  callRuntimeEnvironment,
  subscribeRuntimeEnvironment
} from './runtime-environment-transport-routing'
import { resetSharedControlSupport } from './runtime-environment-shared-control-support'
import type { RuntimeCapability } from '../../../shared/protocol-version'
import type * as RemoteRuntimeClient from '../../../shared/remote-runtime-client'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const sendOneShot = vi.fn(
  async (
    _connection: unknown,
    _method: string,
    _params: unknown,
    _timeoutMs: number,
    _envelope: unknown,
    _signal: unknown,
    _caps: readonly RuntimeCapability[]
  ) => ({ ok: true, result: { ok: true }, _meta: { runtimeId: 'runtime-1' } })
)
const sendCached = vi.fn(async (..._args: unknown[]) => ({
  ok: true,
  result: { ok: true },
  _meta: { runtimeId: 'runtime-1' }
}))
vi.mock('./runtime-environment-abortable-requests', () => ({
  sendRemoteRuntimeRequestAbortable: (
    connection: unknown,
    method: string,
    params: unknown,
    timeoutMs: number,
    envelope: unknown,
    signal: unknown,
    caps: readonly RuntimeCapability[]
  ) => sendOneShot(connection, method, params, timeoutMs, envelope, signal, caps),
  sendRemoteRuntimeConnectionRequestAbortable: (...args: unknown[]) => sendCached(...args)
}))

const subscribeRequest = vi.fn(async (..._args: unknown[]) => ({ close: () => undefined }))
vi.mock('../../../shared/remote-runtime-client', async (importOriginal) => {
  const actual = await importOriginal<typeof RemoteRuntimeClient>()
  return {
    ...actual,
    subscribeRemoteRuntimeRequest: (...args: unknown[]) => subscribeRequest(...args)
  }
})

let userDataPath: string

function seedEnvironment(): string {
  const keyPair = generateKeyPair()
  const offer: PairingOffer = {
    v: 2,
    endpoint: 'ws://127.0.0.1:9',
    deviceToken: 'a'.repeat(48),
    publicKeyB64: publicKeyToBase64(keyPair.publicKey)
  }
  return addEnvironmentFromPairingCode(userDataPath, {
    name: 'checkpoint-host',
    pairingCode: encodePairingOffer(offer)
  }).id
}

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'quirky-checkpoint-routing-'))
  sendOneShot.mockClear()
  sendCached.mockClear()
  subscribeRequest.mockClear()
})

afterEach(() => {
  resetSharedControlSupport()
  rmSync(userDataPath, { recursive: true, force: true })
})

const PAIR = [
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY
] as const

function sentCaps(): readonly RuntimeCapability[] {
  const call = sendOneShot.mock.calls.at(-1)
  if (!call) {
    throw new Error('no one-shot request was sent')
  }
  return call[6] as readonly RuntimeCapability[]
}

describe('checkpoint request negotiation in the main transport', () => {
  it('derives the checkpoint pair only from the exact checkpoint method names', () => {
    expect(candidateCheckpointRequestCapabilities('agentSession.candidateCheckpoints')).toEqual(
      PAIR
    )
    expect(
      candidateCheckpointRequestCapabilities('agentSession.candidateCheckpointExport')
    ).toEqual(PAIR)
    expect(
      candidateCheckpointRequestCapabilities('agentSession.candidateCheckpointExportCleanup')
    ).toEqual(PAIR)
    expect(candidateCheckpointRequestCapabilities('agentSession.send')).toBeUndefined()
    expect(
      candidateCheckpointRequestCapabilities('agentSession.candidateCheckpoints2')
    ).toBeUndefined()
    const declared = remoteRuntimeClientCapabilities([...PAIR])
    expect(parseRuntimeClientCapabilities(declared)).toEqual(declared)
  })

  it('sends a remote checkpoint call one-shot with only the checkpoint pair', async () => {
    const environmentId = seedEnvironment()
    const response = await callRuntimeEnvironment(
      userDataPath,
      environmentId,
      'agentSession.candidateCheckpointRecord',
      { sessionId: 'chat-1', objectiveRevision: 'rev-1' },
      1000
    )
    expect(response.ok).toBe(true)
    expect(sendOneShot).toHaveBeenCalledTimes(1)
    expect(sentCaps()).toEqual(PAIR)
    expect(sendCached).not.toHaveBeenCalled()
  })

  it('keeps the released identity list for other remote calls', async () => {
    const environmentId = seedEnvironment()
    await callRuntimeEnvironment(
      userDataPath,
      environmentId,
      'agentSession.agents',
      { sessionId: 'chat-1' },
      1000
    )
    expect(sendCached).not.toHaveBeenCalled()
    const caps = sentCaps()
    expect(caps).toEqual(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES)
    expect(caps).toContain('agent-session.structured.kimi-copilot.v1')
    expect(caps).not.toContain(AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY)
  })

  it('negotiates the pair on the abortable (subscribe) path too', async () => {
    const environmentId = seedEnvironment()
    const subscription = await subscribeRuntimeEnvironment(
      userDataPath,
      environmentId,
      'agentSession.candidateCheckpoints',
      { sessionId: 'chat-1', objectiveRevision: 'rev-1' },
      1000,
      { onEvent: () => undefined, onClose: () => undefined }
    )
    subscription.close()
    expect(subscribeRequest).toHaveBeenCalledTimes(1)
    const options = subscribeRequest.mock.calls[0]?.[5] as {
      clientCapabilities: readonly RuntimeCapability[]
    }
    expect(options.clientCapabilities).toEqual(PAIR)
  })
})
