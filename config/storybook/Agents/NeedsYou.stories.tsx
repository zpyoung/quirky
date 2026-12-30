import { useLayoutEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import NeedsYouPanel from '@/components/needs-you/NeedsYouPanel'
import { useAppStore } from '@/store'
import {
  needsYouItemView,
  TERMINAL_APPROVAL_SOURCE_KIND
} from '../../../src/shared/needs-you/needs-you-types'
import { AskUpdatePartialParams } from '../../../src/shared/rpc-contract/ask-params'
import {
  NeedsYouAnswerParams,
  NeedsYouCancelParams
} from '../../../src/shared/rpc-contract/needs-you-params'
import type { NeedsYouHostState } from '@/store/slices/needs-you/needs-you-host-state'
import { storyEnvironment } from '../environment'
import {
  followupAsk,
  installAskRuntime,
  localLedger,
  needsYouFixture,
  rpcSuccess
} from './ask-data'

type Scenario =
  | 'waiting'
  | 'empty'
  | 'recent'
  | 'offline'
  | 'permission'
  | 'permission-clipped'
  | 'recovery'
  | 'draft'
  | 'review'

function Panel({ scenario, hostLabel = 'Build host' }: { scenario: Scenario; hostLabel?: string }) {
  const [ready, setReady] = useState(false)
  useLayoutEffect(() => {
    const now = Date.now()
    const decision = needsYouFixture(now - 60_000, {
      id: 'release',
      kind: 'ask',
      originalText: 'Which release channel should we use?',
      answerOptions: [
        { id: 'canary', label: 'Canary', recommended: true },
        { id: 'stable', label: 'Stable' }
      ]
    })
    const reopened = needsYouFixture(now - 30_000, {
      id: 'reopened',
      kind: 'reopened',
      originalText: 'Confirm the release handoff after restart.'
    })
    const permission = needsYouFixture(now - 60_000, {
      id: 'terminal-permission',
      kind: 'permission',
      originalText: 'Allow the terminal command?',
      source: { kind: TERMINAL_APPROVAL_SOURCE_KIND, id: 'terminal-permission' },
      command: 'pnpm run verify:release',
      ...(scenario === 'permission-clipped'
        ? { commandClipped: true }
        : {
            answerOptions: [
              { id: 'allow', label: 'Allow once', recommended: true },
              { id: 'deny', label: 'Deny' }
            ]
          })
    })
    const review = needsYouFixture(now - 60_000, {
      id: 'retention',
      kind: 'approval',
      floor: 'irreversible',
      originalText: 'Permanently remove the expired demo snapshots?',
      context:
        'No active workspace references these snapshots. Recovery requires restoring the archived export.',
      answerOptions: [
        { id: 'approve', label: 'Remove demo snapshots' },
        { id: 'reject', label: 'Keep snapshots' }
      ]
    })
    const recent = needsYouFixture(now - 60_000, {
      id: 'previous-release',
      kind: 'ask',
      originalText: 'Select a channel for yesterday’s release.',
      source: { kind: 'ask', id: 'previous-release', worktreeId: 'removed-worktree' },
      state: 'resolved',
      resolution: {
        by: 'you',
        surface: 'phone',
        reason: 'answered',
        answerLabel: 'Canary',
        at: now
      }
    })
    const draft = needsYouFixture(now - 30_000, {
      id: followupAsk.askId,
      kind: 'ask',
      originalText: 'Assign an owner for follow-up.'
    })
    const itemsByScenario = {
      waiting: [decision],
      empty: [],
      recent: [],
      offline: [],
      permission: [permission],
      'permission-clipped': [permission],
      recovery: [reopened],
      draft: [draft],
      review: [review]
    }
    const items = itemsByScenario[scenario]
    const host: NeedsYouHostState =
      scenario === 'offline'
        ? {
            hostKey: 'runtime:storybook-host',
            environmentId: 'storybook-host',
            label: hostLabel,
            mode: 'no-contact',
            lastContactAt: null
          }
        : localLedger(items)
    const previous = useAppStore.getState()
    let mustRetry = scenario === 'recovery'
    let history = scenario === 'recent' ? [recent] : []
    const removeItem = (itemId: string): void => {
      useAppStore
        .getState()
        .setNeedsYouHost(localLedger(items.filter((item) => item.id !== itemId)))
    }
    const restore = installAskRuntime(async ({ method, params }) => {
      if (method === 'needsYou.recent') {
        return rpcSuccess({ items: history })
      }
      if (scenario === 'draft') {
        if (method === 'ask.answer') {
          removeItem(draft.id)
          return rpcSuccess({ committed: true })
        }
        if (method === 'ask.cancel') {
          removeItem(draft.id)
          return rpcSuccess(undefined)
        }
        if (method === 'ask.updatePartial') {
          const owner = AskUpdatePartialParams.parse(params).partial.owner
          const text =
            typeof owner === 'object' &&
            owner !== null &&
            'draft' in owner &&
            typeof owner.draft === 'string'
              ? owner.draft
              : ''
          useAppStore.setState({
            globalAsks: [{ ...followupAsk, paneKey: null, partial: { owner: { draft: text } } }]
          })
          return rpcSuccess(undefined)
        }
      }
      if (method === 'needsYou.cancel') {
        removeItem(NeedsYouCancelParams.parse(params).itemId)
        return rpcSuccess(undefined)
      }
      if (method === 'needsYou.answer') {
        const answer = NeedsYouAnswerParams.parse(params)
        const item = 'itemId' in answer ? items.find(({ id }) => id === answer.itemId) : undefined
        if (item === undefined) {
          throw new Error('The story has no such question.')
        }
        if (mustRetry) {
          mustRetry = false
          return {
            id: 'storybook',
            ok: false,
            error: {
              code: 'unavailable',
              message: 'The host could not accept the answer. Try again.'
            }
          }
        }
        const label =
          item.answerOptions?.find(({ id }) => id === answer.optionId)?.label ?? answer.text
        const ended = needsYouItemView({
          ...item,
          state: 'resolved',
          resolution: {
            by: 'you',
            surface: 'desktop',
            reason: 'answered',
            answerLabel: label,
            at: now
          }
        })
        history = [ended, ...history]
        removeItem(item.id)
        return rpcSuccess({ item: ended })
      }
      throw new Error(`Unexpected story RPC: ${method}`)
    })
    useAppStore.setState({
      needsYouHosts: { [host.hostKey]: host },
      ...(scenario === 'draft'
        ? {
            globalAsks: [
              { ...followupAsk, paneKey: null, partial: { owner: { draft: 'Release team' } } }
            ]
          }
        : {})
    })
    setReady(true)
    return () => {
      restore()
      useAppStore.setState({
        needsYouHosts: previous.needsYouHosts,
        ...(scenario === 'draft' ? { globalAsks: previous.globalAsks } : {})
      })
    }
  }, [scenario, hostLabel])
  return ready ? <NeedsYouPanel /> : null
}

const meta = {
  title: 'Agents/Needs You',
  component: NeedsYouPanel,
  decorators: [
    (Story) => (
      <div className="mx-auto h-[32rem] max-w-md overflow-hidden rounded-md border bg-sidebar">
        <Story />
      </div>
    )
  ]
} satisfies Meta<typeof NeedsYouPanel>
export default meta

type Story = StoryObj<typeof meta>

export const Waiting: Story = {
  render: () => <Panel scenario="waiting" />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole('region', { name: 'Waiting on you' })).toBeVisible()
    await expect(canvas.getByRole('tab', { name: /Needs you.*1/ })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Canary' }))
    await expect(canvas.getByRole('status')).toHaveTextContent('Sent “Canary”.')
    await expect(canvas.queryByRole('button', { name: 'Stable' })).not.toBeInTheDocument()
  }
}

export const Empty: Story = {
  render: () => <Panel scenario="empty" />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText('Nothing needs you')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Open Recent' }))
    await expect(await canvas.findByText('Nothing in the last 7 days')).toBeVisible()
  }
}

export const RecentWithOriginFallback: Story = {
  render: () => <Panel scenario="recent" />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('tab', { name: 'Recent' }))
    const removed = await canvas.findByRole('button', {
      name: 'Select a channel for yesterday’s release.'
    })
    await expect(canvas.getByText('Question', { exact: true })).toBeVisible()
    await expect(canvas.queryByText('removed-worktree')).not.toBeInTheDocument()
    await expect(canvas.getByText('Canary')).toBeVisible()
    await expect(canvas.getByText('You · phone')).toBeVisible()
    await userEvent.click(removed)
    await expect(canvas.getByRole('status')).toHaveTextContent(
      'The source is no longer available here.'
    )
  }
}

export const HostUnavailable: Story = {
  render: (_args, { globals }) => (
    <Panel
      scenario="offline"
      hostLabel={storyEnvironment(globals).content === 'unicode' ? 'ビルドホスト' : 'Build host'}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('status')).toHaveTextContent(/No contact with/)
    await expect(canvas.getByText('Nothing needs you')).toBeVisible()
  }
}

export const TerminalPermission: Story = {
  render: () => <Panel scenario="permission" />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText('pnpm run verify:release')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Deny' }))
    await expect(await canvas.findByRole('status')).toHaveTextContent('Sent “Deny”.')
  }
}

export const TerminalPermissionUnavailable: Story = {
  render: () => <Panel scenario="permission-clipped" />,
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/screen can.t show the whole command/)).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Go to terminal' })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Allow' })).not.toBeInTheDocument()
  }
}

export const RecoverAnswer: Story = {
  render: () => <Panel scenario="recovery" />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Reply…' }))
    const send = canvas.getByRole('button', { name: 'Send answer' })
    await expect(send).toBeDisabled()
    const note = canvas.getByRole('textbox', { name: 'Add a note' })
    await userEvent.type(note, 'Handoff confirmed.')
    await userEvent.click(send)
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'The host could not accept the answer.'
    )
    await expect(note).toHaveValue('Handoff confirmed.')
    await userEvent.click(send)
    await expect(await canvas.findByRole('status')).toHaveTextContent('Sent “Handoff confirmed.”')
  }
}

export const RecoveredDraft: Story = {
  render: () => <Panel scenario="draft" />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Reply…' }))
    const owner = canvas.getByRole('textbox', { name: 'Who will own the follow-up?' })
    await expect(owner).toHaveValue('Release team')
    await userEvent.type(owner, ' on call')
    await userEvent.click(canvas.getByRole('button', { name: 'Collapse' }))
    await userEvent.click(canvas.getByRole('button', { name: 'Reply…' }))
    await expect(canvas.getByRole('textbox', { name: 'Who will own the follow-up?' })).toHaveValue(
      'Release team on call'
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Submit' }))
    await expect(await canvas.findByRole('status')).toHaveTextContent('Sent your answer.')
  }
}

export const ReviewIrreversibleApproval: Story = {
  render: () => <Panel scenario="review" />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Review before deciding' }))
    await expect(canvas.getByText(/Recovery requires restoring the archived export/)).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Remove demo snapshots' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Reject…' }))
    const reject = canvas.getByRole('button', { name: 'Send rejection' })
    await expect(reject).toBeDisabled()
    await userEvent.type(
      canvas.getByRole('textbox', { name: 'Why not?' }),
      'Retain until the handoff.'
    )
    await userEvent.click(reject)
    await expect(await canvas.findByRole('status')).toHaveTextContent('Sent “Rejected”.')
  }
}
