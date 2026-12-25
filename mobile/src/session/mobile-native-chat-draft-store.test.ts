import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import { useMobileNativeChatDrafts } from './use-mobile-native-chat-drafts'
import { publishDeviceRows } from '../device-store/device-rows'
import {
  discardClosedChatDraft,
  flushChatDraft,
  resetMobileNativeChatDraftStoreForTests
} from './mobile-native-chat-draft-store'
import { mobileNativeChatScopeKey } from './mobile-native-chat-scope-key'

type DraftState = ReturnType<typeof useMobileNativeChatDrafts>

describe('mobile native-chat draft store', () => {
  let renderer: ReactTestRenderer | null = null
  let state: DraftState | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    resetMobileNativeChatDraftStoreForTests()
    renderer = null
    state = null
  })

  function Harness({ tabId }: { tabId: string }): null {
    state = useMobileNativeChatDrafts({
      hostId: 'host',
      worktreeId: 'worktree',
      tabId,
      sessionId: `session-${tabId}`,
      messages: [],
      transcriptSettled: true
    })
    return null
  }

  function scopeKey(tabId: string): string {
    return mobileNativeChatScopeKey('host', 'worktree', tabId) ?? ''
  }

  async function settleSavedDraft(key: string): Promise<void> {
    await act(async () => {
      await flushChatDraft(key)
    })
  }

  async function mount(tabId: string): Promise<void> {
    await act(async () => {
      renderer = create(createElement(Harness, { tabId }))
    })
  }

  it('clears the composer at send time, before the RPC settles', async () => {
    await mount('a')
    act(() => state?.setComposerText('ping'))
    const origin = state?.captureSendOrigin('ping')
    act(() => {
      if (origin) {
        state?.clearDraftForSend(origin, 'ping')
      }
    })
    expect(state?.composerText).toBe('')
  })

  it('keeps a typed draft after the chat screen unmounts and remounts', async () => {
    await mount('a')
    act(() => state?.setComposerText('half-written prompt'))
    act(() => renderer?.unmount())

    await mount('a')
    expect(state?.composerText).toBe('half-written prompt')
  })

  it('keeps each tab its own draft across a remount', async () => {
    await mount('a')
    act(() => state?.setComposerText('for a'))
    act(() => renderer?.unmount())

    await mount('b')
    expect(state?.composerText).toBe('')
    act(() => state?.setComposerText('for b'))
    act(() => renderer?.unmount())

    await mount('a')
    expect(state?.composerText).toBe('for a')
  })

  it('lets an old send clear its unchanged scope after another tab was edited', async () => {
    await mount('a')
    act(() => state?.setComposerText('for a'))
    const origin = state?.captureSendOrigin('for a')
    const oldClear = state?.clearDraftForSend
    act(() => renderer?.unmount())
    await mount('b')
    act(() => state?.setComposerText('for b'))
    act(() => {
      if (origin) {
        oldClear?.(origin, 'for a')
      }
    })
    expect(state?.composerText).toBe('for b')
    act(() => renderer?.unmount())
    await mount('a')
    expect(state?.composerText).toBe('')
  })

  it('refuses late text for a closed chat until the chat is opened again', async () => {
    await mount('a')
    act(() => state?.setComposerText('ping'))
    const origin = state?.captureSendOrigin('ping')
    const closedChat = state
    act(() => discardClosedChatDraft(scopeKey('a')))
    act(() => renderer?.unmount())

    if (origin) {
      closedChat?.restoreRejectedDraft(origin, 'ping')
    }
    expect(closedChat?.appendComposerText('queued text')).toBe(false)

    await mount('a')
    expect(state?.composerText).toBe('')
    let copied: boolean | undefined
    act(() => {
      copied = state?.appendComposerText('queued text')
    })
    expect(copied).toBe(true)
    expect(state?.composerText).toBe('queued text')
  })

  it('saves what is typed in a reopened chat, not the draft saved before it closed', async () => {
    const saved = new Map<string, string | null>()
    publishDeviceRows({
      read: async (_hostId, _table, key) => ({ status: 'ok', values: [saved.get(key) ?? null] }),
      write: async (_hostId, _table, key, value) => {
        saved.set(key, value)
        return { written: true }
      }
    })
    const key = scopeKey('saved')
    await mount('saved')
    act(() => state?.setComposerText('old draft'))
    await settleSavedDraft(key)
    act(() => renderer?.unmount())
    // An app restart: the old draft is now only on disk.
    resetMobileNativeChatDraftStoreForTests()

    discardClosedChatDraft(key)
    await mount('saved')
    await settleSavedDraft(key)
    expect(state?.composerText).toBe('')
    act(() => state?.setComposerText('new text'))
    expect(state?.composerText).toBe('new text')
    await settleSavedDraft(key)
    act(() => renderer?.unmount())
    resetMobileNativeChatDraftStoreForTests()

    await mount('saved')
    await settleSavedDraft(key)
    expect(state?.composerText).toBe('new text')
  })
})
