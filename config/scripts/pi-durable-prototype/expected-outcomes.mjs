import { isDeepStrictEqual } from 'node:util'

const send = (requestId, detail) => ({ requestId, delivery: 'accepted', final: 'done', ...detail })
const FIRST = send('request-1')
/** The answer was lost with the worker, so the send is unknown until it is looked up by its id. */
const lost = (requestId, lookup, detail) =>
  send(requestId, { afterCrash: 'unknown', lookup, ...detail })
const ABORTED = send('request-1', { final: 'unanswered: aborted' })
const uncertain = (outcome) => [{ operation: 'x', outcome }]
const UNKNOWN = { unproven: uncertain('unknown') }

/** A finished run that touched nothing. Each case below says how it differs. */
const FINISHED = {
  edits: 0,
  reads: 0,
  ciRequests: 0,
  ciBuilds: 0,
  ciCancelled: false,
  sends: [FIRST],
  unproven: [],
  toolResults: [],
  lastAnswer: 'stop',
  runFailure: null
}
const EDITED = { edits: 1, providerCalls: 2, toolResults: ['apply_edit: ok'] }
const CI_PASSED = { providerCalls: 2, ciRequests: 1, ciBuilds: 1, toolResults: ['run_ci: ok'] }
const EDIT_INTERRUPTED = {
  providerCalls: 2,
  toolResults: ['apply_edit: interrupted'],
  guarded: UNKNOWN
}
const EDIT_ASKED_AGAIN = {
  library: { edits: 2, toolResults: ['apply_edit: interrupted', 'apply_edit: ok'] },
  guarded: { ...UNKNOWN, toolResults: ['apply_edit: interrupted', 'apply_edit: blocked'] }
}
const RUN_STOPPED = {
  providerCalls: 1,
  sends: [ABORTED],
  lastAnswer: 'toolUse',
  runFailure: 'aborted'
}
const CI_STOPPED = {
  ...RUN_STOPPED,
  ciRequests: 1,
  ciBuilds: 1,
  ciCancelled: true,
  toolResults: ['run_ci: aborted']
}

/** What a reader has to be told after each case; `library` and `guarded` add to the shared part. */
const EXPECTED = {
  'killed-while-the-file-is-made': { ...EDITED, sends: [FIRST] },
  'input-before-commit': { ...EDITED, sends: [lost('request-1', 'absent')] },
  'input-before-acknowledgement': { ...EDITED, sends: [lost('request-1', 'found')] },
  'input-killed-again-while-resending': { ...EDITED, sends: [lost('request-1', 'found')] },
  'input-never-delivered': {
    ...EDITED,
    sends: [send('request-1', { afterCrash: 'pending', lookup: 'absent' })]
  },
  'steer-before-acknowledgement': { ...CI_PASSED, sends: [FIRST, lost('request-2', 'found')] },
  'receipts-read-while-no-worker-runs': {
    ...CI_PASSED,
    providerCalls: 4,
    sends: [
      FIRST,
      lost('request-2', 'found'),
      send('request-3', { afterCrash: 'pending', lookup: 'absent' })
    ],
    receipts: ['request-1: placed', 'request-2: queued']
  },
  'edit-settled-by-a-person': {
    edits: 2,
    providerCalls: 6,
    sends: [FIRST, send('request-2'), send('request-3')],
    toolResults: ['apply_edit: interrupted', 'apply_edit: blocked', 'apply_edit: ok'],
    settledEdits: 1,
    settled: [{ operation: 'x', outcome: 'applied' }]
  },
  'equal-messages-with-their-own-ids': {
    providerCalls: 2,
    sends: [FIRST, lost('request-2', 'found')]
  },
  'request-id-reused-for-another-message': {
    ...EDITED,
    library: { sends: [FIRST, FIRST] },
    guarded: {
      sends: [FIRST, send('request-1', { delivery: 'refused', refusal: 'conflict' })]
    }
  },

  'model-requested': { providerCalls: 2 },
  'model-streaming': { providerCalls: 2 },
  'model-killed-until-retries-end': {
    providerCalls: 4,
    sends: [send('request-1', { final: 'unanswered: interrupted' })],
    lastAnswer: null,
    runFailure: 'interrupted'
  },

  'safe-read': { providerCalls: 2, reads: 2, toolResults: ['read_note: ok'] },
  'edit-before-effect': EDIT_INTERRUPTED,
  'edit-after-effect': { ...EDIT_INTERRUPTED, edits: 1 },
  'edit-after-effect-model-asks-again': { ...EDIT_ASKED_AGAIN, edits: 1, providerCalls: 3 },
  'edit-after-effect-receipt-found': { ...EDITED, unproven: uncertain('applied') },
  'edit-before-effect-receipt-absent': {
    edits: 1,
    providerCalls: 3,
    unproven: uncertain('not-applied'),
    toolResults: ['apply_edit: interrupted', 'apply_edit: ok']
  },
  'edit-after-receipt': EDITED,
  'ci-after-trigger': { ...CI_PASSED, ciRequests: 2 },
  'ci-parked': CI_PASSED,
  'ci-result-before-acknowledgement': {
    ...CI_PASSED,
    edits: 1,
    providerCalls: 3,
    toolResults: ['run_ci: ok', 'apply_edit: ok']
  },

  'approval-parked-then-allowed': EDITED,
  'approval-parked-then-refused': { providerCalls: 2, toolResults: ['apply_edit: blocked'] },
  'approval-before-acknowledgement': EDITED,

  'child-created': {
    edits: 1,
    providerCalls: 4,
    toolResults: ['subagent: ok', 'apply_edit: ok']
  },
  'child-edit-after-effect': {
    edits: 1,
    providerCalls: 4,
    toolResults: ['subagent: ok', 'apply_edit: interrupted'],
    guarded: UNKNOWN
  },
  'child-edit-parent-asks-again': {
    edits: 1,
    providerCalls: 5,
    library: {
      edits: 2,
      toolResults: ['subagent: ok', 'apply_edit: interrupted', 'apply_edit: ok']
    },
    guarded: {
      ...UNKNOWN,
      toolResults: ['subagent: ok', 'apply_edit: interrupted', 'apply_edit: blocked']
    }
  },

  'stop-before-commit': {
    ciRequests: 1,
    ciBuilds: 1,
    library: { edits: 1, providerCalls: 3, toolResults: ['run_ci: ok', 'apply_edit: ok'] },
    guarded: CI_STOPPED
  },
  'stop-killed-again-before-it-is-applied': CI_STOPPED,
  'stop-killed-again-while-applied': CI_STOPPED,
  'stop-before-a-lost-message-is-sent-again': {
    library: { ...EDITED, sends: [lost('request-1', 'absent')] },
    guarded: {
      providerCalls: 0,
      sends: [lost('request-1', 'absent', { delivery: 'withdrawn', final: 'absent' })],
      lastAnswer: null
    }
  },
  'stop-while-cancelling': CI_STOPPED,
  'stop-before-acknowledgement': CI_STOPPED,
  'stop-after-edit-effect': {
    ...RUN_STOPPED,
    edits: 1,
    toolResults: ['apply_edit: aborted'],
    guarded: UNKNOWN
  },

  // How far the losing owner gets before it fails is a race, so its model requests are not pinned.
  'second-owner-while-first-edits': {
    library: { ...EDIT_ASKED_AGAIN.library, rival: 'ready', firstOwner: 'failed: SessionFailed' },
    guarded: {
      edits: 1,
      toolResults: ['apply_edit: ok'],
      rival: 'refused',
      firstOwner: 'still usable'
    }
  },
  'second-owner-while-first-is-idle': {
    reads: 1,
    library: {
      edits: 2,
      sends: [FIRST, send('request-2'), lost('request-3', 'absent')],
      toolResults: ['read_note: ok', 'apply_edit: ok', 'apply_edit: ok'],
      rival: 'ready',
      firstOwner: 'failed: SessionFailed'
    },
    guarded: {
      edits: 1,
      sends: [FIRST, send('request-3')],
      toolResults: ['read_note: ok', 'apply_edit: ok'],
      rival: 'refused',
      firstOwner: 'still usable'
    }
  },
  'two-owners-start-together': { ...EDITED, contenders: ['ready', 'refused'] },
  'first-owner-stopped-not-dead': { ...CI_PASSED, rival: 'refused' },
  'owner-killed-while-rival-waits': {
    ...EDIT_INTERRUPTED,
    edits: 1,
    rivalWhileFrozen: 'refused',
    rivalAfterKill: 'ready'
  }
}

/** A random round can end in several ways, so it only has to end in one a person can read. */
const READABLE_ENDS = ['done', 'unanswered: interrupted']
const READABLE_ENDS_AFTER_STOP = [...READABLE_ENDS, 'unanswered: aborted', 'absent']
function differencesOfRandomRound({ sends, stopAfterMs }) {
  const [{ delivery, final }] = sends
  const ends = stopAfterMs === null ? READABLE_ENDS : READABLE_ENDS_AFTER_STOP
  const isReadable = ends.includes(final) && (final === 'absent') === (delivery === 'withdrawn')
  return isReadable ? [] : [`the send ended as ${delivery}, ${final}`]
}

/** Every way a case ended differently from what is recorded here, each as one readable line. */
export function findDifferences(name, profile, observed) {
  if (name.startsWith('kill-anywhere-')) {
    return differencesOfRandomRound(observed)
  }
  if (!Object.hasOwn(EXPECTED, name)) {
    return [`no expected outcome is recorded for ${name}`]
  }
  const { library, guarded, ...shared } = EXPECTED[name]
  const expected = { ...FINISHED, ...shared, ...(profile === 'library' ? library : guarded) }
  return Object.entries(expected)
    .filter(([key, value]) => !isDeepStrictEqual(observed[key], value))
    .map(
      ([key, value]) =>
        `${key}: expected ${JSON.stringify(value)}, got ${JSON.stringify(observed[key])}`
    )
}
