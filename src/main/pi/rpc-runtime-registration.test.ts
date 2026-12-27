// The progress surface's candidate preview: which objective revision it reads under, and
// what a failed objective lookup must do (nothing, never the legacy revision).

import { describe, expect, it, vi } from 'vitest'
import type {
  PiCandidateList,
  PiCandidateObjectiveState,
  PiCandidatePreview,
  PiCandidateView
} from '../../shared/pi-candidate-checkpoint'
import {
  piCheckpointPreviewText,
  piCheckpointSnapshot,
  PI_PROGRESS_UNVERIFIED_MS,
  type CandidateCheckpointPreviewHost
} from './rpc-runtime-registration'

const SESSION = 'session-1'

function view(objectiveRevision: string): PiCandidateView {
  return {
    reference: {
      version: 1 as const,
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      objectiveRevision,
      candidate: 1,
      input: 'tree-1',
      epoch: 0
    },
    at: 1,
    roles: ['current'] as const,
    restoredFrom: null,
    verification: null,
    recovery: { state: 'full' as const, reasons: [] }
  }
}

function previewOf(objectiveRevision: string): PiCandidatePreview {
  return {
    ok: true,
    previewId: 'preview-1',
    reference: view(objectiveRevision).reference,
    files: [],
    diff: '',
    diffTruncated: false,
    losses: [],
    outstanding: [],
    recovery: { state: 'full', reasons: [] }
  }
}

function hostWith(
  objectiveRevisionOf: (revision: string) => PiCandidateObjectiveState | undefined
) {
  const list = vi.fn(async ({ objectiveRevision }: { objectiveRevision: string }) => {
    const listOf: PiCandidateList = {
      candidates: [view(objectiveRevision)],
      restores: [],
      epoch: 0
    }
    return listOf
  })
  const preview = vi.fn(async ({ objectiveRevision }: { objectiveRevision: string }) =>
    previewOf(objectiveRevision)
  )
  const objectiveState = objectiveRevisionOf('x')
  const host: CandidateCheckpointPreviewHost = {
    candidateCheckpoints:
      objectiveState === undefined
        ? { list, preview }
        : {
            objective: async () => objectiveState,
            list,
            preview
          }
  }
  return { host, list, preview }
}

const legacyState = (): PiCandidateObjectiveState => ({
  current: { revision: 'pi-objective-v1', label: null, seq: 0, at: null },
  objectives: [{ revision: 'pi-objective-v1', label: null, seq: 0, at: null }]
})

describe('piCheckpointPreviewText', () => {
  it('fails closed with no list or preview when the objective lookup fails', async () => {
    const list = vi.fn(async () => ({ candidates: [], restores: [], epoch: 0 }))
    const preview = vi.fn(async () => previewOf('pi-objective-v1'))
    const host: CandidateCheckpointPreviewHost = {
      candidateCheckpoints: {
        objective: async () => {
          throw new Error('journal unavailable')
        },
        list,
        preview
      }
    }
    await expect(piCheckpointPreviewText(host, SESSION)).resolves.toBeNull()
    expect(list).not.toHaveBeenCalled()
    expect(preview).not.toHaveBeenCalled()
  })

  it('keeps the legacy revision for a host surface without the objective read', async () => {
    const { host, list } = hostWith(() => undefined)
    await expect(piCheckpointPreviewText(host, SESSION)).resolves.toContain(
      'candidate 1 would change 0 file(s)'
    )
    expect(list).toHaveBeenCalledWith({ sessionId: SESSION, objectiveRevision: 'pi-objective-v1' })
  })

  it('uses a successful legacy answer from the host itself', async () => {
    const { host, list } = hostWith(() => legacyState())
    await expect(piCheckpointPreviewText(host, SESSION)).resolves.toContain(
      'candidate 1 would change 0 file(s)'
    )
    expect(list).toHaveBeenCalledWith({ sessionId: SESSION, objectiveRevision: 'pi-objective-v1' })
  })

  it('reads under the host current objective when one is set', async () => {
    const { host, list } = hostWith(() => ({
      current: { revision: 'host-obj-1', label: null, seq: 1, at: 10 },
      objectives: [
        { revision: 'pi-objective-v1', label: null, seq: 0, at: null },
        { revision: 'host-obj-1', label: null, seq: 1, at: 10 }
      ]
    }))
    await expect(piCheckpointPreviewText(host, SESSION)).resolves.toContain(
      'candidate 1 would change 0 file(s)'
    )
    expect(list).toHaveBeenCalledWith({ sessionId: SESSION, objectiveRevision: 'host-obj-1' })
  })
})

describe('piCheckpointSnapshot', () => {
  it('counts verified outcomes under the checklist revision of the same read', async () => {
    const host = {
      checkPlan: {
        of: () => ({
          current: async () => ({
            revision: 'rev-7',
            items: [{ status: 'passed' }, { status: 'failed' }, { status: 'pending' }]
          })
        })
      }
    }
    expect(await piCheckpointSnapshot(host, SESSION)).toEqual({
      reference: 'rev-7',
      passed: 1,
      failed: 1
    })
  })

  it('is unknown when the host or the read is unavailable', async () => {
    expect(await piCheckpointSnapshot(null, SESSION)).toBeNull()
    const broken = {
      checkPlan: {
        of: () => ({
          current: async () => {
            throw new Error('down')
          }
        })
      }
    }
    expect(await piCheckpointSnapshot(broken, SESSION)).toBeNull()
  })

  it('names a positive observation-only elapsed-time threshold', () => {
    expect(Number.isFinite(PI_PROGRESS_UNVERIFIED_MS)).toBe(true)
    expect(PI_PROGRESS_UNVERIFIED_MS).toBeGreaterThan(0)
  })
})
