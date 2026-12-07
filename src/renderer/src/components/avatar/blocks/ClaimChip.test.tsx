// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'

import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AvatarCheck, InboxItem } from '../../../../../shared/avatar/avatar-types'

const callRuntimeRpc = vi.fn()
vi.mock('@/runtime/runtime-rpc-client', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpc(...args)
}))

import { TooltipProvider } from '@/components/ui/tooltip'
import { ChatTurnEnvContext, type ChatTurnEnv } from '../../chat/turn/chat-turn-env'
import { Prose } from '../../chat/turn/Prose'
import type { AvatarFeed } from './avatar-block-feed'
import { AvatarChatContext } from './avatar-chat-context'
import { resetClaimChipReads } from './ClaimChip'

const env: ChatTurnEnv = {
  sessionId: 'avatar-session',
  target: { kind: 'local' },
  roster: new Map(),
  rewind: undefined,
  answerableAskIds: new Set(),
  respond: vi.fn(),
  cancelAsk: vi.fn(),
  markdown: { assets: undefined, onOpenLink: vi.fn() },
  onOpenPlan: undefined,
  onOpenVisual: undefined,
  onSendComments: undefined,
  worktreeId: 'wt-home',
  hostServesV1ChatMethods: true
}

const CHECK: AvatarCheck = {
  id: 'chk_1',
  sessionId: 'avatar-session',
  turnId: 'turn-a',
  verb: 'review_checks',
  target: null,
  facts: { label: 'PR #418', state: 'green', detail: '12 passed' },
  at: new Date(2026, 11, 4, 9, 40).getTime()
}

const RELAYED_ITEM: InboxItem = {
  id: 'itm_7',
  kind: 'finished',
  source: { kind: 'worker', id: 'tax-e2e' },
  originalText: 'Done with the retry fix',
  floor: null,
  blocked: false,
  informational: true,
  holdKey: 'session:s1:t1',
  directNotice: null,
  hostId: 'local',
  remoteItemId: null,
  summary: null,
  deadlineAt: 0,
  state: 'direct',
  batchId: null,
  settledBy: null,
  createdAt: Date.now() - 25 * 60_000,
  updatedAt: 0
}

const feed: AvatarFeed = {
  state: {
    session: {
      status: 'running',
      downReason: null,
      sessionId: 'avatar-session',
      providerSessionId: null,
      tabId: null,
      homeWorkspaceKey: null,
      engine: 'claude',
      fallbackUntil: null,
      restarts: [],
      turnOriginsByTurnId: {},
      pendingWakes: {},
      updatedAt: 0
    },
    needsYou: 0,
    items: [RELAYED_ITEM]
  },
  rules: null,
  log: [],
  refresh: vi.fn()
}

function reply(text: string, turnId: string | null, avatar: AvatarFeed | null = feed) {
  return (
    <TooltipProvider>
      <AvatarChatContext.Provider value={avatar}>
        <ChatTurnEnvContext.Provider value={env}>
          <Prose text={text} streaming={false} turnId={turnId} />
        </ChatTurnEnvContext.Provider>
      </AvatarChatContext.Provider>
    </TooltipProvider>
  )
}

beforeEach(() => {
  resetClaimChipReads()
  callRuntimeRpc.mockReset()
  callRuntimeRpc.mockResolvedValue({ check: CHECK })
})

afterEach(() => {
  cleanup()
})

// lets the check read and the chip's state update finish before asserting on what didn't render
async function settleReads(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe('ClaimChip', () => {
  it('draws a checked chip whose words come from the check, not the prose', async () => {
    const { container } = render(
      reply('PR #418 is red and blocked [[checked:chk_1]] for now.', 'turn-a')
    )
    await waitFor(() =>
      expect(container.querySelector('[data-avatar-claim="checked"]')).not.toBeNull()
    )
    const chip = container.querySelector('[data-avatar-claim="checked"]')
    expect(chip).toHaveTextContent(/PR #418 · green · checked \d{2}:\d{2}/)
    expect(chip).toHaveAttribute('title', '12 passed')
    expect(container).not.toHaveTextContent('[[checked:chk_1]]')
    expect(callRuntimeRpc).toHaveBeenCalledWith(env.target, 'avatar.checkGet', {
      checkId: 'chk_1'
    })
  })

  it('drops a check recorded in another turn, leaving the prose plain', async () => {
    const { container } = render(reply('Green [[checked:chk_1]] now.', 'turn-b'))
    await settleReads()
    expect(callRuntimeRpc).toHaveBeenCalled()
    expect(container.querySelector('[data-avatar-claim]')).toBeNull()
    expect(container).toHaveTextContent(/^Green now\.$/)
  })

  it('drops an unknown check', async () => {
    callRuntimeRpc.mockResolvedValue({ check: null })
    const { container } = render(reply('Green [[checked:chk_9]]', 'turn-a'))
    await settleReads()
    expect(callRuntimeRpc).toHaveBeenCalled()
    expect(container.querySelector('[data-avatar-claim]')).toBeNull()
    expect(container).not.toHaveTextContent('[[')
    expect(container).toHaveTextContent('Green')
  })

  // toHaveTextContent collapses whitespace, so these read textContent exactly
  it('leaves no space before the period when a marker draws nothing', async () => {
    callRuntimeRpc.mockResolvedValue({ check: null })
    const { container } = render(reply('Staging looks fine [[checked:chk_9]].', 'turn-a'))
    await settleReads()
    expect(container.textContent).toBe('Staging looks fine.')
  })

  it('keeps the period after a chip on the chip line', async () => {
    const { container } = render(reply('Staging looks fine [[checked:chk_1]]. Next', 'turn-a'))
    await waitFor(() =>
      expect(container.querySelector('[data-avatar-claim="checked"]')).not.toBeNull()
    )
    const chip = container.querySelector('[data-avatar-claim="checked"]')!
    expect(chip.parentElement).toHaveClass('whitespace-nowrap')
    expect(chip.parentElement?.textContent?.endsWith('.')).toBe(true)
    expect(container.textContent).toMatch(/^Staging looks fine PR #418.*\. Next$/)
  })

  it('never styles unmarked text as checked, even when it says so', () => {
    const { container } = render(reply('PR #418 is green (checked 09:40).', 'turn-a'))
    expect(container.querySelector('[data-avatar-claim]')).toBeNull()
    expect(callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('keeps markers as text outside the avatar chat and inside code', () => {
    const outside = render(reply('Green [[checked:chk_1]]', 'turn-a', null))
    expect(outside.container.querySelector('[data-avatar-claim]')).toBeNull()
    outside.unmount()
    const code = render(reply('Run `[[checked:chk_1]]` here', 'turn-a'))
    expect(code.container.querySelector('[data-avatar-claim]')).toBeNull()
    expect(callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('ignores raw html posing as a claim placeholder', () => {
    const { container } = render(
      reply(
        '<data data-avatar-claim="x" data-avatar-claim-kind="checked" data-avatar-claim-id="chk_1">[[checked:chk_1]]</data>',
        'turn-a'
      )
    )
    expect(container.querySelector('[data-avatar-claim="checked"]')).toBeNull()
  })

  it('draws a relayed marker from the inbox item it cites', () => {
    const { container } = render(reply('tax-e2e says it is done [[relayed:itm_7]]', 'turn-a'))
    const chip = container.querySelector('[data-avatar-claim="relayed"]')
    expect(chip).toHaveTextContent(/per tax-e2e · 25 minutes ago/)
  })

  it('drops a relayed marker whose id is neither an inbox item nor a log entry', () => {
    const { container } = render(reply('tax-e2e says it is done [[relayed:itm_404]]', 'turn-a'))
    expect(container.querySelector('[data-avatar-claim]')).toBeNull()
    expect(container).not.toHaveTextContent('[[')
    expect(container).toHaveTextContent('tax-e2e says it is done')
  })
})
