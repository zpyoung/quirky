import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../../shared/protocol-version'
import { ISSUES_ATTACHMENTS_RUNTIME_CAPABILITY } from '../../../shared/issues/issue-attachments'
import type { RuntimeRpcResponse } from '../../../shared/runtime-rpc-envelope'
import { readIssueFile } from './runtime-issue-attachments'
import { callRuntimeRpc, clearRuntimeCompatibilityCacheForTests } from './runtime-rpc-client'
import { replaceRuntimeEnvironmentRevisions } from './runtime-environment-revision'
import { stubRuntimeEnvironmentBridge } from './runtime-environment-bridge-fixture'

const runtimeEnvironmentCall = vi.fn()

beforeEach(() => {
  clearRuntimeCompatibilityCacheForTests()
  replaceRuntimeEnvironmentRevisions([])
  runtimeEnvironmentCall.mockReset()
  stubRuntimeEnvironmentBridge({ call: runtimeEnvironmentCall })
})

afterEach(() => {
  vi.unstubAllGlobals()
  replaceRuntimeEnvironmentRevisions([])
})

it('captures the pairing revision before awaiting the compatibility probe', async () => {
  let resolveStatus!: (response: unknown) => void
  replaceRuntimeEnvironmentRevisions([{ id: 'env-cas', createdAt: 1, pairingRevision: 10 }])
  runtimeEnvironmentCall.mockImplementation(({ method }: { method: string }) => {
    if (method === 'status.get') {
      return new Promise((resolve) => {
        resolveStatus = resolve
      })
    }
    return Promise.resolve({
      id: method,
      ok: true,
      result: { ok: true },
      _meta: { runtimeId: 'remote-runtime' }
    })
  })

  const request = callRuntimeRpc({ kind: 'environment', environmentId: 'env-cas' }, 'repo.list')
  await vi.waitFor(() => expect(runtimeEnvironmentCall).toHaveBeenCalledTimes(1))
  replaceRuntimeEnvironmentRevisions([{ id: 'env-cas', createdAt: 1, pairingRevision: 11 }])
  resolveStatus({
    id: 'status',
    ok: true,
    result: {
      runtimeId: 'remote-runtime',
      graphStatus: 'ready',
      runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
      minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
    },
    _meta: { runtimeId: 'remote-runtime' }
  })

  await expect(request).resolves.toEqual({ ok: true })
  expect(runtimeEnvironmentCall).toHaveBeenNthCalledWith(1, {
    selector: 'env-cas',
    method: 'status.get',
    timeoutMs: undefined,
    expectedEnvironmentPairingRevision: 10
  })
  expect(runtimeEnvironmentCall).toHaveBeenLastCalledWith({
    selector: 'env-cas',
    method: 'repo.list',
    params: undefined,
    timeoutMs: undefined,
    expectedEnvironmentPairingRevision: 10
  })
})

it('never returns a replacement paired host’s bytes for an in-flight folder attachment', async () => {
  const environmentId = 'fixture-pairing'
  const runtimeId = 'fixture-original'
  const pairingRevision = 10
  const ref = { id: 'NOTES-1', target: { project: 'folder:f-notes' } }
  const file = { id: 'fixture-attachment', name: 'notes.txt', byteLength: 2 }
  let active = { runtimeId, pairingRevision }
  let replaceAfterFirstChunk = false
  replaceRuntimeEnvironmentRevisions([{ id: environmentId, createdAt: 1, pairingRevision }])

  const status = (): RuntimeRpcResponse<unknown> => ({
    id: 'status',
    ok: true,
    result: {
      runtimeId: active.runtimeId,
      graphStatus: 'ready',
      capabilities: [ISSUES_ATTACHMENTS_RUNTIME_CAPABILITY],
      runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
      minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
    },
    _meta: { runtimeId: active.runtimeId }
  })
  runtimeEnvironmentCall.mockImplementation(async ({ method }: { method: string }) => {
    expect(method).toBe('status.get')
    return status()
  })
  const subscribe: Window['api']['runtimeEnvironments']['subscribe'] = async (
    request,
    callbacks
  ) => {
    const { method, selector, params } = request
    expect(selector).toBe(environmentId)
    const handle = { unsubscribe: vi.fn(), sendBinary: vi.fn() }
    if (method === 'status.get') {
      queueMicrotask(() => callbacks.onResponse(status()))
      return handle
    }
    if (
      method !== 'issues.attachments.read' ||
      !params ||
      typeof params !== 'object' ||
      !('offset' in params)
    ) {
      throw new Error('Expected a scoped attachment chunk request')
    }
    const { offset } = params
    expect(params).toEqual({ ...ref, attachmentId: file.id, offset })
    queueMicrotask(() => {
      if (
        request.expectedEnvironmentPairingRevision !== active.pairingRevision ||
        request.expectedEnvironmentRuntimeId !== active.runtimeId
      ) {
        callbacks.onResponse({
          id: method,
          ok: false,
          error: { code: 'unavailable', message: 'Paired host changed' },
          _meta: { runtimeId: active.runtimeId }
        })
        return
      }
      const meta = { runtimeId: active.runtimeId }
      const result =
        offset === 0
          ? { contentBase64: 'YQ==', nextOffset: 1 }
          : { contentBase64: active.runtimeId === runtimeId ? 'Yg==' : 'eg==', nextOffset: null }
      if (offset === 0 && replaceAfterFirstChunk) {
        active = { runtimeId: 'fixture-replacement', pairingRevision: pairingRevision + 1 }
        replaceRuntimeEnvironmentRevisions([
          { id: environmentId, createdAt: 1, pairingRevision: active.pairingRevision }
        ])
      }
      callbacks.onResponse({ id: method, ok: true, result, _meta: meta })
    })
    return handle
  }
  stubRuntimeEnvironmentBridge({
    call: runtimeEnvironmentCall,
    subscribe,
    cancelSubscription: vi.fn().mockResolvedValue(undefined)
  })

  const client = { kind: 'environment', environmentId } as const
  const signal = new AbortController().signal
  const bytes = await readIssueFile(client, ref, file, 'text/plain', signal)
  await expect(bytes.text()).resolves.toBe('ab')

  replaceAfterFirstChunk = true
  await expect(readIssueFile(client, ref, file, 'text/plain', signal)).rejects.toThrow(
    'Paired host changed'
  )
})
