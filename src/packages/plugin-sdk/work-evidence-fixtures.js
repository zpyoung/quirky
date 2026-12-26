export const WORK_EVIDENCE_START = Date.parse('2026-08-01T10:00:00.000Z')

const MINUTE = 60_000
const CHECKS = ['check:unit', 'check:lint']
const at = (minutes) => WORK_EVIDENCE_START + minutes * MINUTE
const input = (id) => ({ kind: 'git-worktree', id })
const TREE = 'a'.repeat(40)

export function workClaim(id, minutes, status = 'passed', tree = TREE) {
  return {
    id,
    at: at(minutes),
    input: input(tree),
    requirementRevision: 'revision-1',
    standings: CHECKS.map((check) => ({
      check,
      status,
      reason: status === 'passed' ? null : 'as_reported'
    })),
    updates: []
  }
}

export function workTrace(attempt, micros) {
  return {
    state: 'recorded',
    collection: 'collection-1',
    run: `run-${attempt}`,
    attempt,
    events: 12,
    lost: 0,
    retainUntil: at(14 * 24 * 60),
    spend: {
      requests: 2,
      unpriced: 0,
      prices: [{ currency: 'USD', micros, basis: 'charge', table: null }]
    },
    interventions: 0
  }
}

const attempt = (id, changes = {}) => ({
  id,
  agent: 'pi',
  startedAt: at(0),
  origin: 'new',
  parent: null,
  end: 'stopped',
  configuration: 'configuration-1',
  trace: workTrace(id, 1_000_000),
  spend: { unknown: 'in_trace' },
  ...changes
})

export function workChat(sessionId, { run, ...changes } = {}) {
  const claim = workClaim(`turn:${sessionId}`, 20)
  return {
    version: 1,
    id: `chat:${sessionId}`,
    source: 'chat',
    run: {
      sessionId,
      workspaceId: 'worktree:repo::/work/app',
      workspaceKind: 'git-worktree',
      createdAt: at(0),
      continues: null,
      askedBy: null,
      delegatedBy: null,
      startedFreshFrom: null,
      ...run
    },
    task: null,
    rules: { trajectory: '1', 'trace-policy': '1', 'check-result': '1' },
    configurations: [
      {
        id: 'configuration-1',
        harness: 'pi-bolt',
        version: '1.7.2',
        engineVersion: '0.87.1',
        platform: 'darwin-arm64',
        modules: ['quirky.checks']
      }
    ],
    attempts: [attempt(`${sessionId}-1`)],
    claims: { count: 1, first: claim, newest: claim },
    corrections: [],
    interventions: { unknown: 'in_trace' },
    elapsedMs: { unknown: 'not_measured' },
    pullRequests: [],
    ...changes
  }
}

export function workBenchmarkTry(id, startedAt, verdict, micros) {
  const isOver = verdict !== 'interrupted'
  const claim = isOver
    ? { ...workClaim(`${id}:final`, 0, verdict), at: startedAt + 10 * MINUTE }
    : null
  return workChat(id, {
    id: `benchmark:${id}`,
    source: 'benchmark',
    run: {
      sessionId: null,
      workspaceId: null,
      workspaceKind: null,
      createdAt: startedAt
    },
    task: { set: 'pi-bolt-tasks@1', arm: 'pi-bolt', id: 'fix-retry', repetition: 1 },
    attempts: [
      attempt(id, {
        startedAt,
        end: isOver ? 'completed' : 'interrupted',
        trace: { state: 'off' },
        spend: {
          requests: 1,
          unpriced: 0,
          prices: [{ currency: 'USD', micros, basis: 'charge', table: null }]
        }
      })
    ],
    claims: { count: isOver ? 1 : 0, first: claim, newest: claim },
    interventions: 0,
    elapsedMs: 10 * MINUTE
  })
}

const none = { count: 0, first: null, newest: null }

export const WORK_EVIDENCE_FIXTURES = {
  standaloneChat: workChat('session-standalone'),
  interruptedAttempt: workChat('session-interrupted', {
    attempts: [
      attempt('session-interrupted-1', {
        end: 'interrupted',
        trace: workTrace('session-interrupted-1', 3_000_000)
      })
    ],
    claims: none
  }),
  replacementAttempt: workChat('session-replacement', { run: { createdAt: at(30) } }),
  replacedConversation: workChat('session-replaced', {
    attempts: [
      attempt('session-replaced-1', { end: 'replaced' }),
      attempt('session-replaced-2', {
        startedAt: at(10),
        origin: 'replacement',
        parent: 'session-replaced-1'
      })
    ]
  }),
  openedPullRequest: workChat('session-pull-request', {
    pullRequests: [
      {
        provider: 'github',
        url: 'https://github.com/shop/app/pull/7',
        checks: [{ commit: 'c'.repeat(40), verdict: 'passed' }]
      }
    ]
  }),
  delegatedSpecialist: workChat('session-specialist', {
    run: { createdAt: at(5), delegatedBy: 'session-standalone' },
    configurations: [],
    attempts: [
      attempt('session-specialist-1', {
        startedAt: at(5),
        configuration: { unknown: 'not_recorded' },
        trace: {
          ...workTrace('session-specialist-1', 500_000),
          events: 0,
          spend: {
            requests: 1,
            unpriced: 0,
            prices: [{ currency: 'USD', micros: 500_000, basis: 'estimate', table: null }]
          },
          interventions: { unknown: 'not_traced' }
        }
      })
    ],
    claims: none
  }),
  freshlyStartedChat: workChat('session-fresh', {
    run: { createdAt: at(30), startedFreshFrom: 'session-interrupted' },
    attempts: [attempt('session-fresh-1', { startedAt: at(30) })],
    claims: {
      count: 1,
      first: workClaim('turn:session-fresh', 50),
      newest: workClaim('turn:session-fresh', 50)
    }
  }),
  retriedBenchmark: [
    workBenchmarkTry('try-1', at(0), 'interrupted', 2_000_000),
    workBenchmarkTry('try-2', at(60), 'passed', 5_000_000)
  ]
}
