import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { resetMobileNativeChatDraftStoreForTests } from './mobile-native-chat-draft-store'
import { assistantTurn, mountDrafts, userTurn } from './mobile-native-chat-drafts.test-fixture'
import { buildMobileNativeChatTransientData } from './mobile-native-chat-render-data'

async function mountChat(
  messages: NativeChatMessage[],
  transcriptLoading = false,
  transcriptSettled = !transcriptLoading
) {
  const scope = (rows: NativeChatMessage[], loading: boolean, settled: boolean) => ({
    tabId: 'tab',
    sessionId: 'session',
    messages: rows,
    transcriptLoading: loading,
    transcriptSettled: settled
  })
  const drafts = await mountDrafts(scope(messages, transcriptLoading, transcriptSettled))
  return {
    drafts,
    send: drafts.send,
    pendingTexts: drafts.pendingTexts,
    update: (rows: NativeChatMessage[], loading = false) =>
      drafts.show(scope(rows, loading, !loading)),
    /** Texts of the optimistic bubbles the chat list actually renders. */
    renderedPendingTexts: (rows: NativeChatMessage[]) =>
      buildMobileNativeChatTransientData({
        messages: rows,
        folded: rows,
        streaming: null,
        pending: drafts.state.pending
      })
        .data.filter((message) => !rows.some((existing) => existing.id === message.id))
        .map((message) => message.blocks.find((block) => block.type === 'text')?.text)
  }
}

describe('useMobileNativeChatDrafts glued pending sends', () => {
  beforeEach(() => {
    resetMobileNativeChatDraftStoreForTests()
  })

  it('retires both bubbles when the rapid sends land as one glued user row', async () => {
    const history = [assistantTurn('m1', 'ready', 1000)]
    const chat = await mountChat(history)
    chat.send('run the tests', 'again')
    expect(chat.pendingTexts()).toEqual(['run the tests', 'again'])

    const glued = [...history, userTurn('m2', 'run the tests again', 5000)]
    await chat.update(glued)
    expect(chat.drafts.state.pending).toEqual([])
    expect(chat.renderedPendingTexts(glued)).toEqual([])
  })

  it.each([
    {
      name: 'keeps and renders both bubbles when the matching row predates the sends',
      history: [
        userTurn('m1', 'run the tests again', 1000),
        assistantTurn('m2', 'done', 2000),
        assistantTurn('m3', 'anything else?', 3000)
      ],
      sends: ['run the tests', 'again']
    },
    {
      name: 'keeps and renders both bubbles when an older turn spells them out',
      history: [userTurn('m1', 'fix the bug', 1000), assistantTurn('m2', 'fixed', 1100)],
      sends: ['fix the', 'bug']
    }
  ])('$name', async ({ history, sends }) => {
    const chat = await mountChat(history)
    chat.send(...sends)

    await chat.update([...history])
    expect(chat.pendingTexts()).toEqual(sends)
    expect(chat.renderedPendingTexts(history)).toEqual(sends)
  })

  // A message a Stop took back and is resent waits for its own new row, never the stopped one.
  it('keeps a resend bubble beside a stopped row of the same text until its own row lands', async () => {
    const history = [userTurn('m1', 'run the tests', 1000), assistantTurn('m2', 'stopped', 1100)]
    const chat = await mountChat(history)
    chat.send('run the tests')

    await chat.update([...history])
    expect(chat.pendingTexts()).toEqual(['run the tests'])

    const resent = [...history, userTurn('m3', 'run the tests', 5000)]
    await chat.update(resent)
    expect(chat.drafts.state.pending).toEqual([])
    expect(chat.renderedPendingTexts(resent)).toEqual([])
  })

  // The likelier order: the press goes out before this phone has drawn the stopped row.
  it('shows the text once at every step when the stopped row lands after the resend press', async () => {
    const history = [assistantTurn('m0', 'ready', 500)]
    const chat = await mountChat(history)
    chat.send('run the tests')
    expect(chat.renderedPendingTexts(history)).toEqual(['run the tests'])

    const stopped = [...history, userTurn('m1', 'run the tests', 1000)]
    await chat.update(stopped)
    expect(chat.drafts.state.pending).toEqual([])
    expect(chat.renderedPendingTexts(stopped)).toEqual([])

    const resent = [...stopped, userTurn('m2', 'run the tests', 5000)]
    await chat.update(resent)
    expect(chat.drafts.state.pending).toEqual([])
    expect(chat.renderedPendingTexts(resent)).toEqual([])
  })

  it('still retires each bubble on its own when the sends do not glue', async () => {
    const history = [assistantTurn('m1', 'ready', 1000)]
    const chat = await mountChat(history)
    chat.send('run the tests', 'again')

    await chat.update([
      ...history,
      userTurn('m2', 'run the tests', 5000),
      userTurn('m3', 'again', 5100)
    ])
    expect(chat.drafts.state.pending).toEqual([])
  })

  it('keeps the second bubble when only the first send has echoed', async () => {
    const history = [assistantTurn('m1', 'ready', 1000)]
    const chat = await mountChat(history)
    chat.send('run the tests', 'again')

    const partial = [...history, userTurn('m2', 'run the tests', 5000)]
    await chat.update(partial)
    expect(chat.pendingTexts()).toEqual(['again'])
    expect(chat.renderedPendingTexts(partial)).toEqual(['again'])
  })

  // The first authoritative read rebases a hydration-time send: history arriving with it is not
  // the send's own glue, but everything after it can be.
  describe('sends issued while the transcript is still hydrating', () => {
    const loadedHistory = [userTurn('m1', 'run the tests again', 1000)]

    it('keeps both bubbles when the loaded history only looks like their glue', async () => {
      const chat = await mountChat([], true)
      chat.send('run the tests', 'again')

      await chat.update(loadedHistory)
      expect(chat.pendingTexts()).toEqual(['run the tests', 'again'])
      expect(chat.renderedPendingTexts(loadedHistory)).toEqual(['run the tests', 'again'])
    })

    it('retires both bubbles once their glued row lands after hydration', async () => {
      const chat = await mountChat([], true)
      chat.send('run the tests', 'again')
      await chat.update(loadedHistory)

      const glued = [...loadedHistory, userTurn('m2', 'run the tests again', 5000)]
      await chat.update(glued)
      expect(chat.drafts.state.pending).toEqual([])
      expect(chat.renderedPendingTexts(glued)).toEqual([])
    })

    it('retires a hydration-time send on its own exact echo', async () => {
      const chat = await mountChat([], true)
      chat.send('run the tests')
      await chat.update(loadedHistory)
      expect(chat.pendingTexts()).toEqual(['run the tests'])

      await chat.update([...loadedHistory, userTurn('m2', 'run the tests', 5000)])
      expect(chat.drafts.state.pending).toEqual([])
    })

    it('stops barring a later pair from gluing once its own echo lands', async () => {
      const chat = await mountChat([], true)
      chat.send('hold this')
      await chat.update(loadedHistory)
      chat.send('fix the', 'bug')

      await chat.update([
        ...loadedHistory,
        userTurn('m2', 'hold this', 5000),
        userTurn('m3', 'fix the bug', 5100)
      ])
      expect(chat.drafts.state.pending).toEqual([])
    })

    // Its own echo cannot be told from an identical older prompt; claiming the row is the
    // lesser evil than a bubble that never clears and a run that can never glue again.
    it('retires a hydration-time send whose echo arrives with the read', async () => {
      const chat = await mountChat([], true)
      chat.send('run the tests')

      await chat.update([
        userTurn('m1', 'run the tests', 1000),
        assistantTurn('m2', 'passed', 1100)
      ])
      expect(chat.drafts.state.pending).toEqual([])
    })

    it('retires a hydration-time send after a reconnect delivered the read late', async () => {
      const chat = await mountChat([], true)
      chat.send('run the tests')
      await chat.update([], true)

      const afterReconnect = [
        userTurn('m1', 'run the tests', 5000),
        assistantTurn('m2', 'ok', 5100)
      ]
      await chat.update(afterReconnect)
      expect(chat.drafts.state.pending).toEqual([])

      await chat.update([...afterReconnect, assistantTurn('m3', 'all green', 6000)])
      expect(chat.drafts.state.pending).toEqual([])
    })

    // Sends made across a reconnect own a boundary in the retained history; rebasing them onto
    // the next read would push it past their own glued row.
    it('retires a pair sent across a reconnect whose glued row arrives with the read', async () => {
      const retained = [userTurn('m1', 'earlier prompt', 1000), assistantTurn('m2', 'sure', 1100)]
      const chat = await mountChat(retained)
      await chat.update(retained, true)
      chat.send('run the tests', 'again')

      const settled = [...retained, userTurn('m3', 'run the tests again', 5000)]
      await chat.update(settled)
      expect(chat.drafts.state.pending).toEqual([])
      expect(chat.renderedPendingTexts(settled)).toEqual([])
    })

    // An image entry retires only by binding its preview.
    it('retires a photo whose image echo arrives with the read', async () => {
      const chat = await mountChat([], true)
      act(() => {
        chat.drafts.state.acceptSend(chat.drafts.capture(''), '', ['file:///new.png'])
      })

      await chat.update([
        assistantTurn('m1', 'ready', 1000),
        userTurn('m2', '[Image: source: /tmp/new.png]', 5000)
      ])
      expect(chat.drafts.state.pending).toEqual([])
      expect(chat.drafts.state.imagePreviewsByMessageId).toEqual({ m2: ['file:///new.png'] })
    })

    it('leaves a later pair able to glue after the late read resolved the first send', async () => {
      const chat = await mountChat([], true)
      chat.send('run the tests')
      const afterReconnect = [userTurn('m1', 'run the tests', 5000)]
      await chat.update(afterReconnect)
      expect(chat.drafts.state.pending).toEqual([])

      chat.send('fix the', 'bug')
      const glued = [...afterReconnect, userTurn('m2', 'fix the bug', 6000)]
      await chat.update(glued)
      expect(chat.drafts.state.pending).toEqual([])
      expect(chat.renderedPendingTexts(glued)).toEqual([])
    })
  })

  // A failed read leaves `messages` empty because history is unknown, not because it is empty.
  describe('sends issued before any read settled', () => {
    const olderIdentical = [userTurn('m1', 'fix the bug', 1000), assistantTurn('m2', 'fixed', 1100)]

    it('keeps both bubbles when the late read carries only an older glue-alike', async () => {
      const chat = await mountChat([], false, false)
      chat.send('fix the', 'bug')

      await chat.update(olderIdentical)
      expect(chat.pendingTexts()).toEqual(['fix the', 'bug'])
      expect(chat.renderedPendingTexts(olderIdentical)).toEqual(['fix the', 'bug'])
    })

    it('still retires them once their own glued row lands', async () => {
      const chat = await mountChat([], false, false)
      chat.send('fix the', 'bug')
      await chat.update(olderIdentical)

      await chat.update([...olderIdentical, userTurn('m3', 'fix the bug', 5000)])
      expect(chat.drafts.state.pending).toEqual([])
    })
  })
})
