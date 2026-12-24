import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import { withNativeChatReply } from '../../shared/native-chat-reply'
import { bindAvatarLaunch } from './avatar-launch-binding'
import { avatarConversationContinuity } from './avatar-conversation-continuity'
import { buildTurnScope } from './avatar-turn-scope'
import { userTurnText } from './avatar-turn-reading'
import {
  createQueuedMessageTestRig,
  eventually,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestMessage
} from '../native-chat/agent-session-wire/structured-agent-session-host-test-data'

const YES = 'Yes, go ahead with that small change.'
const OFFER = `I've closed the pinning issue you approved, and pinning needs no check, so I'm setting up second-Claude checks for the other three jobs.

Pando can already pin a worktree; it's called locking. The builder tried it on a demo repo: clean and reap left a locked worktree alone even with --force, and pando remove --force refused it. So nothing was built, and WRK4-34 is closed as already there.

node ~/.local/share/workday-digest/pando/bin/run.js lock feature/login # pin
node ~/.local/share/workday-digest/pando/bin/run.js unlock feature/login # unpin

Plain list doesn't show the lock; list --verbose does. Adding it to plain list would be a small change if you want it.

No Codex today: the three remaining jobs (distance sorting, hiding merged worktrees and the Pando setting) each get a second Claude as checker, started once its pull request is up. I won't start any Codex.`
const REPORTS = `Three answers are back.

Runewright range on hover: already there, so no work.

ShopScout demo: 3 made-up vacuum offers. Nothing was created or changed.

Pando reap help: you're right. It only says reap removes expired temporary worktrees "that are safe to remove". These are the drafted lines:
Keeps the main checkout and any worktree that is not ephemeral, not past its TTL,
locked, has uncommitted or untracked files, or contains another worktree.
By default also keeps detached HEADs and branches not merged into the target
branch (reap.requireMerged). A worktree that can't be checked is kept.
A reaped worktree is deleted with its git-ignored files. Its branch is deleted
only if \`git branch -d\` allows it.
Note that ignored files are deleted along with a reaped worktree, apart from .memsearch notes, which are copied out first. Should I have these lines added?`

let rig: QueuedMessageTestRig

beforeEach(async () => {
  rig = await createQueuedMessageTestRig()
  bindAvatarLaunch({
    profileFor: () => null,
    isAvatarSession: (id) => id === SESSION,
    observeInit: () => {}
  })
})
afterEach(async () => {
  bindAvatarLaunch(null)
  await rig.dispose()
})

async function assistant(recordId: string, text: string, child = false): Promise<void> {
  const journal = rig.host.collaboratorsForTests().sessions.get(SESSION)?.journal
  if (!journal) {
    throw new Error('Missing journal')
  }
  await journal.appendItem(
    { provider: 'legacy', agent: 'codex', sessionId: SESSION, recordId },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE, ...(child ? { agentId: 'child' } : {}) }
  )
}

async function queuedReply(
  intervening?: { text: string; child?: boolean; started?: string },
  offer = OFFER,
  reply = YES
) {
  const working = await rig.workingSend()
  await assistant('turn-41', offer)
  if (intervening?.started) {
    await assistant('turn-42', intervening.started)
  }
  const queued = rig.send(reply, 'queue-if-active')
  expect(await queued.result).toMatchObject({ ok: true, value: { queued: { state: 'waiting' } } })
  if (intervening) {
    await assistant('turn-42', intervening.text, intervening.child)
  }
  await rig.settleAccepted(working, 'reports')
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
  const handoffId = await rig.handoffId(queued.id)
  const dispatched = rig.dispatch.mock.calls.find(
    ([input]) => input.clientMessageId === handoffId
  )?.[0]
  if (!dispatched) {
    throw new Error('Missing dispatched reply')
  }
  return { handoffId, dispatched }
}

describe('queued avatar answers at provider handover', () => {
  it('carries the earlier offer without giving its projects scope or adding it to the person’s history', async () => {
    const { handoffId, dispatched } = await queuedReply({ text: REPORTS })
    const providerText = dispatched.body.blocks
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
    expect(providerText).toContain('<avatar-reply-context>')
    expect(providerText).toContain(
      'Adding it to plain list would be a small change if you want it.'
    )
    expect(providerText).not.toContain('Should I have these lines added?')
    expect(dispatched.body.blocks.at(-1)).toEqual({ type: 'text', text: YES })
    const page = await rig.host.journalSnapshot(SESSION)
    const read = userTurnText(page, { userItemId: agentJournalSubmissionKey(handoffId) }, handoffId)
    expect(read).toEqual({ userText: YES, screenContext: null })
    const scope = await buildTurnScope(
      { turnId: 'yes', origin: 'user', batchId: null, batchTargetKeys: [], ...read },
      {
        hostIds: () => ['local'],
        rpc: {
          isPairedHost: () => false,
          pairedHostIds: () => [],
          call: async (_host, method) =>
            method === 'repo.list'
              ? { repos: [{ id: 'pando', displayName: 'Pando' }] }
              : method === 'project.list'
                ? { projects: [] }
                : { worktrees: [] }
        }
      }
    )
    expect(scope.repoIds).not.toContain('pando')
    const continuity = await avatarConversationContinuity(rig.host, SESSION)
    expect(continuity).toContain(YES)
    expect(continuity).not.toContain('<avatar-reply-context>')
    expect(continuity.match(/Adding it to plain list would be a small change/g)).toHaveLength(1)
  })

  it('does not quote a running report whose question streamed in after the yes', async () => {
    const { dispatched } = await queuedReply({ text: REPORTS, started: 'Three answers are back.' })
    const providerText = JSON.stringify(dispatched.body)
    expect(providerText).toContain(
      'Adding it to plain list would be a small change if you want it.'
    )
    expect(providerText).not.toContain('Should I have these lines added?')
  })

  it('leaves an idle send unchanged even after an earlier offer', async () => {
    const working = await rig.workingSend()
    await assistant('turn-41', OFFER)
    await rig.settleAccepted(working, 'offer')
    const sent = rig.send(YES, 'queue-if-active')
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
    expect(rig.dispatch.mock.calls[1]?.[0].body).toEqual(hostTestMessage(YES))
  })

  it.each([undefined, { text: REPORTS, child: true }])(
    'does not repeat context with no newer parent answer (%j)',
    async (intervening) => {
      const { dispatched } = await queuedReply(intervening)
      expect(dispatched.body).toEqual(hostTestMessage(YES))
    }
  )

  it('preserves a reply the person explicitly chose', async () => {
    const reply = withNativeChatReply(YES, { author: 'Avatar', excerpt: OFFER })
    const { dispatched } = await queuedReply({ text: REPORTS }, OFFER, reply)
    expect(dispatched.body).toEqual(hostTestMessage(reply))
  })

  it('leaves other chats unchanged', async () => {
    bindAvatarLaunch(null)
    const { dispatched } = await queuedReply({ text: REPORTS })
    expect(dispatched.body).toEqual(hostTestMessage(YES))
  })

  it('keeps the actual yes in clear continuity after a report longer than the field limit', async () => {
    const { handoffId } = await queuedReply({ text: REPORTS }, `${OFFER.repeat(20)}${OFFER}`)
    const continuity = await avatarConversationContinuity(rig.host, SESSION)
    const userLine = continuity
      .split('\n')
      .find((line) => line.includes(agentJournalSubmissionKey(handoffId)))
    expect(userLine).toContain(YES)
    expect(userLine).not.toContain('Pando')
    expect(userLine).not.toContain('truncated')
  })
})
