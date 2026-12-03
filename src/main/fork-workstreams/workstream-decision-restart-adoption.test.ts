import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AskDb } from '../fork-ask-question-tool/ask-db'
import { AskRegistry } from '../fork-ask-question-tool/ask-registry'
import type { Decision } from '../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import { WorkstreamDecisions } from './workstream-decisions'
import {
  WorkstreamEscalations,
  escalationAskRegistry,
  escalationRequestId
} from './workstream-escalation'

const ORCHESTRATOR = 'claude_orchestrator_1'
const WORKER = 'claude_worker_ui'
const ORCHESTRATOR_PANE = structuredAgentSessionPaneKey(
  structuredAgentSessionTabId(ORCHESTRATOR),
  ORCHESTRATOR
)

function waitingDecision(): Decision {
  return {
    id: 'dec_fallback',
    number: 1,
    question: 'Drop the old API?',
    options: [],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
    state: 'waiting-on-you',
    askId: null,
    batchId: null,
    sentAt: null,
    settlement: null,
    history: [],
    retired: false,
    createdAt: '2026-12-02T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z'
  }
}

function workstream(): Workstream {
  return {
    id: 'ws1',
    schemaVersion: 1,
    name: 'ACME-412 checkout tax',
    slug: 'acme-412',
    ownerHostId: 'local',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'you/acme-412',
    settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: false },
    home: { hostId: 'local', workspaceKey: 'folder:home1', folderPath: '/tmp/home' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: ORCHESTRATOR,
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run1',
    members: [],
    todos: [],
    activity: [],
    liaison: null,
    decisions: [waitingDecision()],
    rules: []
  }
}

describe('startup repair beside restored escalations', () => {
  let db: AskDb
  let store: Workstream

  beforeEach(() => {
    db = new AskDb(':memory:')
    store = workstream()
  })

  afterEach(() => {
    db.close()
  })

  it('keeps a restored worker escalation on the orchestrator pane pending while a fallback decision is repaired', async () => {
    const beforeRestart = new AskRegistry(db)
    const { askId: escalationAskId } = await beforeRestart.register(
      { questions: [{ id: 'answer', type: 'text', question: 'tax-ui wants decimal.js' }] },
      { paneKey: ORCHESTRATOR_PANE, worktreeId: 'folder:home1' },
      { requestId: escalationRequestId('ws1', WORKER, 'req-1') }
    )

    const registry = new AskRegistry(db)
    const adapter = escalationAskRegistry(() => registry)
    const pending = db
      .listPending()
      .map((row) => ({ askId: row.ask_id, requestId: row.request_id }))
    const escalations = new WorkstreamEscalations({
      workstreams: {
        get: () => ({ workstream: structuredClone(store) }),
        resolveId: (id) => id ?? 'ws1',
        assertWorkerMember: () => Promise.resolve(undefined),
        appendActivity: () => Promise.resolve()
      },
      registry: adapter,
      signal: () => undefined,
      notify: () => undefined,
      dismissNotice: () => undefined,
      now: () => Date.parse('2026-12-02T10:00:00.000Z')
    })
    const decisions = new WorkstreamDecisions({
      workstreams: {
        get: () => ({ workstream: structuredClone(store) }),
        resolveId: (id) => id ?? 'ws1',
        activeIds: () => Promise.resolve([store.id]),
        mutate: (_id, change) => {
          const draft = structuredClone(store)
          change(draft)
          store = draft
          return Promise.resolve(structuredClone(draft))
        }
      },
      registry: adapter,
      signal: () => undefined,
      notify: () => undefined,
      dismissNotice: () => undefined,
      canMove: () => true,
      paneKeyFor: () => ORCHESTRATOR_PANE,
      roleOf: () => 'user',
      now: () => Date.parse('2026-12-02T10:00:00.000Z'),
      setTimer: () => () => undefined
    })

    escalations.start(pending)
    await decisions.start([])

    const repaired = store.decisions?.[0]
    expect(repaired?.askId).not.toBeNull()
    expect(db.getAsk(repaired?.askId ?? '')).toMatchObject({
      status: 'registered',
      pane_key: ORCHESTRATOR_PANE
    })
    expect(db.getAsk(escalationAskId)?.status).toBe('registered')
    expect(escalations.openWorkerSessionIds('ws1')).toEqual([WORKER])

    escalations.stop()
    decisions.stop()
  })
})
