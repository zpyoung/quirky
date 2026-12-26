import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { sha256Hex, type WorkstreamsDb } from '../store/workstreams-db'
import { openChatProblem } from './open-checkout-chats'
import { applyAcceptedOwnerAnswers } from './workstream-approval-sync'
import type { WorkstreamClose } from './workstream-close'
import {
  CLOSE_ANSWER_STANDS_MS,
  closeEvidence,
  closeOptions,
  closeQuestion,
  closeRequestDigest,
  closeRequestState
} from './workstream-close-request'
import { withdrawDecisionGenerations } from './workstream-decision-dispatch'
import { withdrawDecisions } from './workstream-decision-withdrawal'
import type { WorkstreamDecisions } from './workstream-decisions'
import type {
  ClosePreviewMemberAssessment,
  RequestedCheckout,
  WorkstreamDecision,
  WorkstreamRecord
} from './workstream-types'

const REQUESTS_PER_HOUR = 3
const HOUR_MS = 60 * 60 * 1000

const filedReceipt = z.object({ ok: z.literal(true), decision: z.object({ id: z.string() }) })

type Refusal = { ok: false; code: string; reason: string }

export type CloseRequestOutcome =
  | { ok: true; workstream: WorkstreamRecord; decision: WorkstreamDecision }
  | Refusal

function refused(code: string, reason: string): Refusal {
  return { ok: false, code, reason: `Nothing was closed. ${reason}` }
}

/** The request that already answers this one, so the owner isn't asked again. */
function standingRequest(
  ws: WorkstreamRecord,
  evidence: string,
  digest: string,
  now: number
): WorkstreamDecision | undefined {
  return ws.decisions.findLast(({ closeRequest, ...decision }) => {
    if (!closeRequest) {
      return false
    }
    if (closeRequest.run) {
      return closeRequest.run.state === 'approved'
    }
    if (decision.state !== 'settled') {
      return closeRequest.digest === digest
    }
    return (
      closeRequestState({ ...decision, closeRequest })?.status === 'declined' &&
      closeRequest.evidence === evidence &&
      now - (decision.answeredAt ?? 0) < CLOSE_ANSWER_STANDS_MS
    )
  })
}

function requestedCheckouts(
  members: ClosePreviewMemberAssessment[],
  removeMemberKeys: string[]
): RequestedCheckout[] | null {
  const checkouts: RequestedCheckout[] = []
  for (const memberKey of removeMemberKeys) {
    const member = members.find((entry) => entry.memberKey === memberKey)
    if (!member?.headOid) {
      return null
    }
    checkouts.push({
      memberKey,
      workspaceId: member.workspaceId,
      label: member.label,
      branch: member.branch,
      headOid: member.headOid,
      unpushedCommits: member.unpushedCommits
    })
  }
  return checkouts
}

type CloseRequestServices = {
  db: WorkstreamsDb
  decisions: WorkstreamDecisions
  closer: WorkstreamClose
}

type CloseRequestInput = {
  projectKey: string
  workstreamId: string
  previewId: string
  /** The keys as the caller gave them, so a retry is recognized after the members change. */
  givenKeys: string[]
  /** The recorded keys for `givenKeys`, without any the caller may not name. */
  removeMemberKeys: string[]
  requestedBy: string
}

/** Asks the owner in Needs you to close a workstream for an agent on a paired device. Closes nothing. */
export async function requestClose(
  context: Context,
  services: CloseRequestServices,
  input: CloseRequestInput
): Promise<CloseRequestOutcome> {
  try {
    return await fileCloseRequest(context, services, input)
  } catch (error) {
    console.error('Could not ask the owner to close a workstream', input.workstreamId, error)
    return refused('owner_unavailable', "Quirky couldn't ask the owner. Try again in a moment.")
  }
}

async function fileCloseRequest(
  context: Context,
  services: CloseRequestServices,
  input: CloseRequestInput
): Promise<CloseRequestOutcome> {
  const { db } = services
  const { projectKey, workstreamId } = input
  const { ownerApprovals } = context
  if (!ownerApprovals || context.contracts?.['ownerApprovals.acknowledge'] !== 1) {
    return refused(
      'owner_approval_unsupported',
      "The owner has to approve this, and this version of Quirky can't ask them. Ask the owner to update Quirky or to close the workstream."
    )
  }
  await applyAcceptedOwnerAnswers(context, db, projectKey)
  const read = () => db.getWorkstream(projectKey, workstreamId)
  const current = read()
  if (!current) {
    return refused('not_found', 'Workstream not found.')
  }

  const operationId = `close_${sha256Hex(
    JSON.stringify([workstreamId, input.previewId, input.givenKeys.toSorted()])
  )}`
  const filed = filedReceipt.safeParse(db.getReceipt(projectKey, operationId)?.result)
  const earlier =
    filed.success && current.decisions.find((entry) => entry.id === filed.data.decision.id)
  if (earlier) {
    return { ok: true, workstream: current, decision: earlier }
  }
  const last = current.decisions.findLast((entry) => entry.closeRequest)
  if (
    last?.closeRequest?.run?.state === 'approved' ||
    (current.status === 'archived' && last?.closeRequest?.run?.state === 'closed')
  ) {
    return { ok: true, workstream: current, decision: last }
  }
  if (current.status === 'archived') {
    return refused('not_active', 'The workstream is already closed.')
  }
  if (current.status === 'closing') {
    return refused('close_in_progress', 'The workstream is already being closed.')
  }
  if (new Set(input.givenKeys).size !== new Set(input.removeMemberKeys).size) {
    return refused('unknown_member', 'A member key is not in this workstream.')
  }

  const removeMemberKeys = [...new Set(input.removeMemberKeys)]
  const checked = await services.closer.check({ ...input, removeMemberKeys })
  if (checked.status === 'refused') {
    return refused(checked.code, checked.reason)
  }
  const checkouts = requestedCheckouts(checked.members, removeMemberKeys)
  if (!checkouts) {
    return refused('unsafe_removal', "Quirky can't tell which commit a checkout is at.")
  }
  const chat = await openChatProblem(context, checked.ws, checkouts)
  if (chat) {
    return refused('unsafe_removal', chat)
  }
  const evidence = closeEvidence(checked.ws.lifecycleEpoch, checked.members)
  const digest = closeRequestDigest(evidence, removeMemberKeys)

  let ws = read()
  for (;;) {
    if (
      !ws ||
      ws.status !== checked.ws.status ||
      ws.lifecycleEpoch !== checked.ws.lifecycleEpoch ||
      ws.membershipRevision !== checked.ws.membershipRevision
    ) {
      return refused('preview_stale', 'The workstream changed; generate a fresh preview.')
    }
    const now = Date.now()
    const standing = standingRequest(ws, evidence, digest, now)
    if (standing) {
      return { ok: true, workstream: ws, decision: standing }
    }
    const recent = ws.decisions.filter(
      (entry) => entry.closeRequest && entry.requestedAt > now - HOUR_MS
    )
    if (recent.length >= REQUESTS_PER_HOUR) {
      return refused(
        'asked_too_often',
        `The owner was already asked ${recent.length} times in the last hour.`
      )
    }
    const replaced = ws.decisions.find((entry) => entry.closeRequest && entry.state !== 'settled')
    if (!replaced) {
      break
    }
    // the owner may have answered it already, and that answer wins
    await withdrawDecisionGenerations(db, ownerApprovals, projectKey, replaced, Date.now)
    await applyAcceptedOwnerAnswers(context, db, projectKey)
    withdrawDecisions(
      db,
      {
        projectKey,
        workstreamId,
        now: Date.now(),
        reason: 'Replaced by a newer request to close this workstream.'
      },
      (decision) => decision.id === replaced.id
    )
    ws = read()
  }

  const question = closeQuestion(ws.name, checkouts)
  if (!question) {
    return refused(
      'too_many_checkouts',
      "One question can't name them all. Ask to delete fewer checkouts."
    )
  }
  try {
    return await services.decisions.requestDecision({
      operationId,
      projectKey,
      workstreamId,
      question,
      options: closeOptions(checkouts),
      floor: 'irreversible',
      requestedBy: input.requestedBy,
      closeRequest: {
        evidence,
        digest,
        memberKeys: ws.members.map((member) => member.memberKey),
        checkouts
      }
    })
  } catch (error) {
    // the host refused the question, so the request was discarded
    console.error('Could not ask the owner to close a workstream', workstreamId, error)
    return refused('owner_unavailable', 'Quirky refused to ask the owner.')
  }
}
