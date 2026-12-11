import type { AskAnswers, AskStatus } from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import type {
  AskRegistryEvent,
  AskSpec
} from '../../shared/fork-ask-question-tool/ask-question-schema'
import type {
  Decision,
  LiaisonSignal,
  LiaisonState,
  WorkstreamLiaison
} from '../../shared/fork-workstreams/workstream-decision-types'
import type {
  Workstream,
  WorkstreamDecisionRequestParams
} from '../../shared/fork-workstreams/workstream-types'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import {
  WorkstreamDecisions,
  setWorkstreamDecisions,
  type DecisionNotice,
  type DecisionTarget
} from './workstream-decisions'
import type { EscalationAskRegistry } from './workstream-escalation'
import type { WorkstreamCaller } from './workstream-escalation-port'

export const ORCHESTRATOR = 'claude_orchestrator_1'
export const LIAISON = 'claude_liaison_1'
export const AS_ORCHESTRATOR: WorkstreamCaller = { agentSessionId: ORCHESTRATOR }
export const AS_LIAISON: WorkstreamCaller = { agentSessionId: LIAISON }
export const AS_USER: WorkstreamCaller = { agentSessionId: null }
export const NOW = Date.parse('2026-12-03T10:00:00.000Z')

export const OPTIONS = [
  { id: 'helper', label: 'Write the helper instead' },
  { id: 'allow', label: 'Allow decimal.js' }
]

export function paneKey(sessionId: string): string {
  return structuredAgentSessionPaneKey(structuredAgentSessionTabId(sessionId), sessionId)
}

export function liaisonIn(state: LiaisonState): WorkstreamLiaison {
  return {
    agent: 'claude',
    model: null,
    agentSessionId: LIAISON,
    providerSessionId: null,
    runId: 'run2',
    state,
    restarts: []
  }
}

export function workstream(overrides: Partial<Workstream> = {}): Workstream {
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
    liaison: liaisonIn('running'),
    decisions: [],
    rules: [],
    ...overrides
  }
}

export function seededDecision(number: number, overrides: Partial<Decision> = {}): Decision {
  return {
    id: `dec_seed_${number}`,
    number,
    question: `Seeded question ${number}`,
    options: [],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
    state: 'settled',
    askId: null,
    batchId: null,
    sentAt: null,
    settlement: {
      by: 'user',
      optionId: null,
      text: 'ok',
      precedentId: null,
      reopened: false,
      at: '2026-12-02T00:00:00.000Z'
    },
    history: [],
    retired: false,
    createdAt: '2026-12-02T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    ...overrides
  }
}

export type FakeAsk = {
  askId: string
  requestId: string
  paneKey: string | null
  spec: AskSpec
  status: AskStatus
  answers?: AskAnswers
}

/** Mirrors the registry: events are synchronous and a request id keeps its first row, even once that is over. */
export class FakeAskRegistry implements EscalationAskRegistry {
  readonly asks: FakeAsk[] = []
  readonly answered: { askId: string; answers: AskAnswers }[] = []
  private readonly listeners = new Set<(event: AskRegistryEvent) => void>()

  register: EscalationAskRegistry['register'] = (spec, origin, options) => {
    const existing = this.asks.find((ask) => ask.requestId === options.requestId)
    if (existing) {
      return Promise.resolve({ askId: existing.askId })
    }
    const ask: FakeAsk = {
      askId: `ask_${this.asks.length + 1}`,
      requestId: options.requestId,
      paneKey: origin.paneKey,
      spec,
      status: 'registered'
    }
    this.asks.push(ask)
    return Promise.resolve({ askId: ask.askId })
  }

  answer: EscalationAskRegistry['answer'] = (askId, answers, skipped) => {
    this.answered.push({ askId, answers })
    return { committed: this.finish(askId, skipped.length === 0 ? 'answered' : 'partial', answers) }
  }

  cancel: EscalationAskRegistry['cancel'] = (askId) => ({
    committed: this.finish(askId, 'unavailable')
  })

  onAskChanged: EscalationAskRegistry['onAskChanged'] = (listener) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  touch: EscalationAskRegistry['touch'] = () => undefined

  getAnswer: EscalationAskRegistry['getAnswer'] = (askId) => {
    const ask = this.asks.find((candidate) => candidate.askId === askId)
    return Promise.resolve(ask ? { status: ask.status, answers: ask.answers } : null)
  }

  /** Ends an ask the way a registry does while no listener is attached. */
  finishUnheard(askId: string, status: AskStatus, answers: AskAnswers = {}): void {
    const listeners = [...this.listeners]
    this.listeners.clear()
    this.finish(askId, status, answers)
    for (const listener of listeners) {
      this.listeners.add(listener)
    }
  }

  decline(askId: string): void {
    this.finish(askId, 'declined')
  }

  live(): FakeAsk[] {
    return this.asks.filter((ask) => ask.status === 'registered')
  }

  private finish(askId: string, status: AskStatus, answers: AskAnswers = {}): boolean {
    const ask = this.asks.find((candidate) => candidate.askId === askId)
    if (!ask || ask.status !== 'registered') {
      return false
    }
    ask.status = status
    ask.answers = answers
    const event: AskRegistryEvent = {
      seq: this.asks.length,
      epoch: 'epoch',
      askId,
      paneKey: ask.paneKey,
      status,
      result: { answers, skipped: [], summary: '' }
    }
    for (const listener of this.listeners) {
      listener(event)
    }
    return true
  }
}

export async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

export type DecisionTestEnv = {
  store: Workstream
  registry: FakeAskRegistry
  decisions: WorkstreamDecisions
  signals: { target: DecisionTarget; signal: LiaisonSignal }[]
  notices: DecisionNotice[]
  dismissed: string[]
  timers: { fn: () => void; ms: number; cancelled: boolean }[]
  canMove: boolean
  failMutations: number
  mutationGate: Promise<void> | null
  fireTimers(): void
  byId(id: string): Decision
  request(
    question?: string,
    extra?: Pick<WorkstreamDecisionRequestParams, 'floor' | 'floorDetails'>
  ): Promise<Decision>
  userAnswered(question?: string): Promise<Decision>
  teardown(): void
}

export async function createDecisionTestEnv(): Promise<DecisionTestEnv> {
  const registry = new FakeAskRegistry()
  const signals: { target: DecisionTarget; signal: LiaisonSignal }[] = []
  const notices: DecisionNotice[] = []
  const dismissed: string[] = []
  const timers: { fn: () => void; ms: number; cancelled: boolean }[] = []

  const env: DecisionTestEnv = {
    store: workstream(),
    registry,
    decisions: new WorkstreamDecisions({
      workstreams: {
        get: () => ({ workstream: structuredClone(env.store) }),
        resolveId: (id) => id ?? 'ws1',
        activeIds: () => Promise.resolve([env.store.id]),
        mutate: (_id, change) => {
          const write = (): Promise<Workstream> => {
            if (env.failMutations > 0) {
              env.failMutations -= 1
              return Promise.reject(new Error('disk full'))
            }
            const draft = structuredClone(env.store)
            try {
              change(draft)
            } catch (error) {
              return Promise.reject(error)
            }
            env.store = draft
            return Promise.resolve(structuredClone(draft))
          }
          return env.mutationGate ? env.mutationGate.then(write) : write()
        }
      },
      registry,
      signal: (_id, target, signal) => signals.push({ target, signal }),
      notify: (notice) => notices.push(notice),
      dismissNotice: (notificationId) => dismissed.push(notificationId),
      canMove: () => env.canMove,
      paneKeyFor: (record, target) =>
        paneKey(
          target === 'liaison'
            ? (record.liaison?.agentSessionId ?? LIAISON)
            : (record.orchestrator.agentSessionId ?? ORCHESTRATOR)
        ),
      roleOf: (_id, caller) =>
        caller.agentSessionId === ORCHESTRATOR
          ? 'orchestrator'
          : caller.agentSessionId === LIAISON
            ? 'liaison'
            : caller.agentSessionId === null
              ? 'user'
              : 'agent',
      now: () => NOW,
      setTimer: (fn, ms) => {
        const timer = { fn, ms, cancelled: false }
        timers.push(timer)
        return () => {
          timer.cancelled = true
        }
      }
    }),
    signals,
    notices,
    dismissed,
    timers,
    canMove: true,
    failMutations: 0,
    mutationGate: null,
    fireTimers() {
      for (const timer of timers.filter((candidate) => !candidate.cancelled)) {
        timer.cancelled = true
        timer.fn()
      }
    },
    byId(id: string): Decision {
      const found = env.store.decisions?.find((decision) => decision.id === id)
      if (!found) {
        throw new Error(`no decision ${id}`)
      }
      return found
    },
    async request(question = 'Add decimal.js?', extra = {}) {
      const { decision } = await env.decisions.request(
        { question, options: OPTIONS, ...extra },
        AS_ORCHESTRATOR
      )
      return decision
    },
    async userAnswered(question = 'Add decimal.js?') {
      const asked = await env.request(question)
      await env.decisions.pass({ decisionId: asked.id }, AS_LIAISON)
      const { decision } = await env.decisions.answer(
        { id: 'ws1', decisionId: asked.id, optionId: 'helper' },
        AS_USER
      )
      return decision
    },
    teardown() {
      env.decisions.stop()
      setWorkstreamDecisions(null)
    }
  }

  await env.decisions.start()
  return env
}
