// What a client sees of Pi candidates: exact references, the baseline/current/best roles of one
// objective revision, and whether a candidate's pinned files can still be taken back.

import type {
  PiCandidateList,
  PiCandidateReference,
  PiCandidateView
} from '../../../../shared/pi-candidate-checkpoint'
import type {
  CandidateKey,
  PiCandidateCheckpointRecords,
  StoredCandidate
} from './pi-candidate-checkpoint-records'
import { isCandidateTreeHeld } from './pi-candidate-checkpoint-tree'

export function candidateKeyOf(candidate: StoredCandidate): CandidateKey {
  return {
    sessionId: candidate.sessionId,
    workspaceId: candidate.workspaceId,
    objectiveRevision: candidate.objectiveRevision
  }
}

export function candidateReferenceOf(
  records: PiCandidateCheckpointRecords,
  candidate: StoredCandidate
): PiCandidateReference {
  return {
    version: 1,
    sessionId: candidate.sessionId,
    workspaceId: candidate.workspaceId,
    objectiveRevision: candidate.objectiveRevision,
    candidate: candidate.seq,
    input: candidate.input,
    epoch: records.epochOf(candidateKeyOf(candidate))
  }
}

/** The three references of one objective revision: first pinned, latest pinned, best verified. */
export function candidateRolesOf(
  rows: readonly StoredCandidate[]
): Map<number, PiCandidateView['roles']> {
  const roles = new Map<number, PiCandidateView['roles']>()
  const add = (seq: number | undefined, role: PiCandidateView['roles'][number]) => {
    if (seq !== undefined) {
      roles.set(seq, [...(roles.get(seq) ?? []), role])
    }
  }
  add(rows[0]?.seq, 'baseline')
  add(rows.at(-1)?.seq, 'current')
  add(
    rows.findLast(
      (row) =>
        row.verification?.status === 'passed' && row.releasedAt === null && row.input !== null
    )?.seq,
    'best'
  )
  return roles
}

export async function candidateRecoveryOf(
  candidate: StoredCandidate
): Promise<PiCandidateView['recovery']> {
  if (candidate.input === null) {
    return {
      state: 'none',
      reasons: ['no git tree is pinned for this workspace, so its files cannot be put back safely']
    }
  }
  if (candidate.releasedAt !== null) {
    return { state: 'none', reasons: ['its pinned files were let go'] }
  }
  if (!candidate.heldRef || !candidate.gitCommonDir) {
    return { state: 'none', reasons: ['its pinned tree is no longer held'] }
  }
  const held = await isCandidateTreeHeld({
    id: candidate.input,
    ref: candidate.heldRef,
    gitCommonDir: candidate.gitCommonDir
  }).catch(() => false)
  return held
    ? { state: 'full', reasons: [] }
    : { state: 'none', reasons: ['its pinned tree is gone'] }
}

export async function candidateViewOf(
  records: PiCandidateCheckpointRecords,
  candidate: StoredCandidate,
  roles: ReadonlyMap<number, PiCandidateView['roles']>
): Promise<PiCandidateView> {
  return {
    reference: candidateReferenceOf(records, candidate),
    at: candidate.at,
    roles: roles.get(candidate.seq) ?? [],
    restoredFrom: candidate.restoredFrom,
    verification: candidate.verification,
    recovery: await candidateRecoveryOf(candidate)
  }
}

export type { PiCandidateList }

/** Every candidate and restore of one objective revision, oldest first. */
export async function candidateListOf(args: {
  records: PiCandidateCheckpointRecords
  sessionId: string
  workspaceId: string
  objectiveRevision: string
}): Promise<PiCandidateList> {
  const { records, sessionId, workspaceId, objectiveRevision } = args
  const key: CandidateKey = { sessionId, workspaceId, objectiveRevision }
  const rows = records.listCandidates(key)
  const roles = candidateRolesOf(rows)
  const candidates = await Promise.all(rows.map((row) => candidateViewOf(records, row, roles)))
  return {
    candidates,
    restores: records.restoresOf(key).map((r) => ({
      seq: r.id,
      candidate: r.candidateSeq,
      at: r.at,
      state: r.state,
      files: r.files.filter((f) => f.state === 'restored').map((f) => f.path),
      reason: r.failure?.path
        ? `${r.failure.reason}: ${r.failure.path}`
        : (r.failure?.reason ?? null),
      differs: r.failure?.differs ?? []
    })),
    epoch: records.epochOf(key)
  }
}
