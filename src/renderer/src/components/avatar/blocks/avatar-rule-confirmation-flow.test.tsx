// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AvatarRule } from '../../../../../shared/avatar/avatar-types'
import { avatarRule } from '../avatar.test-fixture'
import { InAvatarChat } from '../avatar-test-fixtures'
import { AvatarRuleConfirm } from './AvatarRuleConfirm'
import { AvatarRuleSuggestion } from './AvatarRuleSuggestion'
import { interleaveAvatarFeed } from './avatar-block-feed'
import {
  avatarRuleSuggestionChosenKinds,
  avatarRuleSuggestionDismissals
} from './avatar-rule-suggestion-dismissals'
import type { ChatTurn } from '../../chat/chat-turns'

const mocks = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/runtime-rpc-client', () => ({
  callRuntimeRpc: (...args: unknown[]) => mocks.callRuntimeRpc(...args)
}))
vi.mock('@/store', () => ({
  useAppStore: (selector: (state: { repos: { id: string; displayName: string }[] }) => unknown) =>
    selector({ repos: [{ id: 'digest-service', displayName: 'workday-digest-service' }] })
}))

const evidence = [
  {
    text: 'Start the digest service the normal way, never with HOME= set in front of the command. Tell any agent that will start or restart it. Proposed after reading the pending questions.',
    scope: { kind: 'repo', id: 'digest-service' } as const,
    message: 'Yes to the digest start rule'
  },
  {
    text: "When the agent and I (the avatar) agree on a small detail, go with it and tell the user afterwards. Only ask the user when it changes what they get, costs money or can't be undone.",
    scope: { kind: 'global', id: null } as const,
    message:
      "Take your picks on all of those, the heading too. And from now on, when you and the agent agree on a small detail like that, go with it and tell me afterwards. Only ask me when it changes what I get, costs money or can't be undone."
  }
]

function userTurn(key: string, at: number, message: string): ChatTurn {
  return {
    key,
    at,
    startedAt: at,
    user: {
      itemId: key,
      revision: 1,
      sequence: 1,
      observedAt: at,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: message }]
      }
    },
    blocks: [],
    end: null,
    agent: 'claude',
    beforeSwitch: false,
    switched: false,
    laterTurns: 0,
    recordRunning: false,
    turnId: null
  }
}

function ruleFeed(rule: AvatarRule, turns: ChatTurn[]): React.JSX.Element {
  const placed = interleaveAvatarFeed(
    turns,
    {
      state: null,
      rules: { rules: [rule], workstreamRules: [] },
      log: []
    },
    []
  )
  return (
    <>
      {placed.map((turn) => (
        <div key={turn.key} data-testid={turn.key}>
          {turn.blocks.map((block) => {
            if (block.type === 'avatar-rule-suggestion') {
              return <AvatarRuleSuggestion key={block.rule.id} rule={block.rule} />
            }
            if (block.type === 'avatar-rule-confirm') {
              return <AvatarRuleConfirm key={block.rule.id} rule={block.rule} />
            }
            return null
          })}
        </div>
      ))}
    </>
  )
}

function ruleBlock(rule: AvatarRule, message: string): React.JSX.Element {
  return ruleFeed(rule, [userTurn('yes-to-rule', rule.createdAt + 30 * 60_000, message)])
}

beforeEach(() => {
  avatarRuleSuggestionDismissals.clearForTests()
  avatarRuleSuggestionChosenKinds.clearForTests()
  mocks.callRuntimeRpc.mockReset()
  mocks.callRuntimeRpc.mockResolvedValue({})
})
afterEach(cleanup)

describe('rule confirmation in avatar chat', () => {
  for (const record of evidence) {
    it(`keeps Not now dismissed when the proposal moves to a later turn: ${record.message}`, () => {
      const rule = avatarRule({
        text: record.text,
        scope: record.scope,
        kind: 'judgment',
        action: null,
        coversKinds: ['ask'],
        state: 'proposed',
        createdBy: 'avatar',
        confirmedAt: null
      })
      const refresh = vi.fn()
      const yes = userTurn('yes-to-rule', rule.createdAt + 30 * 60_000, record.message)
      const later = userTurn('later', yes.at + 60_000, evidence[1].message)
      const view = render(<InAvatarChat refresh={refresh}>{ruleFeed(rule, [yes])}</InAvatarChat>)
      expect(screen.getByTestId('yes-to-rule')).toHaveTextContent(record.text)
      fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
      expect(screen.queryByText(record.text)).not.toBeInTheDocument()
      view.rerender(<InAvatarChat refresh={refresh}>{ruleFeed(rule, [yes, later])}</InAvatarChat>)
      expect(screen.getByTestId('later')).toBeEmptyDOMElement()
      expect(screen.queryByRole('button', { name: 'Make it a rule' })).not.toBeInTheDocument()
      expect(screen.queryByText(record.text)).not.toBeInTheDocument()
      expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
      expect(refresh).not.toHaveBeenCalled()
      expect(rule.state).toBe('proposed')
      expect(rule.confirmedAt).toBeNull()
    })

    it(`keeps the confirmation beside the latest message: ${record.message}`, async () => {
      const rule = avatarRule({
        text: record.text,
        scope: record.scope,
        kind: 'judgment',
        action: null,
        coversKinds: ['ask'],
        state: 'proposed',
        createdBy: 'avatar',
        confirmedAt: null
      })
      const refresh = vi.fn()
      const view = render(
        <InAvatarChat refresh={refresh}>{ruleBlock(rule, record.message)}</InAvatarChat>
      )
      expect(screen.getByText(record.text)).toBeInTheDocument()
      expect(screen.getByText('Avatar suggests a rule')).toBeInTheDocument()
      expect(screen.queryByText('Rule saved:')).not.toBeInTheDocument()
      expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Make it a rule' }))
      expect(mocks.callRuntimeRpc).toHaveBeenCalledWith({ kind: 'local' }, 'avatar.ruleConfirm', {
        ruleId: rule.id
      })
      await vi.waitFor(() => expect(refresh).toHaveBeenCalled())
      view.rerender(
        <InAvatarChat refresh={refresh}>
          {ruleBlock(
            { ...rule, state: 'active', confirmedAt: rule.createdAt + 31 * 60_000 },
            record.message
          )}
        </InAvatarChat>
      )
      expect(screen.getByText('Rule saved:')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Make it a rule' })).not.toBeInTheDocument()
    })
  }

  it('keeps a switched-off kind off when the proposal moves to a later turn', () => {
    const record = evidence[1]
    const rule = avatarRule({
      text: record.text,
      scope: record.scope,
      kind: 'judgment',
      action: null,
      coversKinds: ['ask', 'workstream-decision'],
      state: 'proposed',
      createdBy: 'avatar',
      confirmedAt: null
    })
    const refresh = vi.fn()
    const yes = userTurn('yes-to-rule', rule.createdAt + 60_000, record.message)
    // an agent's report wakes the avatar as a new keyed turn before the owner clicks
    const wake = userTurn('agent-wake', yes.at + 60_000, 'Report from the digest agent')
    const view = render(<InAvatarChat refresh={refresh}>{ruleFeed(rule, [yes])}</InAvatarChat>)
    fireEvent.click(screen.getByRole('button', { name: 'Workstream decision' }))
    view.rerender(<InAvatarChat refresh={refresh}>{ruleFeed(rule, [yes, wake])}</InAvatarChat>)
    expect(screen.getByTestId('agent-wake')).toHaveTextContent(record.text)
    expect(screen.getByRole('button', { name: 'Workstream decision' })).toHaveAttribute(
      'aria-pressed',
      'false'
    )
    expect(screen.getByRole('button', { name: 'Question' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Make it a rule' }))
    expect(mocks.callRuntimeRpc).toHaveBeenCalledWith({ kind: 'local' }, 'avatar.ruleConfirm', {
      ruleId: rule.id,
      coversKinds: ['ask']
    })
  })

  it('keeps the proposal visible when confirmation fails', async () => {
    mocks.callRuntimeRpc.mockRejectedValue(new Error('Host unavailable'))
    const record = evidence[0]
    const refresh = vi.fn()
    const rule = avatarRule({
      text: record.text,
      scope: record.scope,
      kind: 'judgment',
      action: null,
      state: 'proposed',
      createdBy: 'avatar',
      confirmedAt: null
    })
    render(<InAvatarChat refresh={refresh}>{ruleBlock(rule, record.message)}</InAvatarChat>)
    fireEvent.click(screen.getByRole('button', { name: 'Make it a rule' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Host unavailable')
    expect(screen.queryByText('Rule saved:')).not.toBeInTheDocument()
    expect(refresh).not.toHaveBeenCalled()
  })
})
