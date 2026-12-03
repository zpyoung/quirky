import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AskDb } from '../fork-ask-question-tool/ask-db'
import { AskRegistry } from '../fork-ask-question-tool/ask-registry'
import type { AskRegistryEvent } from '../../shared/fork-ask-question-tool/ask-question-schema'
import type {
  ActivityEntry,
  Workstream,
  WorkstreamDecisionRequestParams
} from '../../shared/fork-workstreams/workstream-types'
import type { Decision } from '../../shared/fork-workstreams/workstream-decision-types'
import type { WorkstreamCaller } from './workstream-escalation-port'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import { workstreamError } from './workstream-escalation-port'
import {
  WorkstreamEscalations,
  escalationAskRegistry,
  escalationRequestId,
  type EscalationNotice
} from './workstream-escalation'
import type { WorkstreamSignal } from './workstream-supervisor'

const ORCHESTRATOR = 'claude_orchestrator_1'
const WORKER = 'claude_worker_ui'

function record(liaison: 'running' | 'stopped' | null = null): Workstream {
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
    settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: liaison !== null },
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
    liaison:
      liaison === null
        ? null
        : {
            agent: 'claude',
            model: null,
            agentSessionId: 'claude_liaison_1',
            providerSessionId: null,
            runId: 'run2',
            state: liaison,
            restarts: []
          }
  }
}

function filedDecision(): Decision {
  return {
    id: 'dec_filed',
    number: 1,
    question: 'tax-ui wants to add decimal.js',
    options: [],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'worker-escalation', workerSessionId: WORKER, requestId: null },
    state: 'awaiting-liaison',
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

const OPTIONS = [
  { id: 'helper', label: 'Write the helper instead' },
  { id: 'allow', label: 'Allow decimal.js', description: 'Adds a production dependency' }
]

async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('WorkstreamEscalations', () => {
  let db: AskDb
  let registry: AskRegistry
  let escalations: WorkstreamEscalations
  let activity: ActivityEntry[]
  let signals: { workstreamId: string; signal: WorkstreamSignal }[]
  let notices: EscalationNotice[]
  let dismissed: string[]
  let events: AskRegistryEvent[]
  let members: Set<string>
  let liaison: 'running' | 'stopped' | null
  let decisionRequests: { params: WorkstreamDecisionRequestParams; caller: WorkstreamCaller }[]
  let withdrawnWorkers: string[]
  let ledger: Decision[]
  let holdDecisionFiling: Promise<void>

  beforeEach(() => {
    db = new AskDb(':memory:')
    registry = new AskRegistry(db)
    activity = []
    signals = []
    notices = []
    dismissed = []
    events = []
    members = new Set([WORKER])
    liaison = null
    decisionRequests = []
    withdrawnWorkers = []
    ledger = []
    holdDecisionFiling = Promise.resolve()
    registry.onAskChanged((event) => events.push(event))
    escalations = new WorkstreamEscalations({
      workstreams: {
        get: () => ({ workstream: { ...record(liaison), decisions: ledger } }),
        resolveId: (id) => id ?? 'ws1',
        assertWorkerMember: (_id, workerSessionId) =>
          members.has(workerSessionId)
            ? Promise.resolve(undefined)
            : Promise.reject(
                workstreamError('worker_not_member', 'That worker is not in this workstream.')
              ),
        appendActivity: (_id, entry) => {
          activity.push(entry)
          return Promise.resolve()
        }
      },
      registry: escalationAskRegistry(() => registry),
      signal: (workstreamId, signal) => signals.push({ workstreamId, signal }),
      notify: (notice) => notices.push(notice),
      dismissNotice: (askId) => dismissed.push(askId),
      now: () => Date.parse('2026-12-02T10:00:00.000Z'),
      decisions: {
        request: (params, caller) => {
          decisionRequests.push({ params, caller })
          return holdDecisionFiling.then(() => ({ decision: filedDecision() }))
        },
        withdrawForWorker: (workerSessionId) => {
          withdrawnWorkers.push(workerSessionId)
          return Promise.resolve()
        }
      }
    })
    escalations.start()
  })

  afterEach(() => {
    escalations.stop()
    db.close()
  })

  async function escalate(requestId?: string): Promise<string> {
    const { escalationId } = await escalations.escalate(
      {
        workerSessionId: WORKER,
        question: 'tax-ui wants to add decimal.js',
        options: OPTIONS,
        ...(requestId ? { requestId } : {})
      },
      { agentSessionId: ORCHESTRATOR }
    )
    return escalationId
  }

  it('registers an ask on the orchestrator chat with the options, and notifies once (SC-4)', async () => {
    const escalationId = await escalate()

    const registered = events.find((event) => event.askId === escalationId)
    expect(registered).toMatchObject({
      status: 'registered',
      paneKey: structuredAgentSessionPaneKey(
        structuredAgentSessionTabId(ORCHESTRATOR),
        ORCHESTRATOR
      ),
      worktreeId: 'folder:home1'
    })
    expect(registered?.spec?.questions[0]).toMatchObject({
      type: 'select',
      question: 'tax-ui wants to add decimal.js',
      options: [
        { value: 'helper', label: 'Write the helper instead' },
        { value: 'allow', label: 'Allow decimal.js', description: 'Adds a production dependency' }
      ]
    })
    expect(notices).toEqual([
      expect.objectContaining({ askId: escalationId, body: 'tax-ui wants to add decimal.js' })
    ])
    expect(activity.map((entry) => entry.kind)).toEqual(['escalated'])
    expect(escalations.openWorkerSessionIds('ws1')).toEqual([WORKER])
  })

  it('files a decision instead of an ask while the liaison is running', async () => {
    liaison = 'running'

    const { escalationId } = await escalations.escalate(
      {
        workerSessionId: WORKER,
        requestId: 'req-7',
        question: 'tax-ui wants to add decimal.js',
        options: OPTIONS,
        floor: 'scope-change'
      },
      { agentSessionId: ORCHESTRATOR }
    )

    expect(escalationId).toBe('dec_filed')
    expect(decisionRequests).toEqual([
      {
        params: {
          id: 'ws1',
          question: 'tax-ui wants to add decimal.js',
          options: OPTIONS,
          workerSessionId: WORKER,
          requestId: 'req-7',
          floor: 'scope-change'
        },
        caller: { agentSessionId: ORCHESTRATOR }
      }
    ])
    expect(events).toEqual([])
    expect(notices).toEqual([])
    expect(escalations.openWorkerSessionIds('ws1')).toEqual([])
  })

  it('returns the open escalation, not a decision, when a retry arrives after the liaison started', async () => {
    const first = await escalate('req-3')
    liaison = 'running'

    const retried = await escalate('req-3')

    expect(retried).toBe(first)
    expect(decisionRequests).toEqual([])
    expect(notices).toHaveLength(1)
  })

  it('joins a retry to the request still being filed, so no ask is published on the other route', async () => {
    liaison = 'running'
    let release = (): void => undefined
    holdDecisionFiling = new Promise<void>((resolve) => {
      release = resolve
    })

    const first = escalate('req-9')
    await settled()
    liaison = null
    const retried = escalate('req-9')
    await settled()

    expect(events).toEqual([])
    expect(notices).toEqual([])
    release()
    expect(await first).toBe('dec_filed')
    expect(await retried).toBe('dec_filed')
    expect(decisionRequests).toHaveLength(1)
    expect(events).toEqual([])
  })

  it('returns the filed decision, not a new ask, when a retry arrives after the liaison stopped', async () => {
    ledger = [
      {
        ...filedDecision(),
        source: { kind: 'worker-escalation', workerSessionId: WORKER, requestId: 'req-4' }
      }
    ]

    const retried = await escalate('req-4')

    expect(retried).toBe('dec_filed')
    expect(events).toEqual([])
    expect(notices).toEqual([])
  })

  it('withdraws the worker decisions in the ledger when the worker resolves its request or ends', () => {
    escalations.workerResolved(WORKER)
    escalations.workerEnded(WORKER)

    expect(withdrawnWorkers).toEqual([WORKER, WORKER])
  })

  it.each(['stopped', null] as const)(
    'registers the escalation ask as before when the liaison is %s',
    async (state) => {
      liaison = state

      const escalationId = await escalate()

      expect(decisionRequests).toEqual([])
      expect(events.find((event) => event.askId === escalationId)).toMatchObject({
        status: 'registered'
      })
      expect(notices).toHaveLength(1)
    }
  )

  it('leaves a decision ask to the decision ledger', async () => {
    const { askId } = await registry.register(
      { questions: [{ id: 'answer', type: 'text', question: 'Drop it?' }] },
      { paneKey: null, worktreeId: null },
      { requestId: 'workstream-decision:ws1:dec_1' }
    )
    escalations.start([{ askId, requestId: 'workstream-decision:ws1:dec_1' }])

    registry.answer(askId, { answer: { value: 'yes', source: 'other' } }, [])
    await settled()

    expect(signals).toEqual([])
    expect(dismissed).toEqual([])
    expect(activity).toEqual([])
  })

  it('refuses a worker that is not a member', async () => {
    members.clear()

    await expect(escalate()).rejects.toMatchObject({ reason: 'worker_not_member' })
    expect(notices).toEqual([])
  })

  it('returns the same escalation for a replayed worker request', async () => {
    const first = await escalate('req-1')
    const second = await escalate('req-1')

    expect(second).toBe(first)
    expect(notices).toHaveLength(1)
  })

  it('settles an answer given through ask.answer with activity and one wake carrying the answer', async () => {
    const escalationId = await escalate()

    registry.answer(
      escalationId,
      { answer: { value: 'helper', label: 'Write the helper instead', source: 'option' } },
      []
    )
    await settled()

    expect(activity.map((entry) => entry.kind)).toEqual(['escalated', 'escalation-settled'])
    expect(signals).toEqual([
      {
        workstreamId: 'ws1',
        signal: expect.objectContaining({
          kind: 'escalation-settled',
          subject: escalationId,
          by: 'user',
          answer: { optionId: 'helper' }
        })
      }
    ])
    expect(dismissed).toEqual([escalationId])
    expect(escalations.openWorkerSessionIds('ws1')).toEqual([])
  })

  it('settles an answer given through escalationAnswer the same way', async () => {
    const escalationId = await escalate()

    await escalations.answer({ escalationId, optionId: 'allow' })
    await settled()

    expect(events.at(-1)).toMatchObject({ askId: escalationId, status: 'answered' })
    expect(signals).toHaveLength(1)
    expect(signals[0].signal).toMatchObject({ by: 'user', answer: { optionId: 'allow' } })
  })

  it('carries a typed answer as text', async () => {
    const escalationId = await escalate()

    await escalations.answer({ escalationId, text: 'Use a local half-even helper' })
    await settled()

    expect(signals[0].signal).toMatchObject({
      by: 'user',
      answer: { text: 'Use a local half-even helper' }
    })
  })

  it('refuses an answer for an escalation that is not open', async () => {
    await expect(
      escalations.answer({ escalationId: 'ask_missing', optionId: 'allow' })
    ).rejects.toMatchObject({
      code: 'not_found'
    })
  })

  it('cancels the ask and wakes with by worker when the worker resolves its own request', async () => {
    const escalationId = await escalate()

    escalations.workerResolved(WORKER)
    await settled()

    expect(events.at(-1)).toMatchObject({ askId: escalationId, status: 'declined' })
    expect(signals).toEqual([
      {
        workstreamId: 'ws1',
        signal: expect.objectContaining({
          kind: 'escalation-settled',
          subject: escalationId,
          by: 'worker'
        })
      }
    ])
    expect(escalations.openWorkerSessionIds('ws1')).toEqual([])
  })

  it('does not outlive its worker session', async () => {
    const escalationId = await escalate()

    escalations.workerEnded(WORKER)
    await settled()

    expect(events.at(-1)).toMatchObject({ askId: escalationId, status: 'declined' })
    expect(escalations.openWorkerSessionIds('ws1')).toEqual([])
  })

  it('knows the worker request id of an escalation left pending across a restart', async () => {
    const requestId = escalationRequestId('ws1', WORKER, 'req:9')
    const { askId } = await registry.register(
      { questions: [{ id: 'answer', type: 'text', question: 'Still there?' }] },
      { paneKey: null, worktreeId: null },
      { requestId }
    )
    escalations.start([{ askId, requestId }])

    expect(await escalate('req:9')).toBe(askId)
    expect(notices).toEqual([])
  })

  it('adopts an escalation left pending across a restart', async () => {
    const requestId = escalationRequestId('ws1', WORKER, 'req-9')
    const { askId } = await registry.register(
      { questions: [{ id: 'answer', type: 'text', question: 'Still there?' }] },
      { paneKey: null, worktreeId: null },
      { requestId }
    )
    escalations.start([{ askId, requestId }])

    registry.answer(askId, { answer: { value: 'yes', source: 'input' } }, [])
    await settled()

    expect(signals.map((entry) => entry.signal.kind)).toEqual(['escalation-settled'])
  })
})
