import { randomUUID } from 'node:crypto'
import type { ObjectiveEnrollmentPayload } from '../../shared/fork-heimdall-objective/contract-types'
import {
  REQUIREMENT_CONTRACT_VERSION,
  RequirementProposalSchema,
  RequirementRevisionSchema,
  reducedRequirementIds,
  type RequirementProposal,
  type RequirementRequest,
  type RequirementRequestResult
} from '../../shared/fork-heimdall-objective/requirement-contract'
import type Database from '../sqlite/sync-database'
import { objectiveResultDigest } from './execution-context'
import type { ObjectiveDatabase } from './objective-database'
import { runObjectiveMutation } from './objective-database-transaction'
import { parseJson } from './objective-store-data'
import { oneRow } from './objective-store-queries'
import { readApprovedRequirements } from './objective-store-requirement-mappings'
import {
  DERIVED_PROPOSAL_ID,
  RequirementRequestError,
  deriveRequirementProposal,
  proposeRequirementChange
} from './requirement-proposal'

export type ApproveRequirementsArgs = {
  watcherId: string
  projectId: string
  contract: ObjectiveEnrollmentPayload
  proposalId: string
  baseRevision: number
  digest: string
  approvalEventId: string
  approvedAtMs: number
}

export type ApproveRequirementsResult =
  | { ok: true; revision: number }
  | { ok: false; reason: 'requirement-approval-stale' }

export type OpenRequirementProposal = { proposal: RequirementProposal; digest: string }

export function requirementsUnsupportedReason(
  database: ObjectiveDatabase,
  contract: Pick<ObjectiveEnrollmentPayload, 'requirements'>
): 'contract-version' | 'read-only-storage' | null {
  if (contract.requirements?.version !== REQUIREMENT_CONTRACT_VERSION) {
    return 'contract-version'
  }
  return database.isReadOnly() ? 'read-only-storage' : null
}

export function openRequirementProposal(
  db: Database.Database,
  watcherId: string,
  contract: ObjectiveEnrollmentPayload
): OpenRequirementProposal | null {
  const row = oneRow<{ payload_json: string; digest: string }>(
    db.prepare(
      "SELECT payload_json, digest FROM requirement_proposal WHERE watcher_id = ? AND status = 'pending'"
    ),
    watcherId
  )
  if (row) {
    return {
      proposal: parseJson(RequirementProposalSchema, row.payload_json, 'requirement proposal'),
      digest: row.digest
    }
  }
  if (readApprovedRequirements(db, watcherId)) {
    return null
  }
  const proposal = deriveRequirementProposal(contract)
  return { proposal, digest: objectiveResultDigest(proposal) }
}

/** Records a proposal beside the approved scope. Nothing approved changes until it is approved. */
export function requestRequirementChange(
  database: ObjectiveDatabase,
  now: () => number,
  watcherId: string,
  contract: ObjectiveEnrollmentPayload,
  request: RequirementRequest
): RequirementRequestResult {
  if (!contract.requirements) {
    return {
      status: 'refused',
      reason: 'not-tracked',
      detail: 'This objective was not enrolled with requirements'
    }
  }
  const unsupported = requirementsUnsupportedReason(database, contract)
  if (unsupported) {
    return { status: 'refused', reason: 'unsupported', detail: unsupported }
  }
  try {
    return runObjectiveMutation(database, (db) =>
      request.kind === 'withdraw'
        ? withdraw(db, watcherId, request.proposalId, now())
        : propose(db, watcherId, contract, request, now())
    )
  } catch (error) {
    if (error instanceof RequirementRequestError) {
      return { status: 'refused', reason: error.reason, detail: error.message.slice(0, 2_048) }
    }
    throw error
  }
}

function withdraw(
  db: Database.Database,
  watcherId: string,
  proposalId: string,
  atMs: number
): RequirementRequestResult {
  const { changes } = db
    .prepare(
      `UPDATE requirement_proposal SET status = 'withdrawn', resolved_at_ms = ?
       WHERE watcher_id = ? AND id = ? AND status = 'pending'`
    )
    .run(atMs, watcherId, proposalId)
  if (Number(changes) === 0) {
    throw new RequirementRequestError('proposal-not-found', 'No open proposal has that ID')
  }
  return { status: 'withdrawn', proposalId }
}

function propose(
  db: Database.Database,
  watcherId: string,
  contract: ObjectiveEnrollmentPayload,
  request: Exclude<RequirementRequest, { kind: 'withdraw' }>,
  atMs: number
): RequirementRequestResult {
  const approved = readApprovedRequirements(db, watcherId)
  const baseRevision = approved?.revision ?? 0
  if (request.baseRevision !== baseRevision) {
    throw new RequirementRequestError(
      'stale-revision',
      `The approved revision is ${baseRevision}, not ${request.baseRevision}`
    )
  }
  const issued = oneRow<{ value: number }>(
    db.prepare(
      'SELECT COALESCE(MAX(highest_issued_id), 0) AS value FROM requirement_proposal WHERE watcher_id = ?'
    ),
    watcherId
  )
  const id = randomUUID()
  const proposal = proposeRequirementChange({
    base: approved ?? deriveRequirementProposal(contract),
    baseRevision,
    issuedBefore: issued?.value ?? 0,
    request,
    id
  })
  db.prepare(
    `UPDATE requirement_proposal SET status = 'replaced', resolved_at_ms = ?
     WHERE watcher_id = ? AND status = 'pending'`
  ).run(atMs, watcherId)
  db.prepare(
    `INSERT INTO requirement_proposal (
      id, watcher_id, payload_json, digest, highest_issued_id, status, created_at_ms, resolved_at_ms
    ) VALUES (?, ?, ?, ?, ?, 'pending', ?, NULL)`
  ).run(
    id,
    watcherId,
    JSON.stringify(proposal),
    objectiveResultDigest(proposal),
    proposal.highestIssuedId,
    atMs
  )
  return {
    status: 'proposed',
    proposalId: id,
    changes: proposal.changes,
    reducedIds: reducedRequirementIds(proposal.changes)
  }
}

/** Refuses anything but the exact proposal that was approved, against the exact scope it was for. */
export function approveRequirementProposal(
  database: ObjectiveDatabase,
  args: ApproveRequirementsArgs
): ApproveRequirementsResult {
  return runObjectiveMutation(database, (db) => {
    const replay = oneRow<{ revision: number }>(
      db.prepare(
        'SELECT revision FROM requirement_revision WHERE watcher_id = ? AND proposal_digest = ?'
      ),
      args.watcherId,
      args.digest
    )
    if (replay) {
      return { ok: true, revision: replay.revision }
    }
    const approved = readApprovedRequirements(db, args.watcherId)
    const open = openRequirementProposal(db, args.watcherId, args.contract)
    if (
      open?.digest !== args.digest ||
      open.proposal.id !== args.proposalId ||
      open.proposal.baseRevision !== args.baseRevision ||
      (approved?.revision ?? 0) !== args.baseRevision
    ) {
      return { ok: false, reason: 'requirement-approval-stale' }
    }
    const {
      id: _id,
      baseRevision,
      reason,
      changes: _changes,
      uncaptured: _uncaptured,
      ...scope
    } = open.proposal
    const revision = RequirementRevisionSchema.parse({
      ...scope,
      projectId: args.projectId,
      objectiveId: args.watcherId,
      revision: baseRevision + 1,
      predecessor: baseRevision === 0 ? null : baseRevision,
      approval: {
        actor: { kind: 'approval-command', approvalEventId: args.approvalEventId },
        reason,
        approvedAtMs: args.approvedAtMs
      }
    })
    db.prepare(
      `INSERT INTO requirement_revision (
        watcher_id, revision, payload_json, proposal_digest, approved_at_ms
      ) VALUES (?, ?, ?, ?, ?)`
    ).run(
      args.watcherId,
      revision.revision,
      JSON.stringify(revision),
      args.digest,
      args.approvedAtMs
    )
    if (open.proposal.id !== DERIVED_PROPOSAL_ID) {
      db.prepare(
        "UPDATE requirement_proposal SET status = 'approved', resolved_at_ms = ? WHERE id = ?"
      ).run(args.approvedAtMs, open.proposal.id)
    }
    return { ok: true, revision: revision.revision }
  })
}
