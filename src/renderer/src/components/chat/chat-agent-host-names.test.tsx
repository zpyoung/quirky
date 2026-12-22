// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  recordHostPluginAgents,
  resetPluginAgentDirectoryForTests
} from '@/lib/plugin-agent-directory'
import type { AgentSessionRegisteredAgent } from '../../../../shared/agent-session-registered-agents'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { StructuredAgentSessionQueuedMessagesController } from '../native-chat/use-structured-agent-session-queued-messages'
import {
  journalRow,
  replyRow,
  userRow
} from '../native-chat/use-structured-agent-session-fake-host.test-support'
import { projectChatTurns } from './chat-turns'
import { QueuedList } from './composer/QueuedList'
import { agentMentionSuggestions } from './composer/SuggestionList'
import { ChatTurnList } from './turn/ChatTurnList'
import { ChatTurnEnvContext, type ChatTurnEnv } from './turn/chat-turn-env'

const AGENT = 'pi-bolt-p0123456789'
const HOSTS: [RuntimeClientTarget, string][] = [
  [{ kind: 'local' }, 'Bolt Here'],
  [{ kind: 'environment', environmentId: 'far' }, 'Bolt There']
]

function env(target: RuntimeClientTarget): ChatTurnEnv {
  return {
    sessionId: 'session',
    target,
    roster: new Map(),
    rewind: undefined,
    answerableAskIds: new Set(),
    respond: async () => null,
    cancelAsk: () => {},
    markdown: { assets: undefined, onOpenLink: () => {} },
    onOpenPlan: undefined,
    onOpenVisual: undefined,
    onSendComments: undefined,
    hostServesV1ChatMethods: false,
    liveAgent: AGENT,
    onReply: () => {}
  }
}

const turns = projectChatTurns(
  [
    userRow('u1', 1, 'go'),
    replyRow('a1', 2, 'claude answer'),
    journalRow('sw', 3, {
      kind: 'switch',
      fromAgent: 'claude',
      toAgent: AGENT,
      fromSegmentId: 'from',
      toSegmentId: 'to',
      resumed: false,
      permission: null,
      handoff: { state: 'pending' },
      origin: 'switch'
    }),
    journalRow('turn-2', 4, {
      kind: 'turn',
      turnId: 't2',
      state: 'running',
      startedBy: 'agent'
    }),
    journalRow('peer', 5, {
      kind: 'open-point',
      openPointId: 'p1',
      peerName: 'fable',
      text: 'disagreed',
      source: 'lead',
      sourceItemId: null,
      state: 'sided-lead',
      resolvedAt: null,
      deliveredToLead: false
    })
  ],
  { sessionAgent: 'claude' }
)

describe('agent names under chat/', () => {
  beforeEach(() => {
    for (const [executionHostId, displayName] of [
      ['local', 'Bolt Here'],
      ['runtime:far', 'Bolt There']
    ] as const) {
      recordHostPluginAgents(executionHostId, [
        // SAFETY: the directory reads the agent and its name.
        { agent: AGENT, displayName } as AgentSessionRegisteredAgent
      ])
    }
  })
  afterEach(() => {
    cleanup()
    resetPluginAgentDirectoryForTests()
    localStorage.clear()
  })

  it.each(HOSTS)('come from the chat’s host in the transcript (%o)', (target, name) => {
    const around = env(target)
    render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <ChatTurnEnvContext.Provider value={around}>
            <ChatTurnList turns={turns} isWorking />
          </ChatTurnEnvContext.Provider>
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )

    const log = screen.getByRole('log')
    expect(log).toHaveTextContent(`Switched Claude → ${name}`)
    expect(log).toHaveTextContent(`${name} continued on its own`)
    expect(log).toHaveTextContent(`you sided with ${name}`)
    const other = name === 'Bolt Here' ? 'Bolt There' : 'Bolt Here'
    expect(log).not.toHaveTextContent(other)
  })

  it.each(HOSTS)('come from the chat’s host in the queue (%o)', (target, name) => {
    const queue: StructuredAgentSessionQueuedMessagesController = {
      cards: [
        { messageId: 'q', position: 1, text: 'later', state: 'waiting', hold: 'turn', agent: AGENT }
      ],
      queueCapable: true,
      clearCapable: true,
      pause: null,
      resume: async () => true,
      clear: async () => true,
      queuePending: null,
      pending: () => null,
      steer: async () => undefined,
      remove: async () => undefined,
      editCapable: false,
      editor: undefined,
      edit: async () => undefined,
      steerFirst: () => false
    }
    render(
      <TooltipProvider>
        <QueuedList queue={queue} working move={{ target, sessionId: 'session', fence: 1 }} />
      </TooltipProvider>
    )

    expect(screen.getByText(name)).toBeInTheDocument()
  })

  it('come from the named host in the @@ list', () => {
    const [row] = agentMentionSuggestions(
      [
        {
          handle: 'bolt',
          kind: 'structured',
          sessionId: 's',
          liveSessionId: 's',
          terminalHandle: null,
          agent: AGENT,
          name: null,
          workspaceId: null
        }
      ],
      'runtime:far'
    )

    expect(JSON.stringify(row)).toContain('Bolt There')
  })
})
