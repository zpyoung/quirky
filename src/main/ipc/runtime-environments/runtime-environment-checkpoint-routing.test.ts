import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPair, publicKeyToBase64 } from '../../../shared/e2ee-crypto'
import { encodePairingOffer, type PairingOffer } from '../../../shared/pairing'
import {
  addEnvironmentFromPairingCode,
  updateEnvironmentFromPairingCode
} from '../../../shared/runtime-environment-store'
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
import type { RuntimeCapability } from '../../../shared/protocol-version'
import type * as RemoteRuntimeClient from '../../../shared/remote-runtime-client'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const spies = vi.hoisted(() => ({
  sendOneShot: vi.fn(
    async (
      _connection: unknown,
      _method: string,
      _params: unknown,
      _timeoutMs: number,
      _envelope: unknown,
      _signal: unknown,
      _caps: readonly RuntimeCapability[]
    ) => ({ ok: true, result: { ok: true }, _meta: { runtimeId: 'runtime-1' } })
  ),
  sendCached: vi.fn(async (..._args: unknown[]) => ({
    ok: true,
    result: { ok: true },
    _meta: { runtimeId: 'runtime-1' }
  })),
  subscribeRequest: vi.fn(async (..._args: unknown[]) => ({ close: () => undefined })),
  probeRuntimeId: 'runtime-1',
  supported: false,
  preflightRuntimeId: 'runtime-1',
  sentRpcs: [] as string[],
  preflightCaps: [] as readonly RuntimeCapability[]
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
  ) => spies.sendOneShot(connection, method, params, timeoutMs, envelope, signal, caps),
  sendRemoteRuntimeConnectionRequestAbortable: (...args: unknown[]) => spies.sendCached(...args)
}))

vi.mock('./runtime-environment-shared-control-support', () => ({
  resetSharedControlSupport: () => undefined,
  supportsSharedControl: async (
    _userDataPath: string,
    environment: { id: string },
    _connection: unknown,
    _timeoutMs: number
  ) => ({
    kind: spies.supported ? 'supported' : 'unsupported',
    runtimeId: spies.probeRuntimeId,
    evidence: {
      environmentId: environment.id,
      pairingKey: 'test-pairing',
      epoch: 0,
      sequence: 0
    }
  })
}))

vi.mock('../../../shared/remote-runtime-client', async (importOriginal) => {
  const actual = await importOriginal<typeof RemoteRuntimeClient>()
  return {
    ...actual,
    subscribeRemoteRuntimeRequest: (...args: unknown[]) => spies.subscribeRequest(...args),
    sendRemoteRuntimeRequestWithStatusPreflight: async (
      _connection: unknown,
      method: string,
      _params: unknown,
      _timeoutMs: number,
      validateStatus: (status: unknown) => void,
      _envelope: unknown,
      caps: readonly RuntimeCapability[]
    ) => {
      spies.preflightCaps = caps
      validateStatus({ ok: true, result: { runtimeId: spies.preflightRuntimeId } })
      spies.sentRpcs.push(method)
      return { ok: true, result: { ok: true }, _meta: { runtimeId: spies.preflightRuntimeId } }
    }
  }
})

let userDataPath: string

function seedEnvironment(runtimeId?: string): string {
  const keyPair = generateKeyPair()
  const offer: PairingOffer = {
    v: 2,
    endpoint: 'ws://127.0.0.1:9',
    deviceToken: 'a'.repeat(48),
    publicKeyB64: publicKeyToBase64(keyPair.publicKey)
  }
  const code = encodePairingOffer(offer)
  const added = addEnvironmentFromPairingCode(userDataPath, {
    name: 'checkpoint-host',
    pairingCode: code
  })
  if (!runtimeId) {
    return added.id
  }
  // A real identity record: a pinned call is refused by the revision guard until the
  // environment record itself carries the runtime it expects.
  return updateEnvironmentFromPairingCode(userDataPath, added.id, {
    pairingCode: code,
    runtimeId
  }).id
}

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'quirky-checkpoint-routing-'))
  spies.sendOneShot.mockClear()
  spies.sendCached.mockClear()
  spies.subscribeRequest.mockClear()
  spies.probeRuntimeId = 'runtime-1'
  spies.supported = false
  spies.preflightRuntimeId = 'runtime-1'
  spies.sentRpcs = []
  spies.preflightCaps = []
})

afterEach(() => {
  rmSync(userDataPath, { recursive: true, force: true })
})

const PAIR = [
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY
] as const

function sentCaps(): readonly RuntimeCapability[] {
  const call = spies.sendOneShot.mock.calls.at(-1)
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
    expect(spies.sendOneShot).toHaveBeenCalledTimes(1)
    expect(sentCaps()).toEqual(PAIR)
    expect(spies.sendCached).not.toHaveBeenCalled()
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
    expect(spies.sendCached).not.toHaveBeenCalled()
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
    expect(spies.subscribeRequest).toHaveBeenCalledTimes(1)
    const options = spies.subscribeRequest.mock.calls[0]?.[5] as {
      clientCapabilities: readonly RuntimeCapability[]
    }
    expect(options.clientCapabilities).toEqual(PAIR)
  })

  it('sends a pinned checkpoint call over the one-shot path when the route is supported', async () => {
    spies.supported = true
    const environmentId = seedEnvironment('runtime-1')
    const response = await callRuntimeEnvironment(
      userDataPath,
      environmentId,
      'agentSession.candidateCheckpointRestore',
      { sessionId: 'chat-1', objectiveRevision: 'rev-1', candidate: 1, previewId: 'preview-1' },
      1000,
      undefined,
      undefined,
      { expectedEnvironmentRuntimeId: 'runtime-1' }
    )
    expect(response.ok).toBe(true)
    expect(spies.preflightCaps).toEqual(PAIR)
    expect(spies.sentRpcs).toEqual(['agentSession.candidateCheckpointRestore'])
  })

  it('refuses a pinned checkpoint call before the RPC when the runtime changed', async () => {
    spies.supported = true
    const environmentId = seedEnvironment('runtime-1')
    spies.preflightRuntimeId = 'runtime-2'
    const response = await callRuntimeEnvironment(
      userDataPath,
      environmentId,
      'agentSession.candidateCheckpointRestore',
      { sessionId: 'chat-1', objectiveRevision: 'rev-1', candidate: 1, previewId: 'preview-1' },
      1000,
      undefined,
      undefined,
      { expectedEnvironmentRuntimeId: 'runtime-1' }
    )
    expect(response.ok).toBe(false)
    expect(spies.preflightCaps).toEqual(PAIR)
    expect(spies.sentRpcs).toEqual([])
  })
})
