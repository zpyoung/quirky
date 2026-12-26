import { describe, expect, it, vi } from 'vitest'
import { PiCandidateListSchema } from '../../../../src/shared/pi-candidate-checkpoint'
import type { RpcClient } from '../../transport/rpc-client'
import {
  cleanupMobileCandidateExport,
  listMobileCandidates,
  restoreMobileCandidate
} from './mobile-candidate-checkpoints-client'
import type { MobileCandidateSource } from './mobile-candidate-source'

type Call = { method: string; params: Record<string, unknown> }

function pairedHost(answer: (method: string, params: Record<string, unknown>) => unknown) {
  const calls: Call[] = []
  const sendRequest = vi.fn(async (method: string, params: unknown, _options: unknown) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every method here takes an object.
    const fields = (params ?? {}) as Record<string, unknown>
    calls.push({ method, params: fields })
    return { ok: true, result: answer(method, fields) }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only sendRequest is reached.
  const client = { sendRequest } as unknown as RpcClient
  const source: MobileCandidateSource = {
    client,
    sessionId: 'session-1',
    candidateExports: true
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
  it('reads the list under the chat objective revision and parses it whole', async () => {
    const { source, calls } = pairedHost(() => LIST)
    const list = await listMobileCandidates(source)
    expect(list).toEqual(PiCandidateListSchema.parse(LIST))
    expect(calls).toEqual([
      expect.objectContaining({
        method: 'agentSession.candidateCheckpoints',
        params: { sessionId: 'session-1', objectiveRevision: 'pi-objective-v1' }
      })
    ])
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
      objectiveRevision: 'pi-objective-v1',
      candidate: 1,
      previewId: 'preview-1',
      paths: ['a.txt'],
      envelope: { sessionId: 'session-1', expectedRuntimeFence: 7 }
    })
    expect(restore?.params).not.toHaveProperty('includeNotOwned')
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
