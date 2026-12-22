import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import type { StructuredAgentSessionState } from '../../../src/shared/structured-agent-session-reducer'
import { mountHook } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'

const mocks = vi.hoisted(() => ({
  sendRequest: vi.fn(),
  promptResponses: vi.fn(() => ({
    groupedDraft: null,
    respondPermission: vi.fn(),
    respondQuestion: vi.fn()
  }))
}))
vi.mock('./use-mobile-structured-agent-state', () => ({
  useMobileStructuredAgentState: () => ({
    state,
    stateRef,
    olderPages: 'idle',
    loadEarlier: vi.fn()
  })
}))
vi.mock('./use-mobile-structured-agent-options', () => ({
  useMobileStructuredAgentOptions: () => ({
    conversationCommands: [],
    invokeStructuredOption: vi.fn(),
    optionSnapshot: [],
    optionSurface: { getSnapshot: () => [], subscribe: () => () => {} },
    pendingOptionId: null,
    setStructuredOption: vi.fn()
  })
}))
vi.mock('./use-mobile-structured-prompt-responses', () => ({
  useMobileStructuredPromptResponses: mocks.promptResponses
}))

import { useMobileStructuredAgentSession } from './use-mobile-structured-agent-session'

const PENDING = {
  state: 'pending',
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: null
} as const

const pendingApproval = (): AgentJournalRenderItem => ({
  itemId: 'approval-1',
  revision: 4,
  sequence: 2,
  observedAt: 2,
  body: {
    kind: 'approval',
    title: 'Allow Bash?',
    detail: null,
    options: [{ id: 'allow', label: 'Allow' }],
    resolution: PENDING
  }
})

const runningTurn = (): AgentJournalRenderItem => ({
  itemId: 'turn-status',
  revision: 1,
  sequence: 1,
  observedAt: 1,
  body: {
    kind: 'status',
    text: 'Waiting',
    turnLifecycle: { turnId: 'turn-1', state: 'running' }
  }
})

const pendingQuestion = (): AgentJournalRenderItem => ({
  itemId: 'question-1',
  revision: 7,
  sequence: 2,
  observedAt: 2,
  body: {
    kind: 'question',
    question: 'Pick a destination',
    options: [{ id: 'local', label: 'Local' }],
    resolution: PENDING
  }
})

let state: StructuredAgentSessionState
const stateRef = {
  get current(): StructuredAgentSessionState {
    return state
  }
}
const client = rpcTestClient(() =>
  rpcOk({
    ok: true,
    replayed: false,
    fence: 3,
    cursor: { epoch: 'epoch-1', sequence: 3 },
    value: { turnId: 'turn-1', cancelled: true }
  })
)

function mount({ promptCancel = true, questionAnswers = false } = {}) {
  return mountHook(useMobileStructuredAgentSession, {
    client,
    sessionId: 'session-1',
    sourceIdentity: 'host-a\0workspace-a',
    enabled: true,
    connected: true,
    agent: 'codex',
    hostSupport: {
      promptCancel,
      questionAnswers,
      queuedMessages: false,
      queuedCommands: false,
      statusFeed: false,
      quietRepeatedStop: false,
      sendOptions: false,
      conversationStop: false,
      permissionModes: false,
      itemDetail: false,
      phoneAttachments: false
    },
    onSendError: vi.fn()
  })
}

function cancelParams() {
  return client.sendRequest.mock.calls.find(([method]) => method === 'agentSession.cancel')?.[1]
}

function expectCancel(params: Record<string, unknown>) {
  expect(client.sendRequest).toHaveBeenCalledWith(
    'agentSession.cancel',
    expect.objectContaining(params),
    expect.any(Object)
  )
}

const APPROVAL_PROMPT = { itemId: 'approval-1', expectedRevision: 4 }

describe('mobile structured prompt cancellation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state = {
      epoch: 'epoch-1',
      cursor: { epoch: 'epoch-1', sequence: 2 },
      fence: 3,
      items: [runningTurn(), pendingApproval()],
      submissions: [],
      retainedOwnItemLimit: 1024,
      retainedItemCap: 8192,
      hasOlder: false,
      status: 'ready'
    }
  })

  it('hands question answering the host answers capability', () => {
    mount({ promptCancel: false, questionAnswers: true })
    expect(mocks.promptResponses).toHaveBeenLastCalledWith(
      expect.objectContaining({ questionAnswersSupported: true })
    )
  })

  it('sends the clicked prompt identity on capable hosts', async () => {
    const hook = mount()
    await act(async () => {
      expect(await hook.current.cancelPrompt()).toBe(true)
    })
    expectCancel({ turnId: 'turn-1', prompt: APPROVAL_PROMPT })
  })

  it('downgrades to turn-only cancellation on an old host', async () => {
    const hook = mount({ promptCancel: false })
    await act(async () => {
      expect(await hook.current.cancelPrompt()).toBe(true)
    })
    expect(cancelParams()).toMatchObject({ turnId: 'turn-1' })
    expect(cancelParams()).not.toHaveProperty('prompt')
  })

  it('cancels a question card with its item identity', async () => {
    state = { ...state, items: [runningTurn(), pendingQuestion()] }
    const hook = mount()
    const prompt = { itemId: 'question-1', expectedRevision: 7 }
    await act(async () => {
      expect(await hook.current.cancelPrompt(prompt)).toBe(true)
    })
    expectCancel({ turnId: 'turn-1', prompt })
  })

  it("stops the host's running turn when its record is not loaded", async () => {
    state = {
      ...state,
      hasOlder: true,
      items: [pendingApproval()],
      latestTurn: {
        itemId: 'turn-status',
        observedAt: 1,
        turn: { turnId: 'turn-1', state: 'running', startedAt: 1 }
      }
    }
    const hook = mount()
    expect(hook.current.isWorking).toBe(true)
    await act(async () => {
      expect(await hook.current.cancelPrompt()).toBe(true)
    })
    expectCancel({ turnId: 'turn-1', prompt: APPROVAL_PROMPT })
  })

  it('reads a turn the host ended as ended, though its running row is still loaded', () => {
    state = {
      ...state,
      latestTurn: {
        itemId: 'turn-status',
        observedAt: 1,
        turn: { turnId: 'turn-1', state: 'completed', startedAt: 1, completedAt: 2 }
      }
    }
    expect(mount().current.turnId).toBeNull()
  })

  it("reads Working from the host's answer, and from its rows only when an older host gives none", () => {
    // A turn row an agent that has since ended left running: the host says it is not working.
    state = { ...state, items: [runningTurn()], working: false }
    const answered = mount()
    expect(answered.current.isWorking).toBe(false)
    answered.unmount()
    const { working: _answered, ...olderHost } = state
    state = olderHost
    expect(mount().current.isWorking).toBe(true)
  })

  it('uses the rendered prompt identity when the journal changes before tap', async () => {
    const hook = mount()
    state = {
      ...state,
      items: [runningTurn(), { ...pendingApproval(), itemId: 'approval-new', revision: 9 }]
    }
    // The hook API accepts the identity captured by the card; the state is intentionally newer.
    await act(async () => {
      expect(await hook.current.cancelPrompt(APPROVAL_PROMPT)).toBe(true)
    })
    expectCancel({ prompt: APPROVAL_PROMPT })
  })

  it("names the host's running turn for a plain Stop when its record is not loaded", async () => {
    state = {
      ...state,
      hasOlder: true,
      items: [],
      latestTurn: {
        itemId: 'turn-status',
        observedAt: 1,
        turn: { turnId: 'turn-1', state: 'running' }
      }
    }
    const hook = mount()
    expect(hook.current.turnId).toBe('turn-1')
    await act(async () => {
      hook.current.cancel()
    })
    expect(cancelParams()).toBeDefined()
    expect(cancelParams()).toMatchObject({ turnId: 'turn-1' })
    expect(cancelParams()).not.toHaveProperty('prompt')
  })
})
