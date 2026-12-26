import { AGENT_SESSION_AGENT_DATA_CLIENT_CAPABILITY } from '../../../../shared/agent-session-agent-data'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session-journal-types'
import type {
  AgentSessionHistoryPage,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session-wire'
import {
  AGENT_SESSION_CONVERSATION_STOP_RUNTIME_CAPABILITY,
  AGENT_SESSION_PROMPT_CANCEL_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUESTION_ANSWERS_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY,
  type RuntimeCapability
} from '../../../../shared/protocol-version'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/local-runtime-capabilities'

export const FAKE_HOST_CAPABILITIES: readonly string[] = [
  AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUESTION_ANSWERS_RUNTIME_CAPABILITY,
  AGENT_SESSION_PROMPT_CANCEL_RUNTIME_CAPABILITY,
  AGENT_SESSION_CONVERSATION_STOP_RUNTIME_CAPABILITY,
  AGENT_SESSION_AGENT_DATA_CLIENT_CAPABILITY
]

export function journalRow(
  itemId: string,
  sequence: number,
  body: AgentJournalItemBody,
  extra: Partial<AgentJournalRenderItem> = {}
): AgentJournalRenderItem {
  return { itemId, revision: 1, sequence, observedAt: 1_700_000_000_000 + sequence, body, ...extra }
}

export function userRow(itemId: string, sequence: number, text: string): AgentJournalRenderItem {
  return journalRow(itemId, sequence, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }]
  })
}

export function replyRow(itemId: string, sequence: number, text: string): AgentJournalRenderItem {
  return journalRow(itemId, sequence, {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text }]
  })
}

export function approvalRow(itemId: string, sequence: number): AgentJournalRenderItem {
  return journalRow(itemId, sequence, {
    kind: 'approval',
    title: 'Run the command?',
    detail: 'rm -rf build',
    options: [
      { id: 'allow', label: 'Allow once' },
      { id: 'deny', label: 'Deny' }
    ],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  })
}

export type FakeHostCall = { method: string; params: Record<string, unknown> }

type FakeHostState = {
  items: AgentJournalRenderItem[]
  older: AgentJournalRenderItem[]
  calls: FakeHostCall[]
  emitters: ((event: AgentSessionSubscribeEvent) => void)[]
  /** The newest sequence a frame has carried; a client drops a frame behind it. */
  sequence: number
  page: Partial<AgentSessionHistoryPage>
  /** Answers a method before the defaults; undefined falls through. */
  answer: (method: string, params: Record<string, unknown>) => unknown
}

const state: FakeHostState = {
  items: [],
  older: [],
  calls: [],
  emitters: [],
  sequence: 0,
  page: {},
  answer: () => undefined
}

export function historyPage(
  sessionId: string,
  items: AgentJournalRenderItem[],
  hasOlder: boolean
): AgentSessionHistoryPage {
  const newest = { epoch: 'epoch-1', sequence: items.at(-1)?.sequence ?? 0 }
  return {
    sessionId,
    epoch: 'epoch-1',
    fence: 3,
    direction: 'tail',
    items,
    removedItemIds: [],
    submissions: [],
    window: {
      oldest: items[0] ? { epoch: 'epoch-1', sequence: items[0].sequence } : null,
      newest: items.length ? newest : null,
      nextCursor: newest
    },
    liveCursor: newest,
    hasOlder,
    hasNewer: false,
    ...state.page
  }
}

const OPTIONS = {
  models: [
    {
      id: 'gpt-live',
      label: 'GPT Live',
      isDefault: true,
      defaultEffort: 'medium',
      efforts: [
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' }
      ]
    },
    {
      id: 'gpt-fast',
      label: 'GPT Fast',
      isDefault: false,
      defaultEffort: 'medium',
      efforts: [{ value: 'medium', label: 'Medium' }]
    }
  ],
  current: { model: 'gpt-live', effort: 'medium' }
}

async function call(_target: unknown, method: string, params: unknown): Promise<unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every structured session method takes an object.
  const fields = (params ?? {}) as Record<string, unknown>
  state.calls.push({ method, params: fields })
  const answered = state.answer(method, fields)
  if (answered !== undefined) {
    return answered
  }
  const sessionId = String(fields.sessionId ?? '')
  if (method === 'agentSession.history') {
    if (fields.direction === 'before') {
      const older = state.older
      state.older = []
      return { ok: true, page: historyPage(sessionId, older, false) }
    }
    return { ok: true, page: historyPage(sessionId, state.items, state.older.length > 0) }
  }
  if (method === 'agentSession.options') {
    return OPTIONS
  }
  if (method === 'agentSession.send') {
    return new Promise(() => {})
  }
  return method.startsWith('agentSession.respond') || method === 'agentSession.cancel'
    ? { ok: true, value: {} }
    : null
}

/** The structured session client's calls and streams, answered by this file's state. */
export function fakeStructuredSessionClient() {
  const idle = async () => ({ unsubscribe: () => {} })
  return {
    callStructuredAgentSession: call,
    subscribeStructuredAgentSession: async (
      _target: unknown,
      _params: unknown,
      onEvent: (event: AgentSessionSubscribeEvent) => void
    ) => {
      state.emitters.push(onEvent)
      return {
        unsubscribe: () => {
          state.emitters = state.emitters.filter((emit) => emit !== onEvent)
        }
      }
    },
    subscribeStructuredAgentSessionStatus: idle,
    subscribeStructuredAgentSessionTurnCompletions: idle
  }
}

/** A stand-in preload bridge: every method is callable and awaits to nothing. */
function quietBridge(): unknown {
  const nothing = Promise.resolve(undefined)
  // What a call returns serves both as an awaited answer and as an unsubscribe.
  const answer = new Proxy((): void => {}, {
    get: (_target, property) =>
      property === 'then' || property === 'catch' || property === 'finally'
        ? nothing[property].bind(nothing)
        : property === 'unsubscribe'
          ? () => {}
          : undefined
  })
  const node = (): unknown =>
    new Proxy(() => answer, {
      get: (target, property) =>
        property === 'then' ? undefined : (Reflect.get(target, property) ?? node())
    })
  return node()
}

export const fakeHost = {
  start(input: {
    items?: AgentJournalRenderItem[]
    older?: AgentJournalRenderItem[]
    page?: Partial<AgentSessionHistoryPage>
    answer?: FakeHostState['answer']
    capabilities?: readonly string[]
  }): void {
    state.items = input.items ?? []
    state.older = input.older ?? []
    state.page = input.page ?? {}
    state.answer = input.answer ?? (() => undefined)
    state.calls = []
    state.emitters = []
    state.sequence = state.items.at(-1)?.sequence ?? 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list holds runtime capability ids, some of them client ones no runtime type names.
    setLocalRuntimeCapabilitiesForTests(
      (input.capabilities ?? FAKE_HOST_CAPABILITIES) as readonly RuntimeCapability[]
    )
    Object.defineProperty(window, 'api', { value: quietBridge(), configurable: true })
  },
  calls: (method: string): Record<string, unknown>[] =>
    state.calls.filter((entry) => entry.method === method).map((entry) => entry.params),
  answer: (answer: FakeHostState['answer']): void => {
    state.answer = answer
  },
  subscribed: (): boolean => state.emitters.length > 0,
  emit(event: AgentSessionSubscribeEvent): void {
    state.emitters.forEach((emit) => emit(event))
  },
  batch(
    items: AgentJournalRenderItem[],
    extra: Partial<Extract<AgentSessionSubscribeEvent, { type: 'batch' }>> = {}
  ): void {
    state.sequence = items.reduce((max, item) => Math.max(max, item.sequence), state.sequence)
    fakeHost.emit({
      type: 'batch',
      sessionId: 'session',
      fence: 3,
      batch: {
        cursor: { epoch: 'epoch-1', sequence: state.sequence },
        items,
        removedItemIds: [],
        submissions: []
      },
      ...extra
    })
  }
}
