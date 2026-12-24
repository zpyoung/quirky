import type {
  BlockedOperation,
  BlockedOperationCommand,
  BlockedOperationRefusal,
  BlockedOperationResponder
} from './blocked-operation'

const SCOPE = { host: 'local', project: 'repo-1', sourceEngine: 'heimdall', runId: 'run-1' }
const OWNER: BlockedOperationResponder = { kind: 'owner', id: 'claude' }
const OPERATOR: BlockedOperationResponder = { kind: 'user', id: 'operator' }

/** What one client read before the transfer, then went offline holding. */
const beforeTransfer: BlockedOperation = {
  version: 1,
  ...SCOPE,
  subjectId: 'subject-1',
  occurrenceId: 'subject-1#first',
  generation: 1,
  revision: 1,
  kind: 'owner-decision',
  reason: 'check-failed',
  evidence: [{ type: 'ledger-entry', ref: 'entry-1' }],
  responder: OWNER,
  allowedActions: ['intervene'],
  openedAtMs: 1_000,
  wait: { policy: 'bounded', nextWakeAtMs: null, escalationDeadlineMs: null },
  fallback: 're-wake',
  settled: null,
  history: [
    {
      atMs: 1_000,
      event: 'opened',
      responder: OWNER,
      generation: 1,
      operationId: null,
      disposition: null
    }
  ]
}

/** The same occurrence once the retry budget moved it to a person. */
const afterTransfer: BlockedOperation = {
  ...beforeTransfer,
  generation: 2,
  revision: 3,
  evidence: [{ type: 'ledger-entry', ref: 'entry-3' }],
  responder: OPERATOR,
  allowedActions: ['answer'],
  wait: { policy: 'indefinite' },
  fallback: 'none',
  history: [
    ...beforeTransfer.history,
    {
      atMs: 3_000,
      event: 'transferred',
      responder: OPERATOR,
      generation: 2,
      operationId: 'handoff-1',
      disposition: null
    }
  ]
}

/** The same subject blocking again: a new occurrence with nothing carried over. */
const nextOccurrence: BlockedOperation = {
  ...beforeTransfer,
  occurrenceId: 'subject-1#second',
  openedAtMs: 9_000,
  evidence: [{ type: 'ledger-entry', ref: 'entry-9' }],
  history: [{ ...beforeTransfer.history[0]!, atMs: 9_000 }]
}

const fromOfflineRead: BlockedOperationCommand = {
  version: 1,
  operationId: 'offline-reply',
  scope: SCOPE,
  occurrenceId: beforeTransfer.occurrenceId,
  generation: beforeTransfer.generation,
  expectedRevision: beforeTransfer.revision,
  responder: OWNER,
  action: 'intervene',
  body: 'Use main.'
}

const fromCurrentRead: BlockedOperationCommand = {
  ...fromOfflineRead,
  operationId: 'current-reply',
  generation: afterTransfer.generation,
  expectedRevision: afterTransfer.revision,
  responder: OPERATOR,
  action: 'answer'
}

const cases: {
  name: string
  command: BlockedOperationCommand
  against: BlockedOperation
  refusal: BlockedOperationRefusal | null
}[] = [
  {
    name: 'the displaced responder replays what it read',
    command: fromOfflineRead,
    against: afterTransfer,
    refusal: 'displaced-responder'
  },
  {
    name: 'the new responder with the old generation',
    command: { ...fromCurrentRead, generation: 1 },
    against: afterTransfer,
    refusal: 'stale-generation'
  },
  {
    name: 'the current responder',
    command: fromCurrentRead,
    against: afterTransfer,
    refusal: null
  },
  {
    name: 'an earlier answer against the next occurrence',
    command: fromCurrentRead,
    against: nextOccurrence,
    refusal: 'stale-occurrence'
  }
]

/** Data only, so any projection or consumer of this contract can be held to the same handoff. */
export const BLOCKED_OPERATION_HANDOFF_FIXTURE = {
  beforeTransfer,
  afterTransfer,
  nextOccurrence,
  cases
}
