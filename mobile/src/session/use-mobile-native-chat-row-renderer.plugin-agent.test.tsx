import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionFailureFact } from '../../../src/shared/agent-session-failure'
import { agentJournalSubmissionKey } from '../../../src/shared/agent-session-journal-item-key'
import type { NativeChatTurnJournal } from '../../../src/shared/native-chat-turn-membership'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { pluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import { forgetMobileHostAgents, publishMobileHostAgentRows } from './mobile-host-agent-directory'
import { pluginAgentRow } from './mobile-plugin-agent.test-fixture'
import { useMobileNativeChatRowRenderer } from './use-mobile-native-chat-row-renderer'
import { MobileHostIdContext } from './use-mobile-plugin-agent'

const AGENT = pluginAgentId('acme/pi-bolt', 'pi-bolt')

vi.mock('./MobileNativeChatMessage', () => ({ MobileNativeChatMessage: 'MessageRow' }))

const startFailed: AgentSessionFailureFact = {
  kind: 'startFailed',
  refusal: { code: 'agent_session_identity_required', details: { reason: 'recordMissing' } }
}

const journal: NativeChatTurnJournal = {
  items: [],
  submissions: [
    {
      clientMessageId: 'lost',
      fence: 1,
      payloadFingerprint: 'lost',
      dispatchState: 'rejected',
      providerItemId: null,
      reason: null,
      rejection: startFailed,
      submittedAt: 1,
      resolvedAt: 2
    }
  ]
}

const message: NativeChatMessage = {
  id: agentJournalSubmissionKey('lost'),
  role: 'user',
  blocks: [],
  timestamp: 1,
  source: 'transcript',
  unsent: true
}

const args: Parameters<typeof useMobileNativeChatRowRenderer>[0] = {
  rowKeyOf: (row) => row.id,
  runOwners: new Map(),
  taskListPredecessors: new Map(),
  fontScale: 1,
  structuredActivityUi: true,
  turns: Object.assign(Object.create(null), { resolveRow: () => ({}) }),
  turnJournal: journal,
  agent: AGENT,
  receipts: null,
  actionablePromptIds: undefined
}

function Row() {
  return useMobileNativeChatRowRenderer(args)({ item: message, index: 0 })
}

let renderer: ReactTestRenderer | null = null

const notice = () =>
  renderer!.root.find((node) => String(node.type) === 'MessageRow').props.unsentNotice

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  forgetMobileHostAgents()
})

describe("a plugin chat's not-sent line", () => {
  it('takes the name its host gives the agent while the row is drawn', () => {
    act(() => {
      renderer = create(
        createElement(MobileHostIdContext.Provider, { value: 'host-1' }, createElement(Row))
      )
    })
    expect(notice()).toContain('pi-bolt couldn')

    act(() =>
      publishMobileHostAgentRows('host-1', [pluginAgentRow(AGENT, { displayName: 'Pi-Bolt' })])
    )
    expect(notice()).toContain('Pi-Bolt couldn')
  })
})
