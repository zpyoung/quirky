// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const state: Record<string, unknown> = {}
  return { callRuntimeRpc: vi.fn(), state }
})

vi.mock('@/runtime/runtime-rpc-client', () => ({
  callRuntimeRpc: (...args: unknown[]) => mocks.callRuntimeRpc(...args)
}))
vi.mock('@/store', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) => selector(mocks.state)
}))

import { holdKeyOf } from '../../../../../shared/avatar/avatar-hold-keys'
import { InAvatarChat, inboxItem } from '../avatar-test-fixtures'
import { avatarRule, logEntry } from '../avatar.test-fixture'
import { AvatarBatchCard } from './AvatarBatchCard'
import { AvatarRuleSuggestion } from './AvatarRuleSuggestion'
import { AvatarSettledRow } from './AvatarSettledRow'

const DECISION = inboxItem({
  id: 'itm_dec',
  kind: 'workstream-decision',
  source: { kind: 'liaison', id: 'dec_8', workstreamId: 'ws_1' },
  holdKey: 'wsdec:ws_1:dec_8',
  summary: 'Add decimal.js to web?',
  blocked: true,
  answerOptions: [
    { id: 'helper', label: 'Write a local helper' },
    { id: 'add', label: 'Add decimal.js' }
  ]
})
const REMOTE_APPROVAL = inboxItem({
  id: 'itm_appr',
  kind: 'heimdall-approval',
  hostId: 'runtime:env-1',
  source: { kind: 'watcher', id: 'pr-418' },
  holdKey: 'heimdall:w_1:e_1',
  floor: 'approval',
  originalText: 'Approve review fixes on PR #418?'
})
const LOOP = inboxItem({ id: 'itm_loop' })

function items(): HTMLElement[] {
  return screen.getAllByTestId('avatar-batch-item')
}

beforeEach(() => {
  mocks.callRuntimeRpc.mockReset()
  mocks.callRuntimeRpc.mockResolvedValue({ item: {} })
  Object.assign(mocks.state, {
    runtimeEnvironments: [{ id: 'env-1', name: 'build-box' }],
    repos: [],
    pendingAsksByPaneKey: {},
    globalAsks: [],
    openHeimdallPage: vi.fn()
  })
})

afterEach(() => {
  cleanup()
})

describe('AvatarBatchCard', () => {
  it('chooses each item’s controls by kind and source host', () => {
    render(
      <InAvatarChat refresh={vi.fn()}>
        <AvatarBatchCard
          itemIds={['itm_dec', 'itm_appr', 'itm_loop', 'itm_gone']}
          items={[DECISION, REMOTE_APPROVAL, LOOP]}
        />
      </InAvatarChat>
    )
    expect(screen.getByRole('heading')).toHaveTextContent(
      /^3 need you\s*from 1 workstream, 1 watcher, 1 loop$/
    )
    const [decision, approval, loop] = items()
    expect(within(decision).getByRole('button', { name: 'Add decimal.js' })).toBeInTheDocument()
    expect(within(decision).getByTestId('avatar-blocks-work')).toHaveTextContent('blocks work')
    expect(within(loop).queryByTestId('avatar-blocks-work')).toBeNull()

    expect(within(approval).getByTestId('avatar-floor-badge')).toHaveTextContent(
      'Always comes to you · needs your approval'
    )
    expect(within(approval).getByTestId('avatar-batch-original')).toHaveTextContent(
      'Approve review fixes on PR #418?'
    )
    expect(within(approval).queryByRole('button', { name: 'Approve' })).toBeNull()
    fireEvent.click(within(approval).getByRole('button', { name: 'Open on build-box' }))
    expect(mocks.state.openHeimdallPage).toHaveBeenCalled()

    expect(
      within(loop)
        .getAllByRole('button')
        .map((button) => button.textContent)
    ).toEqual(['Details', 'Extend and resume', 'Stop'])
    fireEvent.click(within(loop).getByRole('button', { name: 'Stop' }))
    expect(mocks.callRuntimeRpc).toHaveBeenCalledWith({ kind: 'local' }, 'avatar.answer', {
      itemId: 'itm_loop',
      optionId: 'stop'
    })
    expect(screen.getByText('1 already answered')).toBeInTheDocument()
  })

  it('keeps the plugin’s decision options answerable in the avatar card', async () => {
    const refresh = vi.fn()
    const decision = inboxItem({
      ...DECISION,
      source: { kind: 'plugin-choice', id: 'corr-1' },
      holdKey: holdKeyOf({
        kind: 'plugin-approval',
        hostId: 'local',
        pluginKey: 'quirky.workstreams',
        projectKey: 'folder:f1',
        correlationId: 'corr-1'
      })
    })
    render(
      <InAvatarChat refresh={refresh}>
        <AvatarBatchCard itemIds={[decision.id]} items={[decision]} />
      </InAvatarChat>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Add decimal.js' }))

    expect(mocks.callRuntimeRpc).toHaveBeenCalledWith({ kind: 'local' }, 'avatar.answer', {
      itemId: decision.id,
      optionId: 'add'
    })
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled())
  })

  it('answers a watcher approval on this machine in place', () => {
    render(
      <InAvatarChat refresh={vi.fn()}>
        <AvatarBatchCard itemIds={['itm_appr']} items={[{ ...REMOTE_APPROVAL, hostId: 'local' }]} />
      </InAvatarChat>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(mocks.callRuntimeRpc).toHaveBeenCalledWith({ kind: 'local' }, 'avatar.answer', {
      itemId: 'itm_appr',
      optionId: 'yes'
    })
  })

  it('folds to one quiet line once every item is answered', () => {
    render(
      <InAvatarChat refresh={vi.fn()}>
        <AvatarBatchCard itemIds={['itm_dec', 'itm_loop']} items={[]} />
      </InAvatarChat>
    )
    expect(screen.queryByTestId('avatar-batch')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('All 2 answered')
  })
})

describe('AvatarRuleSuggestion', () => {
  const JUDGMENT = avatarRule({
    id: 'arule_j',
    text: 'Rerun flaky tests without asking',
    kind: 'judgment',
    action: null,
    scope: { kind: 'global', id: null },
    coversKinds: ['ask', 'failed'],
    state: 'proposed',
    createdBy: 'avatar',
    confirmedAt: null
  })

  function confirmParams(): unknown {
    const call = mocks.callRuntimeRpc.mock.calls.find(
      ([, method]) => method === 'avatar.ruleConfirm'
    )
    return call?.[2]
  }

  it('confirms the kinds the avatar proposed without sending coversKinds', () => {
    render(
      <InAvatarChat refresh={vi.fn()}>
        <AvatarRuleSuggestion rule={JUDGMENT} />
      </InAvatarChat>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Make it a rule' }))

    // an older host rejects the field, so it goes out only when you narrowed
    expect(confirmParams()).toEqual({ ruleId: 'arule_j' })
  })

  it('confirms with only the kinds you left switched on', () => {
    render(
      <InAvatarChat refresh={vi.fn()}>
        <AvatarRuleSuggestion rule={JUDGMENT} />
      </InAvatarChat>
    )
    const picker = screen.getByTestId('avatar-rule-coverage-picker')
    fireEvent.click(within(picker).getByRole('button', { name: 'Failed' }))
    fireEvent.click(screen.getByRole('button', { name: 'Make it a rule' }))

    expect(confirmParams()).toEqual({ ruleId: 'arule_j', coversKinds: ['ask'] })
  })
})

describe('AvatarSettledRow', () => {
  const SETTLED = logEntry({
    kind: 'settled-for-you',
    body: { itemId: 'itm_loop', ruleId: 'arule_1', actions: ['reran the flaky test'] }
  })

  it('shows what the avatar settled for you and reopens it through avatar.reopen (SC-8)', async () => {
    const refresh = vi.fn()
    render(
      <InAvatarChat refresh={refresh}>
        <AvatarSettledRow entry={SETTLED} reopened={false} />
      </InAvatarChat>
    )

    expect(screen.getByRole('status')).toHaveTextContent('Settled for you · reran the flaky test')
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))

    expect(mocks.callRuntimeRpc).toHaveBeenCalledWith(expect.anything(), 'avatar.reopen', {
      itemId: 'itm_loop'
    })
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled())
  })
})
