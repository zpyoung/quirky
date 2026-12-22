import { beforeEach, describe, expect, it } from 'vitest'
import { projectStructuredAgentSessionMessages } from '../../../src/shared/structured-agent-session-message-projection'
import { resetMobileNativeChatDraftStoreForTests } from './mobile-native-chat-draft-store'
import { mountDrafts, userTurn } from './mobile-native-chat-drafts.test-fixture'

const launchDraft = 'issue link'

/** A tab that mounted before the host published its launch draft, which then arrives. */
async function mountSeeded(tabId = 'a') {
  const drafts = await mountDrafts({ tabId })
  await drafts.show({ tabId, launchDraft })
  expect(drafts.state.composerText).toBe(launchDraft)
  return drafts
}

describe('useMobileNativeChatDrafts launch draft', () => {
  beforeEach(() => {
    resetMobileNativeChatDraftStoreForTests()
  })

  it('prefills the composer from a host launch draft exactly once', async () => {
    const url = 'https://github.com/o/r/issues/12'
    const drafts = await mountDrafts()
    await drafts.show({ launchDraft: url })
    expect(drafts.state.composerText).toBe(url)

    drafts.type('')
    await drafts.show({ launchDraft: url })
    expect(drafts.state.composerText).toBe('')
  })

  it('does not resurrect a cleared prefill after the chat screen remounts', async () => {
    const first = await mountDrafts({ launchDraft })
    expect(first.state.composerText).toBe(launchDraft)
    first.type('')
    first.unmount()

    const second = await mountDrafts({ launchDraft })
    expect(second.state.composerText).toBe('')
  })

  it('captures the generation paired with the adopted text', async () => {
    const drafts = await mountDrafts()
    await drafts.show({ launchDraft, launchDraftCreatedAt: 7 })
    expect(drafts.state.readSeededLaunchDraftSeed()).toEqual({ text: launchDraft, createdAt: 7 })
  })

  it('does not overwrite typed composer text with a launch draft', async () => {
    const drafts = await mountDrafts()
    drafts.type('typed first')
    await drafts.show({ launchDraft })
    expect(drafts.state.composerText).toBe('typed first')
  })

  it('declines a launch draft when the transcript already has a user turn', async () => {
    const drafts = await mountDrafts()
    await drafts.show({ messages: [userTurn('m1', 'already sent')], launchDraft })
    expect(drafts.state.composerText).toBe('')
  })

  // A structured chat draws this phone's accepted send before its row lands; that is a user turn.
  it("declines a launch draft once the phone's own accepted send is drawn", async () => {
    const drafts = await mountDrafts()
    const drawn = projectStructuredAgentSessionMessages(
      [],
      [
        {
          clientMessageId: 'sent',
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] },
          queuedAt: 1
        }
      ],
      []
    )
    await drafts.show({ messages: drawn, launchDraft })
    expect(drafts.state.composerText).toBe('')
  })

  it('clears an untouched prefill once a user turn lands, keeping user edits', async () => {
    const drafts = await mountSeeded()
    await drafts.show({ messages: [userTurn('m1', 'sent from the TUI')], launchDraft })
    expect(drafts.state.composerText).toBe('')

    await drafts.show({ tabId: 'b', launchDraft })
    drafts.type('issue link plus my notes')
    await drafts.show({
      tabId: 'b',
      messages: [userTurn('m2', 'sent from the TUI')],
      launchDraft
    })
    expect(drafts.state.composerText).toBe('issue link plus my notes')
  })

  // Neither an in-flight read nor an off-chat tab's empty list says anything about the transcript.
  it.each([
    ['holds the launch draft until the transcript read settles', { transcriptLoading: true }],
    ['holds the seed while the tab is not resolved to chat view', { chatActive: false }]
  ])('%s', async (_name, held) => {
    const drafts = await mountDrafts()
    await drafts.show({ launchDraft, ...held })
    expect(drafts.state.composerText).toBe('')

    // The settled transcript already holds the submitted turn — decline for good.
    await drafts.show({
      launchDraft,
      messages: [userTurn('m1', 'already sent from the TUI')]
    })
    expect(drafts.state.composerText).toBe('')
  })

  it('seeds once the transcript settles empty', async () => {
    const drafts = await mountDrafts()
    await drafts.show({ launchDraft, transcriptLoading: true })
    expect(drafts.state.composerText).toBe('')

    await drafts.show({ launchDraft })
    expect(drafts.state.composerText).toBe(launchDraft)
  })

  it('keeps an adopted prefill when the tab momentarily drops out of the snapshot', async () => {
    const drafts = await mountSeeded()
    // The draft reads as retracted and chat as inactive, but nothing was resolved.
    await drafts.show({ launchDraft: null, chatActive: false })
    expect(drafts.state.composerText).toBe(launchDraft)

    await drafts.show({ launchDraft })
    expect(drafts.state.composerText).toBe(launchDraft)
  })

  it('does not decline another tab’s prefill from the transcript it is still showing', async () => {
    // The first commit on tab b still carries tab a's turns; only transcriptLoading says so.
    const carriedOver = [userTurn('m1', 'sent on a')]
    const drafts = await mountDrafts()
    await drafts.show({ messages: carriedOver })

    await drafts.show({
      tabId: 'b',
      messages: carriedOver,
      launchDraft,
      transcriptLoading: true
    })
    expect(drafts.state.composerText).toBe('')

    await drafts.show({ tabId: 'b', launchDraft })
    expect(drafts.state.composerText).toBe(launchDraft)
  })

  it('does not retire an adopted prefill from the transcript it is still showing', async () => {
    const carriedOver = [userTurn('m1', 'sent on a')]
    const drafts = await mountSeeded('b')

    await drafts.show({ messages: carriedOver })
    await drafts.show({
      tabId: 'b',
      messages: carriedOver,
      launchDraft,
      transcriptLoading: true
    })
    expect(drafts.state.composerText).toBe(launchDraft)

    await drafts.show({ tabId: 'b', launchDraft })
    expect(drafts.state.composerText).toBe(launchDraft)
  })

  it('clears an untouched prefill when the host stops publishing the launch draft', async () => {
    const drafts = await mountSeeded()
    await drafts.show({ launchDraft: null })
    expect(drafts.state.composerText).toBe('')
  })
})
