import { z } from 'zod'
import type { ResourceContext } from './approved-projects'
import { claimForAgent, linkOf, lookForAgent } from './preset-agent-start'
import type { Stores } from './project-stores'
import { ReferenceRefusal } from './reference-refusal'
import {
  id,
  pageInput,
  projectKey,
  readCommand,
  steppedCommand,
  type Command,
  type InStore
} from './scoped-command'
import { isAsReviewed, lookAgain } from './start-checks'
import { lookUpStart, sendStart, withdrawLoop, type StartAnswer } from './start-dispatch'
import type { StartReason } from './start-draft'
import { startOptionsCommand } from './start-options'
import { startPlanCommand } from './start-plan'
import {
  describeStart,
  inFlight,
  isUnresolved,
  isVoided,
  isWorkerOpen,
  settleStart,
  voidStart,
  wasNeverStarted
} from './start-progress'
import { isExpired, reviewedIn, type StartRow } from './store/start-store'

const oneInput = z.strictObject({ projectKey, id })
const confirmInput = z.strictObject({
  projectKey,
  id,
  /** Of exactly what the user reviewed. */
  digest: z.string().regex(/^[a-f0-9]{64}$/)
})
const listInput = z.strictObject({ projectKey, ...pageInput })

type One = z.infer<typeof oneInput>
type Confirmed = z.infer<typeof confirmInput>
type EndReason = Extract<StartReason, 'changed' | 'expired'>
type Outcome = { row: StartRow; answer: StartAnswer | null }

const settled =
  (startId: string, answer: StartAnswer, isSender = false) =>
  ({ starts, associations, caller }: Stores & { caller: { subject: string } }): StartRow =>
    settleStart({ starts, associations }, starts.require(startId, caller.subject), answer, {
      isSender
    })

/** Ends what was reviewed, so changing something back can't bring the consent back. */
async function endReviewed(
  context: ResourceContext,
  { projectKey: project, id: startId }: One,
  row: StartRow,
  reason: EndReason,
  inStore: InStore<Confirmed>,
  /** Why its preset can't start it. */
  refusal?: ReferenceRefusal
): Promise<Outcome> {
  // Also while a loop can't be withdrawn: its button asks this plugin before anything runs.
  voidStart(row.id)
  if (row.status === 'opened') {
    const answer = await withdrawLoop(context, { projectKey: project, start: row })
    // Someone pressed Start loop in the meantime, or nobody can tell.
    if (answer.state !== 'missing') {
      return { row: await inStore(settled(startId, answer, true)), answer }
    }
  }
  await inStore(({ starts }) => starts.end(row, 'canceled', reason))
  throw refusal ?? new ReferenceRefusal(reason === 'expired' ? 'start_expired' : 'start_changed')
}

/** A refusal is an answer here, because it ends the start. Losing access or the host doesn't. */
const orRefusal = <T>(asked: Promise<T>): Promise<T | ReferenceRefusal> =>
  asked.catch((error: unknown) => {
    if (error instanceof ReferenceRefusal) {
      return error
    }
    throw error
  })

async function confirmOnce(
  context: ResourceContext,
  input: Confirmed,
  inStore: InStore<Confirmed>
): Promise<Outcome> {
  let row = await inStore(({ starts, caller }) => starts.require(input.id, caller.subject))
  if (row.digest !== input.digest) {
    throw new ReferenceRefusal('start_changed')
  }
  if (isUnresolved(row)) {
    const answer = await lookUpStart(context, { projectKey: input.projectKey, start: row })
    row = await inStore(settled(input.id, answer, true))
    const isOpen = row.status === 'opened' || wasNeverStarted(row, answer)
    if (!isOpen || row.payload === null || isExpired(row)) {
      return { row, answer }
    }
  } else if (row.status !== 'draft') {
    return { row, answer: null }
  }
  if (isExpired(row)) {
    return endReviewed(context, input, row, 'expired', inStore)
  }
  const payload = isVoided(row) ? null : reviewedIn(row, input.projectKey)
  const link = linkOf(row)
  const linked = link && { projectKey: input.projectKey, link, startId: row.id }
  const [look, seen] = await Promise.all([
    payload && lookAgain(context, payload, inStore),
    linked && orRefusal(lookForAgent(context, linked, inStore))
  ])
  if (seen instanceof ReferenceRefusal) {
    return endReviewed(context, input, row, 'changed', inStore, seen)
  }
  if (!payload || !look) {
    return endReviewed(context, input, row, 'changed', inStore)
  }
  const send = inStore((call): { sending: StartRow } | { found: StartRow } | EndReason => {
    const now = call.starts.require(input.id, call.caller.subject)
    if (now.status !== row.status) {
      return { found: now }
    }
    if (isExpired(now)) {
      return 'expired'
    }
    if (isVoided(now) || !isAsReviewed(call, payload, look)) {
      return 'changed'
    }
    if (!call.starts.change(now, { status: 'sending', sentAt: Date.now() })) {
      return 'changed'
    }
    if (linked && seen) {
      claimForAgent(call, linked, seen)
    }
    return { sending: call.starts.require(input.id, call.caller.subject) }
  })
  const next = await (linked ? orRefusal(send) : send)
  if (next instanceof ReferenceRefusal) {
    return endReviewed(context, input, row, 'changed', inStore, next)
  }
  if (typeof next === 'string') {
    return endReviewed(context, input, row, next, inStore)
  }
  if ('found' in next) {
    return { row: next.found, answer: null }
  }
  const answer = await sendStart(context, next.sending, payload)
  return { row: await inStore(settled(input.id, answer, true)), answer }
}

async function confirm(
  context: ResourceContext,
  input: Confirmed,
  inStore: InStore<Confirmed>
): Promise<object> {
  if (inFlight.has(input.id)) {
    return inStore(({ starts, caller }) =>
      describeStart(caller, starts.require(input.id, caller.subject))
    )
  }
  // Before anything is awaited, so a second press always finds it.
  inFlight.add(input.id)
  let outcome: Outcome
  try {
    outcome = await confirmOnce(context, input, inStore)
  } finally {
    inFlight.delete(input.id)
  }
  return describeStart({ kind: 'desktop' }, outcome.row, {
    answer: outcome.answer,
    preview: true
  })
}

async function check(context: ResourceContext, input: One, inStore: InStore<One>) {
  const row = await inStore(({ starts, caller }) => starts.require(input.id, caller.subject))
  if (!isUnresolved(row) && !isWorkerOpen(row)) {
    return describeStart({ kind: 'desktop' }, row, { preview: true })
  }
  const answer = await lookUpStart(context, { projectKey: input.projectKey, start: row })
  const now = await inStore(settled(input.id, answer))
  return describeStart({ kind: 'desktop' }, now, { answer, preview: true })
}

async function cancel(context: ResourceContext, input: One, inStore: InStore<One>) {
  const row = await inStore(({ starts, caller }) => starts.require(input.id, caller.subject))
  const end = (expected: StartRow) =>
    inStore(({ starts, caller }) => {
      // Someone may have pressed the start button since it was read.
      if (inFlight.has(expected.id) || !starts.end(expected, 'canceled', 'withdrawn')) {
        throw new ReferenceRefusal('start_unresolved')
      }
      return describeStart(caller, starts.require(input.id, caller.subject))
    })
  if (row.status === 'draft') {
    return end(row)
  }
  if (!isUnresolved(row)) {
    return describeStart({ kind: 'desktop' }, row)
  }
  if (inFlight.has(row.id)) {
    throw new ReferenceRefusal('start_unresolved')
  }
  const asked = { projectKey: input.projectKey, start: row }
  const answer = await (row.target === 'loop'
    ? withdrawLoop(context, asked)
    : lookUpStart(context, asked))
  const now = await inStore(settled(input.id, answer))
  if (answer.state === 'missing' && (row.target === 'loop' || wasNeverStarted(now, answer))) {
    return end(now)
  }
  if (isUnresolved(now)) {
    throw new ReferenceRefusal('start_unresolved')
  }
  return describeStart({ kind: 'desktop' }, now)
}

export const startCommands: Readonly<Record<string, Command>> = {
  'starts.options': startOptionsCommand,
  'starts.plan': startPlanCommand,
  /** The only one that can cause work outside this plugin. */
  'starts.confirm': steppedCommand(confirmInput, confirm),
  /** Asks what became of it, and never sends anything. */
  'starts.check': steppedCommand(oneInput, check),
  'starts.cancel': steppedCommand(oneInput, cancel),
  'starts.list': readCommand(listInput, ({ starts, input, caller }) => {
    const { items, nextCursor } = starts.list(input)
    return { items: items.map((row) => describeStart(caller, row)), nextCursor }
  })
}
