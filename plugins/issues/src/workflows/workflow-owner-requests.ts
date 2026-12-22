import type { DatabaseSync } from 'node:sqlite'
import type { Context, OwnerApprovalResolution } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { writeMeta, type IssueStore } from '../issue-store'
import { IssuesError } from '../issues-error'
import { readNumber, readText } from '../issues-row-mapping'
import { digest } from '../profile.mjs'
import type { IssueWorkflowEngine } from './workflow-engine'
import { humanReviewerFrom } from './workflow-human-reviewer'
import { WORKFLOW_IN_FLIGHT_RUN_STATES } from './workflow-run-types'

const RESUBMIT_AFTER_MS = 60_000
const SUBMITS_PER_TICK = 20
const PAGES_PER_TICK = 5

const subjectSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('offer'), offerId: z.string() }),
  z.object({
    kind: z.literal('revision'),
    workflowUid: z.string(),
    rev: z.number(),
    contentHash: z.string()
  }),
  z.object({ kind: z.literal('attention') })
])
type Subject = z.infer<typeof subjectSchema>
type Wanted = { correlation: string; subject: Subject; question: string }

export type OwnerRequestContext = Pick<Context, 'ownerApprovals' | 'contracts'>

const correlationOf = (kind: Subject['kind'], parts: (string | number)[]) =>
  `${kind}:${digest(JSON.stringify(parts))}`

const request = z.object({ subject: subjectSchema })

/**
 * The owner request whose own alert already says what a queued one would, or null. Only offers
 * and revisions qualify: the host records an informational request without alerting anyone.
 */
function correlationForAlert(
  contracts: Context['contracts'] | undefined,
  kind: string,
  payload: string
): string | null {
  if (contracts?.ownerApprovals !== 1 || kind !== 'request') {
    return null
  }
  const { subject } = request.parse(JSON.parse(payload))
  if (subject.kind === 'offer') {
    return correlationOf('offer', [subject.offerId])
  }
  return subject.kind === 'revision'
    ? correlationOf('revision', [subject.workflowUid, subject.rev, subject.contentHash])
    : null
}

const inboxKey = (projectKey: string) => `owner-inbox.unavailable:${projectKey}`

/** When this host last said it has no owner inbox, or null when it has not. */
function inboxMissingSince(db: DatabaseSync, projectKey: string): number | null {
  const row = db.prepare('SELECT value FROM meta WHERE key=?').get(inboxKey(projectKey))
  return row ? Number(row.value) : null
}

/** A headless host offers the contract but has nowhere to put a request. */
const isInboxMissing = (error: unknown) =>
  error instanceof Error && error.message.includes('owner_approvals_unavailable')

/**
 * Whether a queued alert should go out. `covered` means the owner request already alerted them,
 * and `waiting` that it has yet to be accepted, so sending now could tell them twice.
 */
export function alertRouter(
  db: DatabaseSync,
  projectKey: string,
  contracts: Context['contracts'] | undefined
): (kind: string, payload: string) => 'send' | 'covered' | 'waiting' {
  const submitted = db.prepare('SELECT 1 FROM owner_requests WHERE project_key=? AND correlation=?')
  const pending = new Set(
    contracts?.ownerApprovals === 1 && inboxMissingSince(db, projectKey) === null
      ? wanted(db, projectKey, false).map((item) => item.correlation)
      : []
  )
  return (kind, payload) => {
    const correlation = correlationForAlert(contracts, kind, payload)
    if (!correlation) {
      return 'send'
    }
    if (submitted.get(projectKey, correlation)) {
      return 'covered'
    }
    return pending.has(correlation) ? 'waiting' : 'send'
  }
}

/** Drops alerts the host has now announced itself, so a later withdrawal cannot revive them. */
function dropCoveredAlerts(
  db: DatabaseSync,
  projectKey: string,
  contracts: Context['contracts'],
  correlation: string
): void {
  const rows = db
    .prepare(
      `SELECT a.id, n.kind, n.payload FROM workflow_alerts a JOIN workflow_notices n USING(project_key,id)
       WHERE a.project_key=?`
    )
    .all(projectKey)
  for (const row of rows) {
    const kind = readText(row, 'kind')
    if (correlationForAlert(contracts, kind, readText(row, 'payload')) === correlation) {
      db.prepare('DELETE FROM workflow_alerts WHERE project_key=? AND id=?').run(
        projectKey,
        readText(row, 'id')
      )
    }
  }
}

/** Everything in the project that waits on the owner, or that they should be told about. */
function wanted(db: DatabaseSync, projectKey: string, notices: boolean): Wanted[] {
  const offers = db
    .prepare(
      `SELECT o.id, w.slug, p.prefix || '-' || i.number AS issue, i.title
       FROM workflow_offers o JOIN workflow_runs r ON r.id=o.run_id
       JOIN workflows w ON w.uid=r.workflow_uid JOIN issues i ON i.uid=r.issue_uid
       JOIN projects p ON p.project_key=r.project_key
       WHERE r.project_key=? AND o.status='open'`
    )
    .all(projectKey)
    .map((row): Wanted => {
      const offerId = readText(row, 'id')
      return {
        correlation: correlationOf('offer', [offerId]),
        subject: { kind: 'offer', offerId },
        question: `Workflow ${readText(row, 'slug')} is waiting for your approval on ${readText(row, 'issue')}: ${readText(row, 'title')}`
      }
    })
  const revisions = db
    .prepare(
      `SELECT v.workflow_uid, v.rev, v.content_hash, v.proposes_enable, w.slug
       FROM workflow_revisions v JOIN workflows w ON w.uid=v.workflow_uid
       WHERE w.project_key=? AND w.archived_at IS NULL AND v.status='proposed'`
    )
    .all(projectKey)
    .map((row): Wanted => {
      const workflowUid = readText(row, 'workflow_uid')
      const rev = readNumber(row, 'rev')
      const contentHash = readText(row, 'content_hash')
      const enables = readNumber(row, 'proposes_enable') ? ' and turning it on' : ''
      return {
        correlation: correlationOf('revision', [workflowUid, rev, contentHash]),
        subject: { kind: 'revision', workflowUid, rev, contentHash },
        question: `A change to workflow ${readText(row, 'slug')} (rev ${rev})${enables} is proposed`
      }
    })
  const attention = !notices
    ? []
    : db
        .prepare(
          `SELECT s.run_id, s.step_id, s.needs_attention, w.slug
           FROM workflow_steps s JOIN workflow_runs r ON r.id=s.run_id
           JOIN workflows w ON w.uid=r.workflow_uid
           WHERE r.project_key=? AND s.needs_attention IS NOT NULL
             AND r.state IN (SELECT value FROM json_each(?))`
        )
        .all(projectKey, JSON.stringify(WORKFLOW_IN_FLIGHT_RUN_STATES))
        .map((row): Wanted => {
          const step = readText(row, 'step_id')
          return {
            correlation: correlationOf('attention', [
              readText(row, 'run_id'),
              step,
              readText(row, 'needs_attention')
            ]),
            subject: { kind: 'attention' },
            question: `Workflow ${readText(row, 'slug')} needs attention at step ${step}`
          }
        })
  return [...offers, ...revisions, ...attention]
}

function options(kind: Subject['kind']) {
  if (kind === 'attention') {
    return { informational: true as const }
  }
  const offer = kind === 'offer'
  return {
    options: [
      { id: 'approve', label: offer ? 'Approve' : 'Accept' },
      { id: 'reject', label: offer ? 'Dismiss' : 'Reject' }
    ],
    ...(offer ? {} : { floor: 'scope-change' as const })
  }
}

/** Submits what newly waits on the owner and withdraws what was settled some other way. */
export async function publishOwnerRequests(
  store: IssueStore,
  context: OwnerRequestContext,
  projectKey: string,
  check: () => Promise<unknown>
): Promise<number> {
  if (context.contracts?.ownerApprovals !== 1) {
    return 0
  }
  const db = store.connection()
  const current = wanted(db, projectKey, context.contracts['ownerApprovals.updates'] === 1)
  const known = new Map(
    db
      .prepare('SELECT * FROM owner_requests WHERE project_key=?')
      .all(projectKey)
      .map((row) => [readText(row, 'correlation'), row])
  )
  let failures = 0
  const due = current.filter((item) => {
    const row = known.get(item.correlation)
    return !row || (!row.answered && Date.now() - Number(row.submitted_at) >= RESUBMIT_AFTER_MS)
  })
  const missing = inboxMissingSince(db, projectKey)
  const probing = missing === null || Date.now() - missing >= RESUBMIT_AFTER_MS
  for (const item of probing ? due.slice(0, SUBMITS_PER_TICK) : []) {
    try {
      await check()
      await context.ownerApprovals.submit({
        operationId: item.correlation,
        projectKey,
        correlationId: item.correlation,
        question: item.question.slice(0, 2000),
        ...options(item.subject.kind)
      })
      store.write(Date.now(), (scope) => {
        scope.db
          .prepare(
            `INSERT INTO owner_requests(project_key,correlation,subject,submitted_at) VALUES (?,?,?,?)
             ON CONFLICT(project_key,correlation) DO UPDATE SET submitted_at=excluded.submitted_at`
          )
          .run(projectKey, item.correlation, JSON.stringify(item.subject), scope.now)
        scope.db.prepare('DELETE FROM meta WHERE key=?').run(inboxKey(projectKey))
        dropCoveredAlerts(scope.db, projectKey, context.contracts, item.correlation)
      })
    } catch (error) {
      if (!isInboxMissing(error)) {
        failures++
        continue
      }
      store.write(Date.now(), (scope) => writeMeta(scope.db, inboxKey(projectKey), `${scope.now}`))
      break
    }
  }
  const live = new Set(current.map((item) => item.correlation))
  for (const [correlation, row] of known) {
    if (live.has(correlation)) {
      continue
    }
    try {
      if (!row.answered) {
        await check()
        await context.ownerApprovals
          .withdraw({ projectKey, correlationId: correlation })
          .catch((error: unknown) => {
            if (!isInboxMissing(error)) {
              throw error
            }
          })
      }
      store.write(Date.now(), (scope) => {
        scope.db
          .prepare('DELETE FROM owner_requests WHERE project_key=? AND correlation=?')
          .run(projectKey, correlation)
      })
    } catch {
      failures++
    }
  }
  return failures
}

async function answer(
  engine: IssueWorkflowEngine,
  subject: Subject,
  resolution: OwnerApprovalResolution
): Promise<void> {
  const { optionId } = resolution
  if (resolution.state !== 'answered' || (optionId !== 'approve' && optionId !== 'reject')) {
    return
  }
  try {
    if (subject.kind === 'offer') {
      const owner = { kind: 'human' as const }
      await (optionId === 'approve'
        ? engine.approve({ offerId: subject.offerId }, owner)
        : engine.dismiss({ offerId: subject.offerId }, owner))
    } else if (subject.kind === 'revision') {
      const { workflowUid, rev, contentHash } = subject
      engine.revisions.reviewRevision(
        { workflowUid, rev, contentHash, decision: optionId === 'approve' ? 'accept' : 'reject' },
        // Only the owner can answer a host approval, which is the proof a review needs.
        humanReviewerFrom({ caller: { kind: 'desktop' } })
      )
    }
  } catch (error) {
    // The offer or text was decided, replaced or removed before the answer arrived.
    if (!(error instanceof IssuesError)) {
      throw error
    }
  }
}

/** Applies the owner's answers to exactly the offer or revision text each request named. */
export async function applyOwnerAnswers(
  store: IssueStore,
  context: OwnerRequestContext,
  projectKey: string,
  engine: IssueWorkflowEngine,
  check: () => Promise<unknown>
): Promise<number> {
  if (context.contracts?.ownerApprovals !== 1) {
    return 0
  }
  const db = store.connection()
  try {
    for (let page = 0; page < PAGES_PER_TICK; page++) {
      const row = db
        .prepare('SELECT cursor FROM owner_request_cursors WHERE project_key=?')
        .get(projectKey)
      const cursor = typeof row?.cursor === 'string' ? row.cursor : undefined
      await check()
      const changes = await context.ownerApprovals.changes({
        projectKey,
        ...(cursor ? { cursor } : {}),
        limit: 50
      })
      for (const resolution of changes.items) {
        const request = db
          .prepare(
            'SELECT subject FROM owner_requests WHERE project_key=? AND correlation=? AND answered=0'
          )
          .get(projectKey, resolution.correlationId)
        if (!request || resolution.state === 'withdrawn') {
          continue
        }
        await check()
        await answer(
          engine,
          subjectSchema.parse(JSON.parse(readText(request, 'subject'))),
          resolution
        )
        store.write(Date.now(), (scope) => {
          scope.db
            .prepare('UPDATE owner_requests SET answered=1 WHERE project_key=? AND correlation=?')
            .run(projectKey, resolution.correlationId)
        })
      }
      if (!changes.items.length || changes.cursor === null) {
        break
      }
      // Cursors are the host's to read; one from before a restart starts over there.
      store.write(Date.now(), (scope) => {
        scope.db
          .prepare(
            `INSERT INTO owner_request_cursors VALUES (?,?)
             ON CONFLICT(project_key) DO UPDATE SET cursor=excluded.cursor`
          )
          .run(projectKey, changes.cursor)
      })
    }
    return 0
  } catch (error) {
    return isInboxMissing(error) ? 0 : 1
  }
}
