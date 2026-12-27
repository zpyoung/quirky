// The progress surface's candidate preview: which objective revision it reads under, and
// what a failed objective lookup must do (nothing, never the legacy revision).

import { describe, expect, it, vi } from 'vitest'
import type {
  PiCandidateList,
  PiCandidateObjectiveState,
  PiCandidatePreview,
  PiCandidatePreviewFile,
  PiCandidateView
} from '../../shared/pi-candidate-checkpoint'
import {
  piCheckpointPreviewText,
  piCheckpointSnapshot,
  PI_PROGRESS_UNVERIFIED_MS,
  type CandidateCheckpointPreviewHost,
  type PiCheckpointSnapshotHost
} from './rpc-runtime-registration'
import type { CheckEvidenceNow } from '../native-chat/check-plan/host-check-plan'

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
  const item = (id: string, title: string, status: string) =>
    ({ id, title, status }) as unknown as CheckEvidenceNow['items'][number]

  function evidenceOf(partial: Partial<CheckEvidenceNow>): CheckEvidenceNow {
    return {
      items: [
        item('check:a', 'Unit A', 'passed'),
        item('check:b', 'Unit B', 'failed'),
        item('check:c', 'Unit C', 'pending')
      ],
      passedAt: { 'check:a': 100 },
      failures: { 'check:b': { recordId: 'rec-1', text: 'boom' } },
      input: 'tree-1',
      claimed: [],
      ...partial
    }
  }

  const objectiveOf = async () => ({
    current: { revision: 'obj-1', label: null, seq: 0, at: 0 },
    objectives: []
  })

  const hostOf = (evidenceNow: () => Promise<CheckEvidenceNow>) => ({
    checkPlan: { evidenceNow },
    candidateCheckpoints: { objective: objectiveOf }
  })

  it('judges required identities from fresh execution evidence', async () => {
    const host = hostOf(async () => evidenceOf({}))
    const snap = await piCheckpointSnapshot(host, SESSION)
    expect(snap?.objective).toBe('obj-1')
    expect(snap?.outcomes).toEqual([
      { id: 'check:a', status: 'passed', evidence: 'passed:100' },
      { id: 'check:b', status: 'failed', evidence: 'failed:rec-1' },
      { id: 'check:c', status: 'unknown', evidence: 'unknown:pending' }
    ])
    const reread = await piCheckpointSnapshot(host, SESSION)
    expect(reread?.reference).toBe(snap?.reference)
    const rerun = await piCheckpointSnapshot(
      hostOf(async () => evidenceOf({ passedAt: { 'check:a': 200 } })),
      SESSION
    )
    expect(rerun?.reference).not.toBe(snap?.reference)
  })

  it('never counts claimed or pre-objective passes', async () => {
    const claimed = await piCheckpointSnapshot(
      hostOf(async () => evidenceOf({ claimed: ['Unit A'] })),
      SESSION
    )
    expect(claimed?.outcomes[0]).toMatchObject({ id: 'check:a', status: 'unknown' })
    const objective = async () => ({
      current: { revision: 'obj-2', label: null, seq: 1, at: 500 },
      objectives: []
    })
    const stale = await piCheckpointSnapshot(
      {
        checkPlan: { evidenceNow: async () => evidenceOf({}) },
        candidateCheckpoints: { objective }
      },
      SESSION
    )
    expect(stale?.outcomes[0]).toMatchObject({ id: 'check:a', status: 'unknown' })
    const fresh = await piCheckpointSnapshot(
      {
        checkPlan: { evidenceNow: async () => evidenceOf({ passedAt: { 'check:a': 600 } }) },
        candidateCheckpoints: { objective }
      },
      SESSION
    )
    expect(fresh?.outcomes[0]).toMatchObject({ id: 'check:a', status: 'passed' })
  })

  it('counts a failure only with its actual host record', async () => {
    const unrecorded = await piCheckpointSnapshot(
      hostOf(async () => evidenceOf({ failures: {} })),
      SESSION
    )
    expect(unrecorded?.outcomes[1]).toEqual({
      id: 'check:b',
      status: 'unknown',
      evidence: 'unknown:failed-unrecorded'
    })
  })

  it('refuses without a real objective read on both sides of the evidence', async () => {
    const noObjective = { checkPlan: { evidenceNow: async () => evidenceOf({}) } }
    expect(
      await piCheckpointSnapshot(noObjective as unknown as PiCheckpointSnapshotHost, SESSION)
    ).toBeNull()
    let reads = 0
    const switching = async () => {
      reads += 1
      return {
        current: { revision: reads === 1 ? 'obj-1' : 'obj-2', label: null, seq: 0, at: 0 },
        objectives: []
      }
    }
    const switched = await piCheckpointSnapshot(
      {
        checkPlan: { evidenceNow: async () => evidenceOf({}) },
        candidateCheckpoints: { objective: switching }
      },
      SESSION
    )
    expect(switched).toBeNull()
    expect(reads).toBe(2)
  })

  it('keeps the objective method on its receiver', async () => {
    const state = {
      current: { revision: 'obj-1', label: null, seq: 0, at: 0 },
      objectives: [] as never[]
    }
    const checkpoints = {
      calls: 0,
      async objective(this: { calls: number }) {
        this.calls += 1
        return state
      }
    }
    const snap = await piCheckpointSnapshot(
      { checkPlan: { evidenceNow: async () => evidenceOf({}) }, candidateCheckpoints: checkpoints },
      SESSION
    )
    expect(snap?.objective).toBe('obj-1')
    expect(checkpoints.calls).toBe(2)
  })

  it('is unknown when evidence is unavailable', async () => {
    expect(await piCheckpointSnapshot(null, SESSION)).toBeNull()
    const broken = hostOf(async () => {
      throw new Error('down')
    })
    expect(await piCheckpointSnapshot(broken, SESSION)).toBeNull()
    const unjudged = await piCheckpointSnapshot(
      hostOf(async () => evidenceOf({ input: null })),
      SESSION
    )
    expect(unjudged).toBeNull()
    const skippedOnly = await piCheckpointSnapshot(
      hostOf(async () => evidenceOf({ items: [item('check:a', 'Unit A', 'skipped')] })),
      SESSION
    )
    expect(skippedOnly).toBeNull()
  })

  it('names a positive observation-only elapsed-time threshold', () => {
    expect(Number.isFinite(PI_PROGRESS_UNVERIFIED_MS)).toBe(true)
    expect(PI_PROGRESS_UNVERIFIED_MS).toBeGreaterThan(0)
  })
})

describe('piCheckpointSnapshot scope evidence', () => {
  const item = (id: string, title: string, status: string) =>
    ({ id, title, status }) as unknown as CheckEvidenceNow['items'][number]
  const evidence = (): CheckEvidenceNow => ({
    items: [item('check:a', 'Unit A', 'passed'), item('check:b', 'Unit B', 'failed')],
    passedAt: { 'check:a': 100 },
    failures: { 'check:b': { recordId: 'rec-1', text: 'boom' } },
    input: 'tree-1',
    claimed: []
  })
  const file = (partial: Partial<PiCandidatePreviewFile>): PiCandidatePreviewFile => ({
    path: 'src/a.ts',
    change: 'replace',
    owner: 'pi',
    state: 'ready',
    reason: null,
    beforeDigest: null,
    afterDigest: null,
    ...partial
  })
  function scopedHost(opts: {
    allowedPaths?: string[]
    files?: PiCandidatePreviewFile[]
    candidates?: number
    roles?: PiCandidateView['roles'][number][]
    epoch?: number
    previewEpoch?: number
    objectiveRevisions?: string[]
    evidenceInputs?: string[]
  }) {
    let objectiveReads = 0
    const revisions = opts.objectiveRevisions ?? ['obj-1']
    const objective = async () => {
      const revision = revisions[Math.min(objectiveReads, revisions.length - 1)]
      objectiveReads += 1
      return {
        current: {
          revision,
          label: null,
          seq: 1,
          at: 0,
          ...(opts.allowedPaths ? { allowedPaths: opts.allowedPaths } : {})
        },
        objectives: []
      }
    }
    const epoch = opts.epoch ?? 0
    const list = async () => ({
      candidates:
        (opts.candidates ?? 1) === 0
          ? []
          : [{ ...view('obj-1'), roles: (opts.roles ?? ['current']) as PiCandidateView['roles'] }],
      restores: [],
      epoch
    })
    const preview = async () => {
      const base = previewOf('obj-1')
      if (!base.ok) {
        throw new Error('unreachable')
      }
      return {
        ...base,
        files: opts.files ?? [],
        reference: { ...base.reference, epoch: opts.previewEpoch ?? epoch }
      }
    }
    let evidenceReads = 0
    const inputs = opts.evidenceInputs ?? ['tree-1']
    const evidenceNow = async () => {
      const input = inputs[Math.min(evidenceReads, inputs.length - 1)]
      evidenceReads += 1
      return { ...evidence(), input }
    }
    return {
      checkPlan: { evidenceNow },
      candidateCheckpoints: { objective, list, preview }
    }
  }

  it('confirms a gain whose host-observed changed paths are within the allowed paths', async () => {
    const snap = await piCheckpointSnapshot(
      scopedHost({ allowedPaths: ['src'], files: [file({})] }),
      SESSION
    )
    expect(snap?.scope).toEqual({
      verdict: 'in-scope',
      reason: 'within-allowed-paths',
      changedCount: 1,
      outsideCount: 0,
      required: true
    })
  })

  it('confirms an out-of-scope gain when a changed path leaves the allowed paths', async () => {
    const snap = await piCheckpointSnapshot(
      scopedHost({ allowedPaths: ['src'], files: [file({}), file({ path: 'docs/b.md' })] }),
      SESSION
    )
    expect(snap?.scope).toMatchObject({
      verdict: 'out-of-scope',
      outsideCount: 1,
      changedCount: 2,
      required: true
    })
  })

  it('keeps the gain unknown when another actor changed a file (multi-actor ambiguity)', async () => {
    const snap = await piCheckpointSnapshot(
      scopedHost({
        allowedPaths: ['src'],
        files: [file({ owner: 'unknown', state: 'needs-consent' })]
      }),
      SESSION
    )
    expect(snap?.scope).toMatchObject({
      verdict: 'unknown',
      reason: 'changed-by-unknown-owner',
      required: true
    })
  })

  it('keeps scope unknown without a preview surface, candidate, or a moved epoch', async () => {
    const noSurface = await piCheckpointSnapshot(
      {
        checkPlan: { evidenceNow: async () => evidence() },
        candidateCheckpoints: {
          objective: async () => ({
            current: { revision: 'obj-1', label: null, seq: 0, at: 0 },
            objectives: []
          })
        }
      },
      SESSION
    )
    expect(noSurface?.scope).toMatchObject({
      verdict: 'unknown',
      reason: 'scope-unset',
      required: false
    })
    const noCandidate = await piCheckpointSnapshot(
      scopedHost({ allowedPaths: ['src'], candidates: 0 }),
      SESSION
    )
    expect(noCandidate?.scope).toMatchObject({ verdict: 'unknown', reason: 'scope-unavailable' })
    const moved = await piCheckpointSnapshot(
      scopedHost({ allowedPaths: ['src'], previewEpoch: 1, files: [file({})] }),
      SESSION
    )
    expect(moved?.scope).toMatchObject({ verdict: 'unknown', reason: 'scope-unavailable' })
  })

  it('reads no repository preview at all when no scope was set', async () => {
    const list = vi.fn(async () => ({ candidates: [view('obj-1')], restores: [], epoch: 0 }))
    const preview = vi.fn(async () => previewOf('obj-1'))
    const snap = await piCheckpointSnapshot(
      {
        checkPlan: { evidenceNow: async () => evidence() },
        candidateCheckpoints: {
          objective: async () => ({
            current: { revision: 'obj-1', label: null, seq: 0, at: 0 },
            objectives: []
          }),
          list,
          preview
        }
      },
      SESSION
    )
    expect(snap?.scope).toMatchObject({
      verdict: 'unknown',
      reason: 'scope-unset',
      required: false
    })
    expect(list).not.toHaveBeenCalled()
    expect(preview).not.toHaveBeenCalled()
  })

  it('never falls back to a noncurrent candidate for scope', async () => {
    const snap = await piCheckpointSnapshot(
      scopedHost({ allowedPaths: ['src'], roles: ['baseline'], files: [file({})] }),
      SESSION
    )
    expect(snap?.scope).toMatchObject({
      verdict: 'unknown',
      reason: 'scope-unavailable',
      required: true
    })
  })

  it('claims no scope when the objective moves after the preview', async () => {
    const snap = await piCheckpointSnapshot(
      scopedHost({
        allowedPaths: ['src'],
        files: [file({})],
        objectiveRevisions: ['obj-1', 'obj-1', 'obj-2']
      }),
      SESSION
    )
    expect(snap).toBeNull()
  })

  it('claims no scope when the judged tree moved after the evidence read', async () => {
    const snap = await piCheckpointSnapshot(
      scopedHost({
        allowedPaths: ['src'],
        files: [file({})],
        evidenceInputs: ['tree-1', 'tree-2']
      }),
      SESSION
    )
    expect(snap?.scope).toMatchObject({
      verdict: 'unknown',
      reason: 'scope-unavailable',
      required: true
    })
  })

  it('previews no text for a host with only a noncurrent candidate', async () => {
    const { host } = hostWith(() => legacyState())
    const list = host.candidateCheckpoints.list
    void list
    const stale = await piCheckpointPreviewText(
      {
        candidateCheckpoints: {
          objective: async () => legacyState(),
          list: async () => ({
            candidates: [{ ...view('pi-objective-v1'), roles: ['baseline'] as const }],
            restores: [],
            epoch: 0
          }),
          preview: async () => previewOf('pi-objective-v1')
        }
      },
      SESSION
    )
    expect(stale).toBeNull()
  })
})
