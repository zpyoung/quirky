import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { resetMobileNativeChatDraftStoreForTests } from './mobile-native-chat-draft-store'
import { assistantTurn, mountDrafts, userTurn } from './mobile-native-chat-drafts.test-fixture'

const PHOTO = 'file:///a.jpg'
const GREETING = assistantTurn('a1', 'hi')
const PHOTO_ECHO = userTurn('u1', '[Image: source: /tmp/a.png]')

const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms))

describe('useMobileNativeChatDrafts', () => {
  beforeEach(() => {
    resetMobileNativeChatDraftStoreForTests()
  })

  it('keeps drafts and accepted pending messages on their originating tabs', async () => {
    const drafts = await mountDrafts()
    drafts.type('from a')
    const originA = drafts.capture('from a')
    drafts.clear(originA, 'from a')

    await drafts.show({ tabId: 'b' })
    drafts.type('from b')
    drafts.accept(originA, 'from a')
    expect(drafts.state.composerText).toBe('from b')
    expect(drafts.state.pending).toEqual([])

    await drafts.show({ tabId: 'a' })
    expect(drafts.state.composerText).toBe('')
    expect(drafts.pendingTexts()).toEqual(['from a'])
  })

  it('tracks every composer mutation with a stable route-owned generation', async () => {
    const drafts = await mountDrafts()
    const getter = drafts.state.getComposerEditGeneration
    const initialGeneration = getter()

    drafts.type('typed')
    expect(getter()).toBe(initialGeneration + 1)

    await drafts.show({ tabId: 'b' })
    expect(drafts.state.getComposerEditGeneration).toBe(getter)
    act(() => drafts.state.setComposerText((current) => `${current} dictated`))
    expect(getter()).toBe(initialGeneration + 2)
  })

  it("reports whether a queued card's Edit copy landed, so Edit never deletes text it did not keep", async () => {
    const drafts = await mountDrafts()
    let copied: boolean | undefined
    act(() => {
      copied = drafts.state.appendComposerText('')
    })
    expect(copied).toBe(false)
    act(() => {
      copied = drafts.state.appendComposerText('edited text')
    })
    expect(copied).toBe(true)
    expect(drafts.state.composerText).toBe('edited text')
  })

  it.each([
    { name: 'restores the text on a definite rejection', edits: [], composer: 'ping' },
    {
      name: 'appends a rejected send after edits typed while it was in flight',
      edits: ['newer edit'],
      composer: 'newer edit\n\nping'
    },
    {
      name: 'returns a rejected send even after a newer edit was cleared',
      edits: ['newer edit', ''],
      composer: 'ping'
    }
  ])('$name', async ({ edits, composer }) => {
    const drafts = await mountDrafts()
    drafts.type('ping')
    const origin = drafts.capture('ping')
    drafts.clear(origin, 'ping')
    edits.forEach(drafts.type)
    drafts.restore(origin, 'ping')
    expect(drafts.state.composerText).toBe(composer)
  })

  it('restores a rejected send onto its originating tab only', async () => {
    const drafts = await mountDrafts()
    drafts.type('from a')
    const originA = drafts.capture('from a')
    drafts.clear(originA, 'from a')

    await drafts.show({ tabId: 'b' })
    drafts.type('from b')
    drafts.restore(originA, 'from a')
    expect(drafts.state.composerText).toBe('from b')

    await drafts.show({ tabId: 'a' })
    expect(drafts.state.composerText).toBe('from a')
  })

  it.each([
    ['does not erase newer edits when an older send clears', 'submitted', 'new edit'],
    ['does not erase a whitespace-only newer edit when an older send clears', '/clear', ' /clear']
  ])('%s', async (_name, sent, newer) => {
    const drafts = await mountDrafts()
    drafts.type(sent)
    const origin = drafts.capture(sent)
    drafts.type(newer)
    drafts.clear(origin, sent)
    expect(drafts.state.composerText).toBe(newer)
  })

  it('clears one pending per landed message so duplicate sends are not all dropped', async () => {
    const drafts = await mountDrafts()
    const origin = drafts.capture('ping')
    drafts.accept(origin, 'ping')
    drafts.accept(origin, 'ping')
    expect(drafts.pendingTexts()).toEqual(['ping', 'ping'])

    await drafts.show({ messages: [userTurn('m1', 'ping')] })
    expect(drafts.pendingTexts()).toEqual(['ping'])
  })

  it('keeps an image-only echo through an agent reply, clearing only when the user turn lands', async () => {
    const drafts = await mountDrafts()
    await drafts.show({ messages: [GREETING] })
    drafts.accept(drafts.capture(''), '', [PHOTO])
    // The echo carries the preview thumbnail and has no text to match against.
    expect(drafts.pendingImages()).toEqual([[PHOTO]])

    const replied = [GREETING, assistantTurn('a2', 'nice photo')]
    await drafts.show({ messages: replied })
    expect(drafts.pendingImages()).toEqual([[PHOTO]])

    // Claude records the user's image as an `[Image: source: …]` turn.
    await drafts.show({ messages: [...replied, PHOTO_ECHO] })
    expect(drafts.state.pending).toEqual([])
    expect(drafts.state.imagePreviewsByMessageId).toEqual({ u1: [PHOTO] })
  })

  it("keeps an image-only echo when an unrelated text send's echo lands", async () => {
    const drafts = await mountDrafts()
    await drafts.show({ messages: [GREETING] })
    const textOrigin = drafts.capture('ping')
    const imageOrigin = drafts.capture('')
    drafts.accept(textOrigin, 'ping')
    drafts.accept(imageOrigin, '', [PHOTO])
    expect(drafts.state.pending).toHaveLength(2)

    const echoed = [GREETING, userTurn('u1', 'ping')]
    await drafts.show({ messages: echoed })
    expect(drafts.pendingImages()).toEqual([[PHOTO]])

    await drafts.show({
      messages: [...echoed, userTurn('u2', '[Image: source: /tmp/a.png]')]
    })
    expect(drafts.state.pending).toEqual([])
  })

  // Claude echoes a captioned image send as a source turn plus a caption carrying `[Image #1]`.
  it.each([
    ['reconciles a captioned image echo that carries the [Image #N] marker', '[Image #1] '],
    ['reconciles a captioned image echo with a trailing [Image #N] marker', '']
  ])('%s', async (_name, leading) => {
    const drafts = await mountDrafts()
    await drafts.show({ messages: [GREETING] })
    drafts.accept(drafts.capture('look at this'), 'look at this', [PHOTO])
    expect(drafts.state.pending).toHaveLength(1)

    const caption = leading ? `${leading}look at this` : 'look at this[Image #1]'
    await drafts.show({ messages: [GREETING, PHOTO_ECHO, userTurn('u2', caption)] })
    expect(drafts.state.pending).toEqual([])
    expect(drafts.state.imagePreviewsByMessageId).toEqual({ u2: [PHOTO] })
  })

  it('hands a marker-only image preview to the authoritative user bubble', async () => {
    const drafts = await mountDrafts()
    drafts.accept(drafts.capture(''), '', [PHOTO])

    await drafts.show({ messages: [userTurn('u1', '[Image #1]')] })
    expect(drafts.state.pending).toEqual([])
    expect(drafts.state.imagePreviewsByMessageId).toEqual({ u1: [PHOTO] })
  })

  it('clears image-only echoes one per landed user turn, not all at once', async () => {
    const drafts = await mountDrafts()
    await drafts.show({ messages: [GREETING] })
    const origin = drafts.capture('')
    drafts.accept(origin, '', [PHOTO])
    drafts.accept(origin, '', ['file:///b.jpg'])
    expect(drafts.state.pending).toHaveLength(2)

    await drafts.show({ messages: [GREETING, PHOTO_ECHO] })
    expect(drafts.pendingImages()).toEqual([['file:///b.jpg']])
  })

  it('does not reconcile a repeated send against an older identical turn', async () => {
    const drafts = await mountDrafts()
    const old = userTurn('old', 'ping')
    await drafts.show({ messages: [old] })
    drafts.send('ping')

    const working = [old, assistantTurn('other', 'working')]
    await drafts.show({ messages: working })
    expect(drafts.pendingTexts()).toEqual(['ping'])

    await drafts.show({ messages: [...working, userTurn('new', 'ping')] })
    expect(drafts.state.pending).toEqual([])
  })

  it('does not erase newer edits when an unconfirmed send lands', async () => {
    const drafts = await mountDrafts()
    drafts.type('submitted')
    drafts.hold(drafts.capture('submitted'), 'submitted', vi.fn())
    drafts.type('new edit')

    await drafts.show({ messages: [userTurn('m1', 'submitted')] })
    expect(drafts.state.composerText).toBe('new edit')
  })

  it('preserves first-send images through session assignment and transcript replacement', async () => {
    const drafts = await mountDrafts()
    await drafts.show({ sessionId: null })
    const images = [PHOTO, 'file:///b.jpg', 'file:///c.jpg']
    drafts.type('look')

    const origin = drafts.capture('look')
    expect(origin).toMatchObject({ pendingKey: null })
    drafts.clear(origin, 'look')
    drafts.accept(origin, 'look', images)
    expect(drafts.state.composerText).toBe('')
    expect(drafts.pendingImages()).toEqual([images])

    await drafts.show({ sessionId: 'assigned' })
    expect(drafts.pendingImages()).toEqual([images])

    const sources = ['a', 'b', 'c'].map((file, index) =>
      userTurn(`source-${index + 1}`, `[Image: source: /tmp/${file}.png]`)
    )
    await drafts.show({ sessionId: 'assigned', messages: sources })
    expect(drafts.pendingImages()).toEqual([images])

    await drafts.show({
      sessionId: 'assigned',
      messages: [...sources, userTurn('prompt', '[Image #1] [Image #2] [Image #3] look')]
    })
    expect(drafts.state.pending).toEqual([])
    expect(drafts.state.imagePreviewsByMessageId).toEqual({ prompt: images })
  })

  describe('unconfirmed sends', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it('keeps the composer clear when the echo lands after the unconfirmed deadline', async () => {
      const drafts = await mountDrafts()
      drafts.type('ping')
      const origin = drafts.capture('ping')
      drafts.clear(origin, 'ping')
      drafts.hold(origin, 'ping', vi.fn())
      expect(drafts.state.composerText).toBe('')

      // A relay drop can stall the transcript past the deadline.
      advance(25_000)
      await drafts.show({ messages: [userTurn('m1', 'ping')] })
      expect(drafts.state.composerText).toBe('')
    })

    it('stays quiet when an unconfirmed send lands in the transcript', async () => {
      const drafts = await mountDrafts()
      const onUnconfirmed = vi.fn()
      drafts.hold(drafts.capture('ping'), 'ping', onUnconfirmed)

      await drafts.show({ messages: [userTurn('m1', 'ping')] })
      advance(30_000)
      expect(onUnconfirmed).not.toHaveBeenCalled()
    })

    it('reconciles an image-only unconfirmed send against the next user turn (no false warning)', async () => {
      const drafts = await mountDrafts()
      await drafts.show({ messages: [GREETING] })
      // Empty text can only reconcile against a new user turn, never an agent reply.
      const onUnconfirmed = vi.fn()
      drafts.hold(drafts.capture(''), '', onUnconfirmed)

      const replied = [GREETING, assistantTurn('a2', 'ok')]
      await drafts.show({ messages: replied })
      await drafts.show({ messages: [...replied, userTurn('u1', '')] })
      advance(30_000)
      expect(onUnconfirmed).not.toHaveBeenCalled()
    })

    it('registers no deadline when the transcript echo beat the ambiguous RPC rejection', async () => {
      const drafts = await mountDrafts()
      const origin = drafts.capture('ping')
      const onUnconfirmed = vi.fn()
      await drafts.show({ messages: [userTurn('m1', 'ping')] })
      drafts.hold(origin, 'ping', onUnconfirmed)

      expect(vi.getTimerCount()).toBe(0)
      advance(30_000)
      expect(onUnconfirmed).not.toHaveBeenCalled()
    })

    it('surfaces uncertainty when no echo lands before the deadline', async () => {
      const drafts = await mountDrafts()
      const onUnconfirmed = vi.fn()
      drafts.hold(drafts.capture('ping'), 'ping', onUnconfirmed)

      advance(19_999)
      expect(onUnconfirmed).not.toHaveBeenCalled()
      advance(1)
      expect(onUnconfirmed).toHaveBeenCalledTimes(1)
    })

    it.each<{
      name: string
      before: NativeChatMessage[]
      sessionId?: string
      after: NativeChatMessage[]
    }>([
      {
        name: 'does not confirm an unconfirmed send against an older identical turn',
        before: [userTurn('old', 'ping')],
        after: [userTurn('old', 'ping'), assistantTurn('other', 'working')]
      },
      {
        name: 'does not confirm an unconfirmed send when pagination prepends an older identical turn',
        before: [assistantTurn('anchor', 'working')],
        after: [userTurn('older', 'ping'), assistantTurn('anchor', 'working')]
      },
      {
        name: 'does not confirm an old session send from an identical turn in its replacement',
        before: [],
        sessionId: 'replacement',
        after: [userTurn('replacement-message', 'ping')]
      }
    ])('$name', async ({ before, sessionId, after }) => {
      const drafts = await mountDrafts()
      await drafts.show({ messages: before })
      drafts.type('ping')
      const onUnconfirmed = vi.fn()
      drafts.hold(drafts.capture('ping'), 'ping', onUnconfirmed)

      await drafts.show({ sessionId, messages: after })
      expect(drafts.state.composerText).toBe('ping')
      advance(30_000)
      expect(onUnconfirmed).toHaveBeenCalledTimes(1)
    })

    it('requires one new transcript echo per repeated unconfirmed send', async () => {
      const drafts = await mountDrafts()
      drafts.type('ping')
      const origin = drafts.capture('ping')
      const firstUnconfirmed = vi.fn()
      const secondUnconfirmed = vi.fn()
      drafts.hold(origin, 'ping', firstUnconfirmed)
      drafts.hold(origin, 'ping', secondUnconfirmed)

      await drafts.show({ messages: [userTurn('echo-1', 'ping')] })
      advance(30_000)
      expect(firstUnconfirmed).not.toHaveBeenCalled()
      expect(secondUnconfirmed).toHaveBeenCalledTimes(1)
    })

    it('does not retain a deadline when an ambiguous send settles after unmount', async () => {
      const drafts = await mountDrafts()
      const origin = drafts.capture('ping')
      const holdUnconfirmedSend = drafts.state.holdUnconfirmedSend
      const onUnconfirmed = vi.fn()
      drafts.unmount()

      act(() => holdUnconfirmedSend(origin, 'ping', onUnconfirmed))
      expect(vi.getTimerCount()).toBe(0)
      advance(30_000)
      expect(onUnconfirmed).not.toHaveBeenCalled()
    })
  })
})
