import { describe, expect, it, vi } from 'vitest'
import { PiCandidateListSchema } from '../../../../src/shared/pi-candidate-checkpoint'
import type { RpcClient } from '../../transport/rpc-client'
import {
  cleanupMobileCandidateExport,
  getMobileCandidateObjectiveState,
  listMobileCandidates,
  restoreMobileCandidate,
  setMobileCandidateObjective
} from './mobile-candidate-checkpoints-client'
import type { MobileCandidateSource } from './mobile-candidate-source'

type Call = { method: string; params: Record<string, unknown> }

const PROVED_OBJECTIVE = {
  current: { revision: 'host-obj-2', label: null, seq: 2, at: 1 },
  objectives: [{ revision: 'host-obj-2', label: null, seq: 2, at: 1 }]
}

function pairedHost(
  answer: (method: string, params: Record<string, unknown>) => unknown,
  options: { candidateObjective?: boolean; objectiveReply?: unknown } = {}
) {
  const { candidateObjective = true, objectiveReply = PROVED_OBJECTIVE } = options
  const calls: Call[] = []
  const sendRequest = vi.fn(async (method: string, params: unknown, _options: unknown) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every method here takes an object.
    const fields = (params ?? {}) as Record<string, unknown>
    calls.push({ method, params: fields })
    const result =
      method === 'agentSession.candidateCheckpointObjective'
        ? objectiveReply
        : answer(method, fields)
    return { ok: true, result }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only sendRequest is reached.
  const client = { sendRequest } as unknown as RpcClient
  const source: MobileCandidateSource = {
    client,
    sessionId: 'session-1',
    candidateExports: true,
    candidateObjective
  }
  return { source, calls, sendRequest }
}

const LIST = {
  candidates: [
    {
      reference: {
        version: 1,
        sessionId: 'session-1',
        workspaceId: 'workspace-1',
        objectiveRevision: 'pi-objective-v1',
        candidate: 1,
        input: 'tree-1',
        epoch: 0
      },
      at: 5,
      roles: ['baseline'],
      restoredFrom: null,
      verification: null,
      recovery: { state: 'full', reasons: [] }
    }
  ],
  restores: [],
  epoch: 0
}

describe('mobile candidate checkpoints', () => {
  it('reads the list under the host objective revision and parses it whole', async () => {
    const { source, calls } = pairedHost(() => LIST)
    const list = await listMobileCandidates(source)
    expect(list).toEqual(PiCandidateListSchema.parse(LIST))
    expect(calls).toEqual([
      expect.objectContaining({
        method: 'agentSession.candidateCheckpointObjective',
        params: { sessionId: 'session-1' }
      }),
      expect.objectContaining({
        method: 'agentSession.candidateCheckpoints',
        params: { sessionId: 'session-1', objectiveRevision: 'host-obj-2' }
      })
    ])
  })

  it('reads the legacy revision without asking when the host lacks the objective capability', async () => {
    const { source, calls } = pairedHost(() => LIST, { candidateObjective: false })
    await listMobileCandidates(source)
    expect(calls).toEqual([
      expect.objectContaining({
        method: 'agentSession.candidateCheckpoints',
        params: { sessionId: 'session-1', objectiveRevision: 'pi-objective-v1' }
      })
    ])
  })

  it('reads no list at all when a capable host cannot answer the objective', async () => {
    const { source, calls } = pairedHost(() => LIST, { objectiveReply: null })
    expect(await listMobileCandidates(source)).toBeNull()
    expect(calls.some((call) => call.method === 'agentSession.candidateCheckpoints')).toBe(false)
  })

  it('names the revision it believes current when starting a new objective', async () => {
    const { source, calls } = pairedHost(() => ({
      ok: true,
      objective: { revision: 'host-obj-1', label: null, seq: 1, at: 1 }
    }))
    expect(await setMobileCandidateObjective(source, null)).toEqual({
      ok: true,
      objective: { revision: 'host-obj-1', label: null, seq: 1, at: 1 }
    })
    expect(calls).toEqual([
      expect.objectContaining({
        method: 'agentSession.candidateCheckpointObjectiveSet',
        params: { sessionId: 'session-1', expectedCurrent: null }
      })
    ])
    expect(await getMobileCandidateObjectiveState(source)).toEqual(PROVED_OBJECTIVE)
  })

  it('reads an unreadable list answer as no list, never as empty', async () => {
    const { source } = pairedHost(() => ({ candidates: 'nope' }))
    expect(await listMobileCandidates(source)).toBeNull()
  })

  it('restores only the picked files, fenced to the chat history the host owns', async () => {
    const { source, calls } = pairedHost((method) => {
      if (method === 'agentSession.history') {
        return { ok: true, page: { fence: 7, items: [] } }
      }
      if (method === 'agentSession.candidateCheckpointRestore') {
        return { ok: true, files: [{ path: 'a.txt', state: 'restored' }] }
      }
      return null
    })
    const reply = await restoreMobileCandidate(source, {
      candidate: 1,
      previewId: 'preview-1',
      paths: ['a.txt']
    })
    expect(reply).toEqual({ ok: true, files: [{ path: 'a.txt', state: 'restored' }] })
    const restore = calls.find((call) => call.method === 'agentSession.candidateCheckpointRestore')
    expect(restore?.params).toMatchObject({
      objectiveRevision: 'host-obj-2',
      candidate: 1,
      previewId: 'preview-1',
      paths: ['a.txt'],
      envelope: { sessionId: 'session-1', expectedRuntimeFence: 7 }
    })
    expect(restore?.params).not.toHaveProperty('includeNotOwned')
  })

  it('restores under the legacy revision on a confirmed older host, without asking', async () => {
    const { source, calls } = pairedHost(
      (method) => {
        if (method === 'agentSession.history') {
          return { ok: true, page: { fence: 7, items: [] } }
        }
        if (method === 'agentSession.candidateCheckpointRestore') {
          return { ok: true, files: [{ path: 'a.txt', state: 'restored' }] }
        }
        return null
      },
      { candidateObjective: false }
    )
    const reply = await restoreMobileCandidate(source, {
      candidate: 1,
      previewId: 'preview-1',
      paths: ['a.txt']
    })
    expect(reply).toEqual({ ok: true, files: [{ path: 'a.txt', state: 'restored' }] })
    expect(calls.some((call) => call.method === 'agentSession.candidateCheckpointObjective')).toBe(
      false
    )
    const restore = calls.find((call) => call.method === 'agentSession.candidateCheckpointRestore')
    expect(restore?.params).toMatchObject({ objectiveRevision: 'pi-objective-v1' })
  })

  it('refuses to restore anything when a capable host cannot prove its objective', async () => {
    const { source, calls } = pairedHost(
      (method) => {
        if (method === 'agentSession.history') {
          return { ok: true, page: { fence: 7, items: [] } }
        }
        return { ok: true, files: [{ path: 'a.txt', state: 'restored' }] }
      },
      { objectiveReply: null }
    )
    const reply = await restoreMobileCandidate(source, {
      candidate: 1,
      previewId: 'preview-1',
      paths: ['a.txt']
    })
    expect(reply).toEqual({ ok: false, reason: 'unavailable' })
    expect(calls.some((call) => call.method === 'agentSession.candidateCheckpointRestore')).toBe(
      false
    )
  })

  it('cleanups name only the session and the copy, identically on retry', async () => {
    const { source, calls } = pairedHost(() => ({ ok: true }))
    await cleanupMobileCandidateExport(source, 'export-1')
    await cleanupMobileCandidateExport(source, 'export-1')
    const cleanups = calls.filter(
      (call) => call.method === 'agentSession.candidateCheckpointExportCleanup'
    )
    expect(cleanups[0]?.params).toEqual({ sessionId: 'session-1', exportId: 'export-1' })
    expect(cleanups[1]?.params).toEqual({ sessionId: 'session-1', exportId: 'export-1' })
  })
})
