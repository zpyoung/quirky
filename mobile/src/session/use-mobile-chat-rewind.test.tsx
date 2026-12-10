import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../src/shared/structured-agent-session-reducer'
import {
  editMobileNativeChatDraft,
  resetMobileNativeChatDraftStoreForTests,
  useMobileNativeChatDraft
} from './mobile-native-chat-draft-store'
import { useMobileChatRewind } from './use-mobile-chat-rewind'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} }
}))

const items: AgentJournalRenderItem[] = [
  {
    itemId: 'message',
    sequence: 1,
    revision: 1,
    observedAt: 100,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Original prompt' }] }
  }
]
const initial = {
  ...EMPTY_STRUCTURED_AGENT_SESSION,
  status: 'ready' as const,
  epoch: 'epoch-1',
  fence: 1,
  items
}

describe('edit and resend from phone history', () => {
  let renderer: ReactTestRenderer | undefined
  let view: ReturnType<typeof useMobileChatRewind>
  let draft: string
  const refresh = vi.fn()
  const reportError = vi.fn()

  async function mount(input: Partial<Parameters<typeof useMobileChatRewind>[0]> = {}) {
    const props: Parameters<typeof useMobileChatRewind>[0] = {
      draftKey: 'host/worktree/tab',
      sessionKey: 'session',
      connected: true,
      supported: true,
      busy: false,
      items,
      state: initial,
      mutate: async () => ({ status: 'unknown' }),
      refresh,
      reportError,
      ...input
    }
    await act(async () => {
      const node = createElement(Harness, props)
      if (renderer) {
        renderer.update(node)
      } else {
        renderer = create(node)
      }
    })
  }

  function Harness(input: Parameters<typeof useMobileChatRewind>[0]) {
    view = useMobileChatRewind(input)
    draft = useMobileNativeChatDraft(input.draftKey)
    return null
  }

  afterEach(async () => {
    await act(async () => renderer?.unmount())
    renderer = undefined
    resetMobileNativeChatDraftStoreForTests()
    vi.clearAllMocks()
  })

  it('gives the original text back alongside a newer draft if the rewind reply was lost', async () => {
    await mount()
    await act(async () => editMobileNativeChatDraft('host/worktree/tab', 'Keep this draft'))
    await act(async () => view.action?.run('message'))
    expect(draft).toBe('Keep this draft\n\nOriginal prompt')
    expect(reportError).toHaveBeenCalledWith(expect.stringContaining('could not be confirmed'))
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('never rewinds a replacement chat or asks an older host to rewind', async () => {
    const mutate = vi.fn(async () => ({ status: 'rejected' as const }))
    await mount({ mutate })
    const previous = view.action
    await mount({ mutate, sessionKey: 'replacement', supported: false })
    await act(async () => {
      await previous?.run('message')
      await view.action?.run('message')
    })
    expect(mutate).not.toHaveBeenCalled()
    expect(draft).toBe('')
    expect(view.action?.unavailable).toContain('Update the host')
  })
})
