import { beforeEach, describe, expect, it } from 'vitest'
import type { InboxItemInput } from '../../shared/avatar/avatar-types'
import type { AskAnswers, AskStatus } from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { AskRegistryEvent } from '../../shared/fork-ask-question-tool/ask-question-schema'
import {
  DECISION_BATCH_WINDOW_MS,
  type Decision
} from '../../shared/fork-workstreams/workstream-decision-types'
import { workstreamDecisionListResult } from '../../shared/fork-workstreams/workstream-rpc-contract'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { DecisionAvatarPort } from '../fork-workstreams/workstream-decision-asks'
import { WorkstreamDecisions, type DecisionNotice } from '../fork-workstreams/workstream-decisions'
import type { EscalationAskRegistry } from '../fork-workstreams/workstream-escalation'
import type { WorkstreamCaller } from '../fork-workstreams/workstream-escalation-port'

const ORCHESTRATOR = 'claude_orchestrator_1'
const LIAISON = 'claude_liaison_1'
const AS_ORCHESTRATOR: WorkstreamCaller = { agentSessionId: ORCHESTRATOR }
const AS_LIAISON: WorkstreamCaller = { agentSessionId: LIAISON }
const AS_USER: WorkstreamCaller = { agentSessionId: null }
const OPTIONS = [
  { id: 'helper', label: 'Write the helper instead' },
  { id: 'allow', label: 'Allow decimal.js' }
]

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
    settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: true },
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
    liaison: {
      agent: 'claude',
      model: null,
      agentSessionId: LIAISON,
      providerSessionId: null,
      runId: 'run2',
      state: 'running',
      restarts: []
    },
    decisions: [],
    rules: []
  }
}

/** Only what the decision asks touch: registration, answers and their events. */
class FakeAskRegistry implements EscalationAskRegistry {
  private readonly asks = new Map<string, { status: AskStatus; answers?: AskAnswers }>()
  private readonly listeners = new Set<(event: AskRegistryEvent) => void>()

  register: EscalationAskRegistry['register'] = () => {
    const askId = `ask_${this.asks.size + 1}`
    this.asks.set(askId, { status: 'registered' })
    return Promise.resolve({ askId })
  }

  answer: EscalationAskRegistry['answer'] = (askId, answers) => ({
    committed: this.finish(askId, 'answered', answers)
  })

  cancel: EscalationAskRegistry['cancel'] = (askId) => ({
    committed: this.finish(askId, 'unavailable')
  })

  onAskChanged: EscalationAskRegistry['onAskChanged'] = (listener) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  touch: EscalationAskRegistry['touch'] = () => undefined

  getAnswer: EscalationAskRegistry['getAnswer'] = (askId) => {
    const ask = this.asks.get(askId)
    return Promise.resolve(ask ? { status: ask.status, answers: ask.answers } : null)
  }

  private finish(askId: string, status: AskStatus, answers: AskAnswers = {}): boolean {
    const ask = this.asks.get(askId)
    if (!ask || ask.status !== 'registered') {
      return false
    }
    ask.status = status
    ask.answers = answers
    const event: AskRegistryEvent = {
      seq: this.asks.size,
      epoch: 'epoch',
      askId,
      paneKey: null,
      status,
      result: { answers, skipped: [], summary: '' }
    }
    for (const listener of this.listeners) {
      listener(event)
    }
    return true
  }
}

/** Stands in for the host's `AvatarHold`: presence and each offer's answer are set per test. */
class FakeAvatar implements DecisionAvatarPort {
  present = true
  answer: 'held' | 'direct' = 'held'
  readonly offered: InboxItemInput[] = []
  readonly resolved: string[] = []

  isPresent(): boolean {
    return this.present
  }

  offer(input: InboxItemInput): 'held' | 'direct' {
    this.offered.push(input)
    return this.answer
  }

  resolve(holdKey: string): void {
    this.resolved.push(holdKey)
  }
}

describe('a liaison decision passed to you with the avatar on this host', () => {
  let store: Workstream
  let avatar: FakeAvatar
  let notices: DecisionNotice[]
  let timers: { ms: number; cancelled: boolean }[]
  let canMove: boolean

  function build(withAvatar: boolean): WorkstreamDecisions {
    return new WorkstreamDecisions({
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
      registry: new FakeAskRegistry(),
      signal: () => undefined,
      notify: (notice) => notices.push(notice),
      dismissNotice: () => undefined,
      canMove: () => canMove,
      paneKeyFor: (_record, target) => `${target}-pane`,
      roleOf: (_id, caller) =>
        caller.agentSessionId === ORCHESTRATOR
          ? 'orchestrator'
          : caller.agentSessionId === LIAISON
            ? 'liaison'
            : 'user',
      now: () => Date.parse('2026-12-04T10:00:00.000Z'),
      setTimer: (_fn, ms) => {
        const timer = { ms, cancelled: false }
        timers.push(timer)
        return () => {
          timer.cancelled = true
        }
      },
      ...(withAvatar ? { avatar } : {})
    })
  }

  async function passed(
    decisions: WorkstreamDecisions,
    params: { question?: string; workerSessionId?: string } = {}
  ): Promise<Decision> {
    const { decision } = await decisions.request(
      {
        question: params.question ?? 'Add decimal.js?',
        options: OPTIONS,
        ...(params.workerSessionId ? { workerSessionId: params.workerSessionId } : {})
      },
      AS_ORCHESTRATOR
    )
    return (await decisions.pass({ decisionId: decision.id }, AS_LIAISON)).decision
  }

  function liveTimers(): { ms: number }[] {
    return timers.filter((timer) => !timer.cancelled)
  }

  beforeEach(() => {
    store = workstream()
    avatar = new FakeAvatar()
    notices = []
    timers = []
    canMove = true
  })

  it('is offered at once and never joins a liaison batch when the avatar holds it', async () => {
    const decision = await passed(build(true))

    expect(decision.batchId).toBeNull()
    expect(liveTimers()).toEqual([])
    expect(notices).toEqual([])
    expect(avatar.offered).toEqual([
      expect.objectContaining({
        kind: 'workstream-decision',
        holdKey: `wsdec:ws1:${decision.id}`,
        floor: null,
        blocked: false,
        directNotice: {
          channel: 'workstream-decision',
          request: { workstreamId: 'ws1', decisionId: decision.id }
        }
      })
    ])
  })

  it('still lists the held decision to a phone that predates the avatar, in the shape it parses (SC-16)', async () => {
    const decisions = build(true)
    const decision = await passed(decisions)

    const listed = workstreamDecisionListResult.parse(
      decisions.list({ state: 'waiting-on-you' }, AS_USER)
    )

    expect(avatar.offered).toHaveLength(1)
    expect(listed.decisions).toEqual([
      expect.objectContaining({
        id: decision.id,
        question: 'Add decimal.js?',
        state: 'waiting-on-you'
      })
    ])
  })

  it('is blocked when nothing in the workstream can move, or a worker waits on it', async () => {
    const decisions = build(true)
    canMove = false
    await passed(decisions, { question: 'First?' })
    canMove = true
    await passed(decisions, { question: 'Second?', workerSessionId: 'claude_worker_1' })

    expect(avatar.offered.map((input) => input.blocked)).toEqual([true, true])
  })

  it('batches exactly as before with no avatar or no live lease', async () => {
    avatar.present = false
    const leaseDown = await passed(build(true))
    const noAvatar = await passed(build(false), { question: 'Another?' })

    expect(avatar.offered).toEqual([])
    expect(leaseDown.batchId).not.toBeNull()
    expect(noAvatar.batchId).not.toBeNull()
    expect(liveTimers().map((timer) => timer.ms)).toEqual([
      DECISION_BATCH_WINDOW_MS,
      DECISION_BATCH_WINDOW_MS
    ])
    expect(notices).toEqual([])
  })

  it('is sent to you at once, outside any liaison window, when the hold delivers it directly', async () => {
    avatar.answer = 'direct'
    const decisions = build(true)
    const decision = await passed(decisions)

    const sent = store.decisions?.find((candidate) => candidate.id === decision.id)
    expect(sent?.sentAt).not.toBeNull()
    expect(liveTimers()).toEqual([])
    expect(notices).toEqual([
      expect.objectContaining({ notificationId: `workstream-decisions:ws1:${sent?.batchId}` })
    ])
  })

  it('sends a batch already open for the workstream first, then itself, on direct delivery', async () => {
    const decisions = build(true)
    avatar.present = false
    const queued = await passed(decisions, { question: 'Queued?' })
    avatar.present = true
    avatar.answer = 'direct'
    const direct = await passed(decisions, { question: 'Direct?' })

    expect(liveTimers()).toEqual([])
    expect(notices.map((notice) => notice.notificationId)).toEqual([
      `workstream-decisions:ws1:${queued.batchId}`,
      `workstream-decisions:ws1:${store.decisions?.find((d) => d.id === direct.id)?.batchId}`
    ])
  })

  it('resolves its avatar item when you answer it anywhere', async () => {
    const decisions = build(true)
    const decision = await passed(decisions)

    await decisions.answer({ id: 'ws1', decisionId: decision.id, optionId: 'allow' }, AS_USER)

    expect(avatar.resolved).toContain(`wsdec:ws1:${decision.id}`)
  })
})
