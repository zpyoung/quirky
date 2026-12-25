import { describeRecoveryState } from './recovery-state.js'

const AT = '2026-12-24T10:00:00.000Z'

function item(id, options = {}) {
  return {
    id,
    version: 'v1',
    cause: 'launch_pending',
    subject: { kind: 'stage-launch', id: 'build' },
    attempt: 1,
    since: AT,
    uncertainty: 'none',
    nextWake: { kind: 'scheduled', at: '2026-12-24T10:01:00.000Z' },
    scope: { workspaceIds: ['folder:notes'], held: true },
    retryPolicy: 'same-operation',
    tries: null,
    evidence: [{ kind: 'operation', id: 'op-1', state: 'available' }],
    decisionId: null,
    blocked: { retry: 'needs-proof' },
    ...options
  }
}

const NOTHING_WAITING = {
  owner: { engine: 'quirky.pipelines', projectKey: 'project:service', runId: 'run-1' },
  workHostId: 'local',
  status: 'running',
  revision: 4,
  asOf: AT,
  taskProgress: {
    stageId: 'build',
    status: 'running',
    attempt: 1,
    round: 1,
    savedAt: AT,
    revision: 4
  },
  fileRecovery: { state: 'not-recorded', commits: [] },
  conversation: { state: 'unconfirmed', sessionId: null },
  requiredChildren: { state: 'not-tracked' },
  counters: {
    blockedSince: { state: 'counted', value: null },
    orphanedChildren: { state: 'not-tracked' },
    unknownEffects: { state: 'counted', value: 0 },
    duplicateSignals: { state: 'unknown' }
  },
  items: []
}

export const RECOVERY_STATE_DRAFTS = {
  nothingWaiting: NOTHING_WAITING,
  waiting: {
    ...NOTHING_WAITING,
    items: [
      item('launch'),
      item('check', {
        cause: 'check_running',
        subject: { kind: 'stage-check', id: 'build' },
        nextWake: { kind: 'none' },
        retryPolicy: 'person',
        blocked: { reconcile: 'in-progress', cancel: 'use-runs-stop', retry: 'in-progress' }
      }),
      item('remote', { blocked: { cancel: 'owner-computer-only', retry: 'person-only' } }),
      // Kinds the contract reserves for engines that don't report them yet.
      item('wait', {
        cause: 'check_wait_paused',
        subject: { kind: 'check-wait', id: 'wait-1' },
        nextWake: { kind: 'unknown' },
        text: 'A check is waiting for its provider.',
        blocked: { reconcile: 'not-offered', cancel: 'not-offered', retry: 'not-offered' }
      }),
      item('handoff', {
        cause: 'handoff_unread',
        subject: { kind: 'handoff', id: 'handoff-1' },
        blocked: { reconcile: 'read-only', cancel: 'read-only', retry: 'read-only' }
      })
    ]
  }
}

const refused = (reason) => ({ ok: false, reason })

function command(name, itemId, action, expected, version = 'v1') {
  return { name, command: { itemId, version, action }, expected }
}

export const RECOVERY_JUDGEMENT_FIXTURES = [
  command('allows an offered action', 'launch', 'reconcile', { ok: true }),
  command('refuses an item that is gone', 'gone', 'reconcile', refused('stale-occurrence')),
  command('refuses an item that changed', 'launch', 'reconcile', refused('stale-revision'), 'v0'),
  command('refuses to repeat unproven work', 'launch', 'retry', refused('unsupported-capability')),
  command('refuses work already under way', 'check', 'retry', refused('in-progress')),
  command('allows an action another tool performs', 'check', 'cancel', { ok: true }),
  command('refuses a caller who may not cancel', 'remote', 'cancel', refused('not-permitted')),
  command('refuses a caller who may not retry', 'remote', 'retry', refused('not-permitted')),
  command('refuses a reader', 'handoff', 'reconcile', refused('not-permitted')),
  command('lets a reader inspect', 'handoff', 'inspect', { ok: true }),
  command(
    'refuses what an owner does not offer',
    'wait',
    'reconcile',
    refused('unsupported-capability')
  )
]

export const RECOVERY_STATE_FIXTURES = {
  nothingWaiting: describeRecoveryState(RECOVERY_STATE_DRAFTS.nothingWaiting),
  waiting: describeRecoveryState(RECOVERY_STATE_DRAFTS.waiting)
}
