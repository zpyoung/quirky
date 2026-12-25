import type { Invocation } from '@quirky/plugin-sdk'
import { WORKSTREAMS } from './association'
import type { Stores } from './project-stores'
import { ReferenceRefusal } from './reference-refusal'
import { OWNING_HOST } from './resource-entry'
import type { StartAnswer } from './start-dispatch'
import { isExpired, payloadOf, UNRESOLVED, type StartRow } from './store/start-store'

/** Sooner than this, a request may still be on its way to its owner. */
const SETTLED_AFTER_MS = 60_000
/** Later than this, its owner may have forgotten it, so `missing` proves nothing. */
export const REMEMBERED_FOR_MS = 24 * 60 * 60 * 1000
const LINK_PURPOSE = 'Started from this'

/** Starts being confirmed right now. Another press of the same button joins the first. */
export const inFlight = new Set<string>()

/** Starts that ended while New loop may still show them, so undoing the change can't revive them. */
const voided = new Set<string>()
export const voidStart = (id: string) => voided.add(id)
export const isVoided = ({ id }: Pick<StartRow, 'id'>) => voided.has(id)

export const isUnresolved = ({ status }: Pick<StartRow, 'status'>) => UNRESOLVED.includes(status)
/** The Workstream is there, but nobody has said yet whether its coordinator started. */
export const isWorkerOpen = ({ status, target, worker }: StartRow) =>
  status === 'applied' && target === 'workstream' && (worker === 'pending' || worker === 'unknown')

/** True only when its owner can still tell that it never got the request. */
export function wasNeverStarted(row: StartRow, answer: StartAnswer | null): boolean {
  const age = row.sentAt === null ? 0 : Date.now() - row.sentAt
  return (
    answer?.state === 'missing' &&
    row.status === 'unknown' &&
    age >= SETTLED_AFTER_MS &&
    age <= REMEMBERED_FOR_MS
  )
}

/** Whether confirming it would send what was reviewed. */
export function canSend(row: StartRow, answer: StartAnswer | null): boolean {
  return (
    !inFlight.has(row.id) &&
    !isVoided(row) &&
    !isExpired(row) &&
    row.payload !== null &&
    (row.status === 'draft' || row.status === 'opened' || wasNeverStarted(row, answer))
  )
}

function stateOf(row: StartRow, answer: StartAnswer | null) {
  if (row.status === 'draft') {
    return inFlight.has(row.id) ? 'sending' : isExpired(row) ? 'canceled' : 'draft'
  }
  return wasNeverStarted(row, answer) ? 'not_found' : row.status
}

/** A paired device reads that something was started and where, never what was asked of it. */
export function describeStart(
  { kind }: Pick<Invocation, 'kind'>,
  row: StartRow,
  { answer = null, preview = false }: { answer?: StartAnswer | null; preview?: boolean } = {}
) {
  const { id, target, placeName, worker, prompt, sentAt, createdAt, updatedAt } = row
  const { presetRunId, presetStepId } = row
  const state = stateOf(row, answer)
  const shown = {
    id,
    target,
    placeName,
    state,
    worker,
    instructions: prompt,
    sentAt,
    createdAt,
    updatedAt
  }
  return kind === 'desktop'
    ? {
        ...shown,
        summary: row.summary,
        digest: row.digest,
        expiresAt: row.expiresAt,
        reason: state === 'canceled' && row.status === 'draft' ? ('expired' as const) : row.reason,
        reference: row.reference,
        canSend: canSend(row, answer),
        /** The step of a preset run that it was reviewed for, or null. */
        preset:
          presetRunId !== null && presetStepId !== null
            ? { runId: presetRunId, stepId: presetStepId }
            : null,
        ...(preview ? { preview: payloadOf(row) } : {})
      }
    : shown
}

type Settling = Pick<Stores, 'starts' | 'associations'>

/** Names the work on each of its resources, once. */
function addBacklinks({ starts, associations }: Settling, start: StartRow, name: string | null) {
  for (const id of starts.resourcesOf(start.id)) {
    if (start.target !== 'workstream' || !start.reference || !name) {
      starts.listUnder(start.id, id)
      continue
    }
    try {
      associations.link(
        { kind: 'resource', id },
        {
          hostId: OWNING_HOST,
          namespace: WORKSTREAMS,
          kind: 'workstream',
          id: start.reference,
          name
        },
        { purpose: LINK_PURPOSE, note: null }
      )
    } catch (error) {
      if (!(error instanceof ReferenceRefusal && error.code === 'too_many_links')) {
        throw error
      }
      starts.listUnder(start.id, id)
    }
  }
}

/**
 * Saves what its owner said, in the caller's transaction. Only an open start changes, so its
 * backlinks are added once however often it is checked.
 */
export function settleStart(
  call: Settling,
  row: StartRow,
  answer: StartAnswer,
  { isSender = false }: { isSender?: boolean } = {}
): StartRow {
  const { starts } = call
  if (isWorkerOpen(row)) {
    if (answer.state === 'started') {
      starts.change(row, { status: 'applied', worker: answer.worker, prompt: answer.prompt })
    }
  } else if (isUnresolved(row)) {
    switch (answer.state) {
      case 'started': {
        const { reference, worker, prompt, name } = answer
        const change = { status: 'applied', reference, worker, prompt, payload: null } as const
        if (starts.change(row, change)) {
          addBacklinks(call, { ...row, ...change }, name)
        }
        break
      }
      case 'stopped':
        starts.change(row, { status: 'applied', worker: 'stopped', payload: null })
        break
      case 'refused':
        starts.end(row, 'refused', answer.reason)
        break
      case 'draft':
        starts.change(row, { status: 'opened' })
        break
      case 'pending':
        starts.change(row, { status: 'sending' })
        break
      default:
        // Otherwise the request that is under way settles it.
        if (isSender || !inFlight.has(row.id)) {
          starts.change(row, { status: 'unknown' })
        }
    }
  }
  return starts.require(row.id, row.subject)
}
