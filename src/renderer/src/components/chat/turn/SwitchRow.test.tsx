// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import type { AgentJournalSwitchItem } from '../../../../../shared/agent-session-switch-item'
import type { RenderItemOf } from '../chat-turns'

vi.mock('@/lib/structured-agent-session-launch-label', () => ({
  structuredAgentLabel: (agent: string) =>
    ({ claude: 'Claude', codex: 'Codex', pi: 'pi' })[agent] ?? agent
}))

import { SwitchErrorRow } from './SwitchErrorRow'
import { SwitchRow } from './SwitchRow'

afterEach(cleanup)

const payload = (head: string, truncated = false) => ({
  head,
  byteLength: head.length,
  digest: 'x',
  truncated
})

type SentHandoff = Extract<AgentJournalSwitchItem['handoff'], { state: 'sent' }>

function sent(overrides: Partial<SentHandoff> = {}): SentHandoff {
  return {
    state: 'sent',
    kind: 'full',
    text: payload('User: fix the retry loop\nClaude: patched shouldRetry'),
    turnsIncluded: 42,
    turnsTotal: 42,
    tokens: 18_000,
    transcriptPath: null,
    ...overrides
  }
}

function switchItem(
  body: Partial<AgentJournalSwitchItem> = {},
  extra: Partial<AgentJournalRenderItem> = {}
): RenderItemOf<'switch'> {
  return {
    itemId: 'switch-1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    ...extra,
    body: {
      kind: 'switch',
      fromAgent: 'claude',
      toAgent: 'codex',
      fromSegmentId: 'seg-1',
      toSegmentId: 'seg-2',
      resumed: false,
      permission: null,
      handoff: sent(),
      origin: 'switch',
      ...body
    }
  }
}

const neverRead = () => Promise.resolve(null)

describe('SwitchRow', () => {
  it('says what was handed over and keeps the handoff folded', () => {
    render(<SwitchRow item={switchItem()} readFullItem={neverRead} />)
    expect(
      screen.getByRole('button', {
        name: 'Switched Claude → Codex · handed over 42 turns (18k tokens)'
      })
    ).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText(/patched shouldRetry/)).toBeNull()
  })

  it('opens to the exact handoff text', () => {
    render(<SwitchRow item={switchItem()} readFullItem={neverRead} />)
    fireEvent.click(screen.getByRole('button', { name: /Switched Claude → Codex/ }))
    expect(screen.getByText(/User: fix the retry loop/)).toHaveTextContent(
      'User: fix the retry loop Claude: patched shouldRetry'
    )
  })

  it('names the session it resumed and the turns of the harness it came from', () => {
    render(
      <SwitchRow
        item={switchItem({
          fromAgent: 'codex',
          toAgent: 'claude',
          resumed: true,
          handoff: sent({ kind: 'catch-up', turnsIncluded: 3, turnsTotal: 3 })
        })}
        readFullItem={neverRead}
      />
    )
    expect(
      screen.getByRole('button', {
        name: "Switched Codex → Claude · resumed Claude's session, handed over 3 Codex turns"
      })
    ).toBeTruthy()
  })

  it('says how many turns fit when the transcript was trimmed', () => {
    render(
      <SwitchRow
        item={switchItem({
          toAgent: 'pi',
          handoff: sent({ turnsIncluded: 61, turnsTotal: 212, tokens: 96_000 })
        })}
        readFullItem={neverRead}
      />
    )
    expect(
      screen.getByRole('button', {
        name: 'Switched Claude → pi · handed over 61 of 212 turns (96k tokens)'
      })
    ).toBeTruthy()
  })

  it('says the handoff goes with the next message while it is pending, with nothing to open', () => {
    render(
      <SwitchRow item={switchItem({ handoff: { state: 'pending' } })} readFullItem={neverRead} />
    )
    expect(screen.getByRole('status')).toHaveTextContent(
      'Switched Claude → Codex · handoff goes with your next message'
    )
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('says a session started fresh and why', () => {
    render(
      <SwitchRow
        item={switchItem({
          resumed: false,
          handoff: { state: 'fresh-fallback', reason: 'not-resumable' }
        })}
        readFullItem={neverRead}
      />
    )
    expect(screen.getByRole('status')).toHaveTextContent(
      "started a fresh Codex session: Codex's earlier session can't be resumed"
    )
  })

  it('notes a permission change under the row', () => {
    render(
      <SwitchRow
        item={switchItem({ permission: { from: 'accept-edits', to: 'ask' } })}
        readFullItem={neverRead}
      />
    )
    expect(screen.getByText('Permission is now ask: Codex has no accept edits.')).toBeTruthy()
  })

  it('reads the whole item when the wire copy of the handoff was cut', async () => {
    const readFullItem = vi.fn(async () =>
      switchItem({ handoff: sent({ text: payload('the whole handoff text') }) })
    )
    render(
      <SwitchRow
        item={switchItem(
          { handoff: sent({ text: payload('the whole', true) }) },
          { shortened: true }
        )}
        readFullItem={readFullItem}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Switched Claude → Codex/ }))
    await waitFor(() => expect(screen.getByText('the whole handoff text')).toBeTruthy())
    expect(readFullItem).toHaveBeenCalledWith('switch-1')
  })

  it('keeps the cut text and says so when the whole item cannot be read', async () => {
    render(
      <SwitchRow
        item={switchItem(
          { handoff: sent({ text: payload('the whole', true) }) },
          { shortened: true }
        )}
        readFullItem={neverRead}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Switched Claude → Codex/ }))
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Showing the start of the handoff')
    )
    expect(screen.getByText('the whole')).toBeTruthy()
  })
})

describe('SwitchErrorRow', () => {
  it('says why the chat stayed and offers the two ways on', () => {
    const onPickAnother = vi.fn()
    const onOpenAccounts = vi.fn()
    const onDismiss = vi.fn()
    render(
      <SwitchErrorRow
        text="Couldn't start Codex: not signed in on this host. The chat stays on Claude."
        onPickAnother={onPickAnother}
        onOpenAccounts={onOpenAccounts}
        onDismiss={onDismiss}
      />
    )
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Couldn't start Codex: not signed in on this host. The chat stays on Claude."
    )
    fireEvent.click(screen.getByRole('button', { name: 'Pick another engine' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open Accounts' }))
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(onPickAnother).toHaveBeenCalledTimes(1)
    expect(onOpenAccounts).toHaveBeenCalledTimes(1)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
