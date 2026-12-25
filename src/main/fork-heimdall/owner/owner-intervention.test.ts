import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  KindAgnosticInterventionSchema,
  type Intervention
} from '../../../shared/fork-heimdall/owner/intervention'
import type {
  OwnerAdapter,
  OwnerInterventionRejection
} from '../../../shared/fork-heimdall/kind-contract'
import type { WatcherEnrollment } from '../../../shared/fork-heimdall/watcher-types'
import type { Snapshot } from '../../../shared/fork-heimdall/snapshot'
import type { WatcherLedger } from '../../../shared/fork-heimdall/ledger-types'
import { evaluateOwnerIntervention } from './owner-intervention'
import type { OwnerReportReadResult } from './owner-report-io'

type World = { revision: string }
type TestAction = {
  kind: 'apply-fix'
  capability: string
  visibility: 'local'
  contentIdentity: string
  evidenceKey: string
}

const acceptReportSchema = z
  .object({ kind: z.literal('accept-report'), filesModified: z.array(z.string()) })
  .strict()
const skipNodeSchema = z
  .object({
    kind: z.literal('skip-node'),
    taskKey: z.string(),
    rationale: z.string().trim().min(1).max(10)
  })
  .strict()
const KindInterventionSchema = z.discriminatedUnion('kind', [
  ...KindAgnosticInterventionSchema.options,
  acceptReportSchema,
  skipNodeSchema
])

function fakeOwner(rejection: OwnerInterventionRejection | null): OwnerAdapter<World, TestAction> {
  return {
    describeState: () => ({ text: 'state', truncated: false }),
    describeInterventions: () => 'accept-report',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a strict discriminated-union schema has no index signature, so it cannot structurally satisfy z.ZodType<Intervention>'s passthrough shape even though it validates the same fields at runtime.
    interventionSchema: KindInterventionSchema as unknown as z.ZodType<Intervention>,
    rejectIntervention: () => rejection,
    actionForIntervention: () => ({
      kind: 'apply-fix',
      capability: 'write',
      visibility: 'local',
      contentIdentity: 'revision-1',
      evidenceKey: 'apply-fix:revision-1'
    })
  }
}

const snapshot: Snapshot<World> = {
  freshness: 'live',
  contentIdentity: 'revision-1',
  observedAtMs: 1,
  world: { revision: 'revision-1' }
}
const ledger: WatcherLedger = { watcherId: 'watcher-1', entries: [] }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fakeOwner's rejectIntervention/actionForIntervention ignore their enrollment argument, so it is never read by this suite.
const enrollment = {} as WatcherEnrollment

function readOk(report: unknown): OwnerReportReadResult<unknown> {
  return { ok: true, path: '/report.json', report }
}

describe('evaluateOwnerIntervention', () => {
  it('routes a kind-agnostic move without consulting the kind gates', () => {
    const outcome = evaluateOwnerIntervention({
      read: readOk({ kind: 'continue' }),
      owner: fakeOwner({ gate: 'write-territory', reason: 'should never be reached' }),
      snapshot,
      ledger,
      enrollment,
      deviation: null
    })
    expect(outcome).toEqual({ status: 'agnostic', move: { kind: 'continue' } })
  })

  it.each([
    ['refuses continue while the question is open', 'open', 'malformed'],
    ['accepts continue once the question was answered', 'resolved', 'agnostic']
  ] as const)('%s', (_label, status, expected) => {
    const outcome = evaluateOwnerIntervention({
      read: readOk({ kind: 'continue' }),
      owner: fakeOwner(null),
      snapshot,
      ledger: {
        watcherId: 'watcher-1',
        entries: [
          {
            eventId: 'question-1',
            watcherId: 'watcher-1',
            atMs: 1,
            origin: 'owner',
            class: 'fact',
            kind: 'escalation',
            escalationId: 'worker-question:dispatch-1:message-1',
            escalationKind: 'worker-question',
            status,
            foldCount: 1,
            reason: 'message-1: Which branch?'
          }
        ]
      },
      enrollment,
      deviation: {
        kind: 'worker-question',
        messageId: 'message-1',
        dispatchId: 'dispatch-1',
        question: 'Which branch?'
      }
    })
    expect(outcome.status).toBe(expected)
  })

  it('propagates a read failure as malformed', () => {
    const outcome = evaluateOwnerIntervention({
      read: { ok: false, reason: 'missing' },
      owner: fakeOwner(null),
      snapshot,
      ledger,
      enrollment,
      deviation: null
    })
    expect(outcome.status).toBe('malformed')
  })

  it('rejects a kind-specific move that fails schema validation', () => {
    const outcome = evaluateOwnerIntervention({
      read: readOk({ kind: 'accept-report', filesModified: 'not-an-array' }),
      owner: fakeOwner(null),
      snapshot,
      ledger,
      enrollment,
      deviation: null
    })
    expect(outcome.status).toBe('malformed')
  })

  it('names UTF-16 units and marks the bounded over-cap text as a rejected preview', () => {
    const rationale = 'far too long for the cap'
    const outcome = evaluateOwnerIntervention({
      read: readOk({ kind: 'skip-node', taskKey: 'task-1', rationale }),
      owner: fakeOwner(null),
      snapshot,
      ledger,
      enrollment,
      deviation: null
    })
    if (outcome.status !== 'malformed') {
      throw new Error(`expected malformed, got ${outcome.status}`)
    }
    expect(outcome.reason).toBe(
      `rationale is ${rationale.length} JavaScript UTF-16 code units, over the 10-code-unit limit; previewed the first 10 code units (submission rejected, no correction applied): ${rationale.slice(0, 10)}`
    )
    expect(outcome.reason).not.toContain('too_big')
  })

  it.each([
    ['another dispatch', { kind: 'stall', dispatchId: 'dispatch-2' }],
    ['a non-stall deviation', { kind: 'worker-exited', dispatchId: 'dispatch-1', exitTail: null }],
    ['no decodable deviation', null]
  ] as const)('rejects a message-worker move aimed at %s', (_label, partial) => {
    const deviation =
      partial?.kind === 'stall'
        ? { ...partial, what: 'dispatch-node', inFlightSinceMs: 0, thresholdMs: 1 }
        : partial
    const outcome = evaluateOwnerIntervention({
      read: readOk({ kind: 'message-worker', dispatchId: 'dispatch-1', message: 'Keep both.' }),
      owner: fakeOwner(null),
      snapshot,
      ledger,
      enrollment,
      deviation
    })
    expect(outcome.status).toBe('malformed')
  })

  it('routes a message-worker move for the stalled dispatch', () => {
    const move = { kind: 'message-worker', dispatchId: 'dispatch-1', message: 'Keep both.' }
    const outcome = evaluateOwnerIntervention({
      read: readOk(move),
      owner: fakeOwner(null),
      snapshot,
      ledger,
      enrollment,
      deviation: {
        kind: 'stall',
        what: 'dispatch-node',
        dispatchId: 'dispatch-1',
        inFlightSinceMs: 0,
        thresholdMs: 1
      }
    })
    expect(outcome).toEqual({ status: 'agnostic', move })
  })
})
