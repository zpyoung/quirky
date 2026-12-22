import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it } from 'vitest'
import { mountHookAsync, type MountedHook } from '../test-support/mounted-react'
import type { AskPrompt } from '../../../src/shared/native-chat-ask'
import { useMobileNativeChatAskDismiss } from './use-mobile-native-chat-ask-dismiss'
import { mobileNativeChatPromptDismissals } from './mobile-native-chat-prompt-dismissals'

type Props = {
  prompt: AskPrompt | null
  detectedPrompt?: AskPrompt | null
  scopeKey?: string | null
  sessionKey?: string | null
  observing?: boolean
}
type Result = ReturnType<typeof useMobileNativeChatAskDismiss>

describe('useMobileNativeChatAskDismiss', () => {
  let hook: MountedHook<Props, Result>

  beforeEach(() => {
    mobileNativeChatPromptDismissals.clearForTests()
  })

  async function mount(props: Props): Promise<void> {
    hook = await mountHookAsync<Props, Result>(
      ({
        prompt,
        detectedPrompt = prompt,
        scopeKey = 'tab-1',
        sessionKey = 'session-1',
        observing = true
      }) =>
        useMobileNativeChatAskDismiss({
          ask: prompt,
          detectedAsk: detectedPrompt,
          scopeKey,
          sessionKey,
          observing
        }),
      props
    )
  }
  const update = (props: Props) => hook.rerenderAsync(props)
  const dismiss = () => act(() => hook.current.dismissAsk())

  const first: AskPrompt = {
    questions: [
      { question: 'same first', multiSelect: false, options: [] },
      { question: 'old second', multiSelect: false, options: [] }
    ]
  }
  const replacement: AskPrompt = {
    questions: [
      { question: 'same first', multiSelect: false, options: [] },
      { question: 'new second', multiSelect: false, options: [] }
    ]
  }

  it('shows a structurally different replacement without an intervening null', async () => {
    await mount({ prompt: first })
    dismiss()
    expect(hook.current.showAsk).toBe(false)

    await update({ prompt: replacement })
    expect(hook.current.showAsk).toBe(true)

    await update({ prompt: first })
    expect(hook.current.showAsk).toBe(true)
  })

  it('keeps a dismissal while status gating hides a still-detected prompt', async () => {
    await mount({ prompt: first })
    const acceptedDismiss = hook.current.dismissAsk

    await update({ prompt: null, detectedPrompt: first })
    act(() => acceptedDismiss())
    await update({ prompt: first })

    expect(hook.current.showAsk).toBe(false)
  })

  it('ignores an answer that settles after its prompt cleared', async () => {
    await mount({ prompt: first })
    const lateDismiss = hook.current.dismissAsk

    await update({ prompt: null })
    act(() => lateDismiss())
    await update({ prompt: first })

    expect(hook.current.showAsk).toBe(true)
  })

  it('keeps a dismissal taken on-chat across a chat→terminal→chat toggle', async () => {
    // The common case: answer the card, then toggle to the terminal. The prompt
    // derives to null while hidden, and that null must not retire the dismissal.
    await mount({ prompt: first })
    dismiss()
    expect(hook.current.showAsk).toBe(false)

    await update({ prompt: null, observing: false })
    await update({ prompt: first, observing: true })

    expect(hook.current.showAsk).toBe(false)
  })

  it('keeps a dismissal across a chat→terminal→chat toggle', async () => {
    // While the chat surface is hidden the prompt derives to null; that null
    // proves nothing about the agent and must not reset the dismissal.
    await mount({ prompt: first })
    const acceptedDismiss = hook.current.dismissAsk

    await update({ prompt: null, observing: false })
    act(() => acceptedDismiss())
    await update({ prompt: first, observing: true })

    expect(hook.current.showAsk).toBe(false)
  })

  it('forgets the dismissal once the prompt clears while observable', async () => {
    await mount({ prompt: first })
    dismiss()

    // Agent moved on: the prompt cleared with chat visible.
    await update({ prompt: null, observing: true })
    await update({ prompt: first, observing: true })

    expect(hook.current.showAsk).toBe(true)
  })

  it('scopes the dismissal to the tab that showed the card', async () => {
    await mount({ prompt: first, scopeKey: 'tab-1' })
    dismiss()

    // The same question on another tab is a different pending prompt.
    await update({ prompt: first, scopeKey: 'tab-2' })
    expect(hook.current.showAsk).toBe(true)
    dismiss()
    expect(hook.current.showAsk).toBe(false)

    // Dismissing tab 2 must not overwrite tab 1's dismissal.
    await update({ prompt: first, scopeKey: 'tab-1' })
    expect(hook.current.showAsk).toBe(false)

    await update({ prompt: first, scopeKey: 'tab-2' })
    expect(hook.current.showAsk).toBe(false)
  })

  it('shows an identical prompt after the tab starts a new provider session', async () => {
    await mount({ prompt: first, sessionKey: 'session-1' })
    dismiss()

    await update({ prompt: first, sessionKey: 'session-2' })

    expect(hook.current.showAsk).toBe(true)
  })

  it('reports nothing to show without a prompt', async () => {
    await mount({ prompt: null })
    expect(hook.current.showAsk).toBe(false)
  })

  it('does not re-render a scope with nothing dismissed when the prompt changes', async () => {
    await mount({ prompt: first })
    const afterMount = hook.renders.length

    await update({ prompt: replacement })

    // A fresh Map from the reset effect would re-render the whole session route.
    expect(hook.renders).toHaveLength(afterMount + 1)
  })

  it('records a settled answer against its originating tab', async () => {
    await mount({ prompt: first, scopeKey: 'tab-1' })
    const tabOneDismiss = hook.current.dismissAsk

    await update({ prompt: replacement, scopeKey: 'tab-2' })
    act(() => tabOneDismiss())
    await update({ prompt: first, scopeKey: 'tab-1' })

    expect(hook.current.showAsk).toBe(false)
  })
})
