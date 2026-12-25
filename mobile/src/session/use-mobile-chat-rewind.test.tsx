import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import { formatScreenContextEnvelope } from '../../../src/shared/avatar/avatar-envelopes'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../src/shared/structured-agent-session-reducer'
import {
  editMobileNativeChatDraft,
  resetMobileNativeChatDraftStoreForTests,
  useMobileNativeChatDraft
} from './mobile-native-chat-draft-store'
import { mountHookAsync, type MountedHook } from '../test-support/mounted-react'
import { useMobileChatRewind } from './use-mobile-chat-rewind'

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
  type Input = Parameters<typeof useMobileChatRewind>[0]
  type View = { action: ReturnType<typeof useMobileChatRewind>['action']; draft: string }
  let hook: MountedHook<Input, ReturnType<typeof useRewindScreen>> | undefined
  const refresh = vi.fn()
  const reportError = vi.fn()

  function useRewindScreen(input: Input): View {
    const { action } = useMobileChatRewind(input)
    return { action, draft: useMobileNativeChatDraft(input.draftKey) }
  }

  async function mount(input: Partial<Input> = {}) {
    const props: Input = {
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
    if (hook) {
      await hook.rerenderAsync(props)
    } else {
      hook = await mountHookAsync<Input, View>(useRewindScreen, props)
    }
    return hook
  }

  afterEach(() => {
    hook?.unmount()
    hook = undefined
    resetMobileNativeChatDraftStoreForTests()
    vi.clearAllMocks()
  })

  it('gives the original text back alongside a newer draft if the rewind reply was lost', async () => {
    const view = await mount()
    await act(async () => {
      editMobileNativeChatDraft('host/worktree/tab', 'Keep this draft')
    })
    await act(async () => view.current.action?.run('message'))
    expect(view.current.draft).toBe('Keep this draft\n\nOriginal prompt')
    expect(reportError).toHaveBeenCalledWith(expect.stringContaining('could not be confirmed'))
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('gives an avatar message back without the screen context it was sent with', async () => {
    const context = formatScreenContextEnvelope({
      windowId: 'mobile',
      label: 'Folder workspace',
      view: 'terminal',
      worktreeId: 'folder-1',
      hostId: 'remote-host',
      tab: null,
      file: null
    })
    const sent = items.map((item): AgentJournalRenderItem => ({
      ...item,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: `${context}\nOriginal prompt` }]
      }
    }))
    const view = await mount({ items: sent, state: { ...initial, items: sent } })
    await act(async () => view.current.action?.run('message'))
    expect(view.current.draft).toBe('Original prompt')
  })

  it('never rewinds a replacement chat or asks an older host to rewind', async () => {
    const mutate = vi.fn(async () => ({ status: 'rejected' as const }))
    const view = await mount({ mutate })
    const previous = view.current.action
    await mount({ mutate, sessionKey: 'replacement', supported: false })
    await act(async () => {
      await previous?.run('message')
      await view.current.action?.run('message')
    })
    expect(mutate).not.toHaveBeenCalled()
    expect(view.current.draft).toBe('')
    expect(view.current.action?.unavailable).toContain('Update the host')
  })
})
