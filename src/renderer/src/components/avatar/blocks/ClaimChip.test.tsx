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

function reply(
  text: string,
  turnId: string | null,
  avatar: AvatarFeed | null = feed,
  streaming = false
) {
  return (
    <TooltipProvider>
      <AvatarChatContext.Provider value={avatar}>
        <ChatTurnEnvContext.Provider value={env}>
          <Prose text={text} streaming={streaming} turnId={turnId} />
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

  it('keeps the reported week URL clean when GFM splits the marker at its closing brackets', () => {
    const { container, getByRole } = render(
      reply(
        "Your week page now shows saved opened-to-merged times right away and refreshes them behind, with About the same for small differences: reload http://localhost:5173/?week=2026-12-21.[[relayed:itm_01MAJY40SXSDAB7WMFK37YGQPE]] It's merged, your digest is restarted and the database was backed up first.",
        'turn-a'
      )
    )
    expect(getByRole('link')).toHaveAttribute('href', 'http://localhost:5173/?week=2026-12-21')
    expect(container).not.toHaveTextContent('[[relayed:')
    expect(container).not.toHaveTextContent(']]')
    expect(container).toHaveTextContent("2026-12-21. It's merged")
  })

  it('preserves punctuation that belongs to a URL query', () => {
    const { getByRole } = render(
      reply('Read https://example.com/?q=wow![[relayed:itm_404]]', 'turn-a')
    )
    expect(getByRole('link')).toHaveAttribute('href', 'https://example.com/?q=wow!')
  })

  it('hides an interrupted claim at the end of a completed reply', () => {
    const { container, getByRole } = render(
      reply(
        'reload http://localhost:5173/?week=2026-12-21.[[relayed:itm_01MAJY40SXSDAB7WMFK37YGQPE',
        'turn-a'
      )
    )
    expect(getByRole('link')).toHaveAttribute('href', 'http://localhost:5173/?week=2026-12-21')
    expect(container).not.toHaveTextContent('[[relayed:')
  })

  it.each([
    '✳ Claude Code',
    'Terminal 3',
    'Claude ready',
    '⠋ ~/quirky/workspaces/wrk5-12-debate-and-settle'
  ])(
    'names both reported claims by the agent and job instead of the live title %s',
    async (title) => {
      const item: InboxItem = {
        ...RELAYED_ITEM,
        source: { kind: 'terminal', id: 'term_ddfe2d66-8c0c-4b5b-b215-20ad44f49015' },
        createdAt: Date.now() - 120_000
      }
      const report: AvatarFeed = {
        ...feed,
        state: feed.state ? { ...feed.state, items: [item] } : null
      }
      callRuntimeRpc.mockImplementation((_, method) =>
        method === 'terminal.show'
          ? Promise.resolve({
              terminal: {
                title,
                agentIdentity: 'claude',
                branch: 'zpyoung/wrk5-12-debate-and-settle'
              }
            })
          : Promise.resolve({ check: CHECK })
      )
      const { container } = render(
        reply(
          'Debate and settle now has to settle and is in your running Roundtable: ask your morning-or-evening digest question again, and the answer should open with one choice for today, then what would change it. [[relayed:itm_7]]\n\nIt hasn\'t been tried with live agents. The check that blocks "go collect notes first" answers works from a list of phrases, so an unusual wording could still get through. [[relayed:itm_7]] If one does, send me the answer.',
          'turn-a',
          report
        )
      )
      expect(container).not.toHaveTextContent('term_')
      await waitFor(() => {
        const chips = container.querySelectorAll('[data-avatar-claim="relayed"]')
        expect(chips).toHaveLength(2)
        for (const chip of chips) {
          expect(chip).toHaveTextContent('per Claude · Wrk5 12 debate and settle · 2 minutes ago')
        }
      })
      expect(
        callRuntimeRpc.mock.calls.filter(([, method]) => method === 'terminal.show')
      ).toHaveLength(1)
    }
  )

  it('uses a readable source when the reporting terminal is no longer available', async () => {
    const item: InboxItem = {
      ...RELAYED_ITEM,
      source: { kind: 'terminal', id: 'term_ddfe2d66-8c0c-4b5b-b215-20ad44f49015' }
    }
    callRuntimeRpc.mockRejectedValue(new Error('Terminal not found'))
    const report: AvatarFeed = {
      ...feed,
      state: feed.state ? { ...feed.state, items: [item] } : null
    }
    const { container } = render(
      reply("It hasn't been tried with live agents. [[relayed:itm_7]]", 'turn-a', report)
    )
    await settleReads()
    expect(container.querySelector('[data-avatar-claim="relayed"]')).toHaveTextContent('per Agent')
    expect(container).not.toHaveTextContent('term_')
  })

  it.each(['Claude', 'Claude Code'])(
    'keeps the %s identity without the internal locator in the Roundtable reply',
    (agent) => {
      const { container } = render(
        reply(
          `I've asked the ${agent} at \`term_caf3d88f\` to update your running Roundtable with the quiet time, keeping your chats and notes. It will open a chat to check it shows, and I'll tell you what it reports.`,
          'turn-a'
        )
      )
      expect(container).toHaveTextContent(
        `I've asked the ${agent} to update your running Roundtable`
      )
      expect(container).not.toHaveTextContent('term_')
    }
  )

  it.each(['the agent at', 'the worker in'])(
    'uses the resolved job for %s without splicing in a generic label',
    async (words) => {
      callRuntimeRpc.mockResolvedValue({
        terminal: {
          title: '✳ Claude Code',
          agentIdentity: 'claude',
          branch: 'zpyoung/wrk5-15-where-i-stopped-reading'
        }
      })
      const { container } = render(
        reply(`I've asked ${words} \`term_caf3d88f\` to update your running Roundtable.`, 'turn-a')
      )
      await waitFor(() =>
        expect(container).toHaveTextContent(`${words} Claude · Wrk5 15 where i stopped reading`)
      )
      expect(container).not.toHaveTextContent('term_')
    }
  )

  it('preserves an explicit handle if the host cannot resolve a readable name', async () => {
    callRuntimeRpc.mockRejectedValue(new Error('Terminal not found'))
    const { container } = render(reply('The handle you asked for is `term_caf3d88f`.', 'turn-a'))
    await settleReads()
    expect(container.querySelector('code')).toHaveTextContent('term_caf3d88f')
  })

  it('does not read or cache partial checked IDs while the claim streams', async () => {
    const view = render(reply('Green [[checked:', 'turn-a', feed, true))
    for (const prefix of ['c', 'chk_', 'chk_1']) {
      view.rerender(reply(`Green [[checked:${prefix}`, 'turn-a', feed, true))
      expect(view.container).not.toHaveTextContent('[[checked:')
    }
    await settleReads()
    expect(callRuntimeRpc).not.toHaveBeenCalled()
    view.rerender(reply('Green [[checked:chk_1]]', 'turn-a', feed, true))
    await waitFor(() =>
      expect(view.container.querySelector('[data-avatar-claim="checked"]')).not.toBeNull()
    )
    expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
  })

  it('leaves terminal locators in ordinary chats and fenced instructions intact', () => {
    const outside = render(reply('Claude at `term_caf3d88f`', 'turn-a', null))
    expect(outside.container).toHaveTextContent('term_caf3d88f')
    outside.unmount()
    const code = render(reply('```text\nterm_caf3d88f\n```', 'turn-a'))
    expect(code.container.querySelector('code')).toHaveTextContent('term_caf3d88f')
  })

  it('drops a relayed marker whose id is neither an inbox item nor a log entry', () => {
    const { container } = render(reply('tax-e2e says it is done [[relayed:itm_404]]', 'turn-a'))
    expect(container.querySelector('[data-avatar-claim]')).toBeNull()
    expect(container).not.toHaveTextContent('[[')
    expect(container).toHaveTextContent('tax-e2e says it is done')
  })
})
