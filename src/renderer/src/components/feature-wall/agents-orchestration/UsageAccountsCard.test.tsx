// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const rateLimits: Record<string, unknown> = { claude: null, codex: null }
  return { listAccounts: vi.fn(), rateLimits }
})

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/store', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      fetchSettings: async () => {},
      fetchRateLimits: async () => {},
      rateLimits: mocks.rateLimits
    })
}))

import { UsageAccountsCard } from './UsageAccountsCard'
import { localRuntimeApi } from '@/runtime/local-runtime-call.test-fixture'

const EMPTY_ACCOUNTS = { accounts: [], activeAccountId: null }
const BOTH_EMPTY = { claude: EMPTY_ACCOUNTS, codex: EMPTY_ACCOUNTS }
const CLAUDE_UNREADABLE = { ...BOTH_EMPTY, listErrors: { claude: 'offline' } }
const UNKNOWN_TEXT = 'Account status unknown'
const NOT_SET_UP_TEXT = 'Tracking not set up'

let container: HTMLDivElement
let root: Root

async function renderCard(): Promise<void> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root.render(<UsageAccountsCard />)
  })
}

describe('UsageAccountsCard account-list failures', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.rateLimits = { claude: null, codex: null }
    Object.assign(window, {
      api: {
        runtime: localRuntimeApi({ 'accounts.list': () => mocks.listAccounts() }),
        claudeAccounts: { add: vi.fn() },
        codexAccounts: { add: vi.fn() }
      }
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('stops asserting "Tracking not set up" for a provider whose list never loaded', async () => {
    mocks.listAccounts.mockResolvedValue(CLAUDE_UNREADABLE)

    await renderCard()

    const pills = Array.from(container.querySelectorAll('span')).map((node) => node.textContent)
    expect(pills).toContain(UNKNOWN_TEXT)
    // Why: only the failing provider goes unknown — Codex genuinely answered "none".
    expect(pills).toContain(NOT_SET_UP_TEXT)
  })

  it('keeps the real label when the list resolves empty', async () => {
    mocks.listAccounts.mockResolvedValue(BOTH_EMPTY)

    await renderCard()

    expect(container.textContent).not.toContain(UNKNOWN_TEXT)
    expect(container.textContent).toContain(NOT_SET_UP_TEXT)
  })

  it('prefers the observed connection when rate limits already prove tracking is on', async () => {
    mocks.listAccounts.mockResolvedValue(CLAUDE_UNREADABLE)
    mocks.rateLimits = { claude: { status: 'ok', session: null, weekly: null }, codex: null }

    await renderCard()

    expect(container.textContent).not.toContain(UNKNOWN_TEXT)
    expect(container.textContent).toContain('Connected · System default')
  })

  it('does not claim tracking is unset while the account read is pending', async () => {
    let answer: (reply: unknown) => void = () => {}
    mocks.listAccounts.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      })
    )

    await renderCard()

    expect(container.textContent).toContain(UNKNOWN_TEXT)
    expect(container.textContent).not.toContain(NOT_SET_UP_TEXT)

    await act(async () => {
      answer(CLAUDE_UNREADABLE)
      await Promise.resolve()
    })

    expect(container.textContent).toContain(UNKNOWN_TEXT)
    expect(container.textContent).toContain(NOT_SET_UP_TEXT)
  })
})
