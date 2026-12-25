// A person's answer to a decision card, over the real host, journal and queue: one answer wins
// however it is submitted, its message is kept with it, and a refusal leaves the chat alone.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inspect } from 'node:util'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../../../shared/agent-session-journal-types'
import { INTERACTIVE_VIEW_EXAMPLES } from '../../../../shared/view-spec/view-spec-catalog-interaction'
import { AGENT_SESSION_SWITCH_HARNESS_METHOD } from '../../../../shared/rpc-contract/structured-agent-session-switch-params'
import type { ViewReplyResult } from '../../../../shared/view-spec/view-interaction-types'
import { openTestJournalHostDatabase } from '../../../native-chat/agent-session-journal/journal-host-database-test-support'
import { NOTHING_WORKS } from '../../../native-chat/consult/lead-replacement.test-support'
import type { AgentSessionJournal } from '../../../native-chat/agent-session-journal/journal-store'
import { JournalViewReplyAcceptor } from '../../../native-chat/agent-session-journal/journal-view-reply-acceptance'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import {
  createQueuedMessageTestRig,
  eventually,
  QUEUED_RIG_CALLER as CALLER,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/structured-agent-session-queued-message-rig.test-fixture'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import { visualIdentity } from '../../../native-chat/agent-session-wire/structured-agent-session-visuals'
import {
  DESKTOP_OWNER,
  journaledViews,
  openView,
  PASSIVE_VIEW_SPEC,
  PHONE_OWNER,
  readView,
  replyToView,
  viewCallContext,
  viewOperationId,
  writeView
} from './structured-agent-session-view-calls.test-fixture'

const DECISION = INTERACTIVE_VIEW_EXAMPLES.action
const FORM = INTERACTIVE_VIEW_EXAMPLES.form
const KEEP_TEXT = 'My answer to "Shrink the login bundle": Keep it'
const PENDING_APPROVAL = {
  kind: 'approval',
  title: 'Allow the tool?',
  detail: null,
  options: [{ id: 'allow', label: 'Allow' }],
  resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
} as const satisfies AgentJournalItemBody

let rig: QueuedMessageTestRig
let takesAnswers: boolean

beforeEach(async () => {
  takesAnswers = true
  rig = await createQueuedMessageTestRig({
    takesViewAnswers: () => takesAnswers,
    restartable: true,
    rewind: async () => ({ ok: true })
  })
  setStructuredAgentSessionHost(rig.host)
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  await rig.dispose()
})

const keep = (viewId: string, expectedVersion = 1) => ({
  viewId,
  expectedVersion,
  actionId: 'keep',
  values: {}
})
const lazyLoad = (viewId: string) => ({ ...keep(viewId), actionId: 'lazy-load' })

function journal(): AgentSessionJournal {
  const open = rig.host.collaboratorsForTests().sessions.get(SESSION)?.journal
  if (!open) {
    throw new Error('the conversation is not open')
  }
  return open
}

const fence = () => rig.store.getRecord(SESSION)?.lease.runtimeFence ?? 0
const db = () => openTestJournalHostDatabase(rig.root).db

/** Rows a provider or the host wrote, beside the chat's own. */
const appendRow = (id: string, body: AgentJournalItemBody) =>
  journal().appendItem({ provider: 'quirky', clientMessageId: id }, body, {
    fence: fence(),
    turnScope: AGENT_JOURNAL_THREAD_SCOPE
  })

/** What the agent was handed that answers a view. */
function deliveredAnswers(): string[] {
  return rig.dispatch.mock.calls
    .map(([{ body }]) =>
      body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
    )
    .filter((text) => text.startsWith('My answer to'))
}

/** Every trace an answer leaves in the chat: its message, its card, and the view that holds it. */
async function answersInChat() {
  const { items } = await rig.host.journalSnapshot(SESSION)
  const views = await journaledViews(rig.host)
  return {
    messages: items.filter((item) => item.body.kind === 'message' && item.body.answersView).length,
    cards: (await rig.drafts()).length,
    answered: views.filter((view) => view.interaction?.reply).length
  }
}
const NO_ANSWER = { messages: 0, cards: 0, answered: 0 }

async function settledSend(text: string, turn: string): Promise<string> {
  const { id, result } = rig.send(text)
  expect(await result).toMatchObject({ ok: true })
  await eventually(async () => expect((await rig.submission(id))?.handedOverAt).toBeDefined())
  await rig.settleAccepted(id, turn)
  return id
}

async function clearChat(): Promise<void> {
  const fields = { command: 'clear' as const }
  const cleared = await rig.host.conversationCommand(CALLER, {
    ...fields,
    envelope: rig.envelope(fields, 'agentSession.conversationCommand', hostTestOperationId())
  })
  expect(cleared).toMatchObject({ ok: true })
}

describe('one answer wins', () => {
  it('between a desktop and a phone, and the other reads the answer that did', async () => {
    const viewId = await openView(DECISION)

    const results = await Promise.all([
      replyToView(keep(viewId), { as: DESKTOP_OWNER }),
      replyToView(lazyLoad(viewId), { as: PHONE_OWNER })
    ])

    const won = results.find((each) => each.ok)
    const lost = results.find((each) => !each.ok)
    expect(won).toMatchObject({ replayed: false, reply: { viewVersion: 1, fields: [] } })
    expect(lost).toMatchObject({ reason: 'answered', reply: won?.reply })
    await eventually(() =>
      expect(deliveredAnswers()).toEqual([
        `My answer to "Shrink the login bundle": ${won?.reply?.actionLabel}`
      ])
    )
    expect(await answersInChat()).toEqual({ messages: 1, cards: 0, answered: 1 })
  })

  it('and its operation id reads it back anywhere, but never carries another answer', async () => {
    const viewId = await openView(DECISION)
    const operationId = viewOperationId()
    const first = await replyToView(keep(viewId), { operationId })

    const retried = await replyToView(keep(viewId), { operationId, as: PHONE_OWNER })
    const changed = await replyToView(lazyLoad(viewId), { operationId })

    expect(first).toMatchObject({ ok: true, replayed: false, reply: { messageId: operationId } })
    expect(retried).toMatchObject({ ok: true, replayed: true, reply: first.reply })
    expect(changed).toEqual({ ok: false, reason: 'operation-conflict' })
    await eventually(() => expect(deliveredAnswers()).toEqual([KEEP_TEXT]))
    expect(await answersInChat()).toEqual({ messages: 1, cards: 0, answered: 1 })
  })

  const RETITLE = { patch: { ops: [{ op: 'replace', path: '/title', value: 'x' }] } }

  it.each([
    ['idle', 'patch', RETITLE, 'stale-version'],
    ['idle', 'close', {}, 'closed'],
    // the message would wait as a card, which the same transaction holds
    ['working', 'patch', RETITLE, 'stale-version'],
    ['working', 'close', {}, 'closed']
  ] as const)(
    'or none does in an %s chat, when a %s lands between the check and the write',
    async (chat, verb, fields, reason) => {
      const viewId = await openView(DECISION)
      if (chat === 'working') {
        await rig.workingSend()
      }
      const accept = JournalViewReplyAcceptor.prototype.accept
      vi.spyOn(JournalViewReplyAcceptor.prototype, 'accept').mockImplementationOnce(async function (
        this: JournalViewReplyAcceptor,
        ...args
      ) {
        await writeView(verb, { viewId, expectedVersion: 1, ...fields })
        return accept.apply(this, args)
      })

      expect(await replyToView(keep(viewId))).toEqual({ ok: false, reason })
      expect(await answersInChat()).toEqual(NO_ANSWER)
      expect((await journaledViews(rig.host))[0]?.version).toBe(2)
    }
  )
})

describe('the message that carries it', () => {
  it('is plain text in the wording the person saw', async () => {
    const viewId = await openView(FORM)

    await replyToView({
      viewId,
      expectedVersion: 1,
      actionId: 'submit',
      values: { channel: 'beta', 'bake-days': 3 }
    })

    await eventually(() =>
      expect(deliveredAnswers()).toEqual([
        'My answer to "Release settings": Use these settings\n\n- Which channel? Beta\n- Days to bake? 3'
      ])
    )
  })

  it('waits behind a running turn, is sent once, and a refusal or a resend never reopens it', async () => {
    const viewId = await openView(DECISION)
    const operationId = viewOperationId()
    const working = await rig.workingSend()
    const delivery = async () => (await replyToView(keep(viewId), { operationId })).delivery

    expect(await delivery()).toBe('queued')
    expect(await rig.drafts()).toEqual([{ messageId: operationId, state: 'waiting' }])

    await rig.settleAccepted(working, 'working')
    await eventually(async () => expect(await delivery()).toBe('sending'))
    await eventually(() => expect(deliveredAnswers()).toEqual([KEEP_TEXT]))
    await rig.settleRejected(await rig.handoffId(operationId), 'provider refused it')
    await eventually(async () => expect(await delivery()).toBe('failed'))
    expect(await replyToView(lazyLoad(viewId))).toMatchObject({
      reason: 'answered',
      reply: { actionId: 'keep' },
      delivery: 'failed'
    })

    expect(await rig.sendNow(operationId)).toMatchObject({ ok: true })
    await eventually(() => expect(deliveredAnswers()).toEqual([KEEP_TEXT, KEEP_TEXT]))
    await rig.settleAccepted(await rig.handoffId(operationId), 'resent')
    expect(await delivery()).toBe('sent')
  })

  it("is held by a Stop with the rest of the queue, and sent once by the person's Resume", async () => {
    const viewId = await openView(DECISION)
    const operationId = viewOperationId()
    const working = await rig.workingSend()
    await replyToView(keep(viewId), { operationId })

    expect(await rig.stop()).toMatchObject({ ok: true })
    await rig.settleAccepted(working, 'stopped')

    await eventually(async () => expect(await rig.queuePause()).toEqual({ reason: 'stopped' }))
    expect(await replyToView(keep(viewId), { operationId })).toMatchObject({
      replayed: true,
      delivery: 'queued'
    })
    expect(deliveredAnswers()).toEqual([])
    expect(await rig.resume()).toMatchObject({ ok: true })
    await eventually(() => expect(deliveredAnswers()).toEqual([KEEP_TEXT]))
  })

  it('runs on the live agent’s choices after a switch', async () => {
    const claudePick = { model: 'sonnet', effort: 'high' }
    const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/fixture/claude' }
    const viewId = await openView(DECISION)
    const operationId = viewOperationId()
    const working = await rig.workingSend()
    expect(await replyToView(keep(viewId), { operationId })).toMatchObject({ delivery: 'queued' })
    await rig.stop()
    await rig.settleAccepted(working, 'stopped')

    const fields = {
      agent: 'claude',
      options: claudePick,
      interrupt: 'none' as const,
      carryPrompts: true
    }
    const envelope = {
      ...rig.envelope(fields, AGENT_SESSION_SWITCH_HARNESS_METHOD, hostTestOperationId()),
      expectedRuntimeFence: fence()
    }
    expect(
      await rig.host.switchHarness(
        CALLER,
        { envelope, ...fields },
        { resolveAccountHome: async () => claudeHome, accountHomeResolves: async () => true }
      )
    ).toMatchObject({ status: 'switched' })

    expect(await rig.resume()).toMatchObject({ ok: true })
    await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
    expect(rig.dispatch.mock.lastCall?.[0].body.blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: expect.stringContaining(KEEP_TEXT) })
      ])
    )
    expect((await rig.handoff(operationId))?.options).toEqual(claudePick)
    expect(rig.dispatch.mock.lastCall?.[0].executionOptions).toEqual(claudePick)
  })

  it('stays the answer when its card is deleted', async () => {
    const viewId = await openView(DECISION)
    await rig.workingSend()
    const operationId = viewOperationId()
    await replyToView(keep(viewId), { operationId })

    expect(await rig.deleteQueued(operationId)).toMatchObject({ ok: true })

    expect(await replyToView(keep(viewId), { operationId })).toMatchObject({
      ok: true,
      delivery: 'canceled'
    })
    expect(await replyToView(lazyLoad(viewId))).toMatchObject({
      reason: 'answered',
      delivery: 'canceled'
    })
    expect(deliveredAnswers()).toEqual([])
  })

  it('joins a running debate without starting a turn', async () => {
    const viewId = await openView(DECISION)
    rig.host.consultLifecycle = {
      beforeRewind: vi.fn(),
      leadClosed: vi.fn(),
      replacement: NOTHING_WORKS,
      debateRunning: () => true
    }

    expect(await replyToView(keep(viewId))).toMatchObject({ ok: true, delivery: 'sent' })

    // a later ordinary send runs the delivery loop, which hands over only that one
    rig.host.consultLifecycle = null
    await settledSend('after the debate', 'after')
    expect(deliveredAnswers()).toEqual([])
    expect(await answersInChat()).toEqual({ messages: 1, cards: 0, answered: 1 })
  })

  it('answers no pending approval: it waits as a card until the approval is settled', async () => {
    const viewId = await openView(DECISION)
    await appendRow('approval-1', PENDING_APPROVAL)

    expect(await replyToView(keep(viewId))).toMatchObject({ ok: true, delivery: 'queued' })

    const { items } = await rig.host.journalSnapshot(SESSION)
    expect(items.map(({ body }) => body)).toContainEqual(PENDING_APPROVAL)
    expect(await rig.drafts()).toHaveLength(1)
    expect(deliveredAnswers()).toEqual([])
  })
})

describe('when the host stops', () => {
  it.each(['idle', 'working'] as const)(
    'before the write commits in an %s chat, nothing is kept and the same answer can be sent again',
    async (chat) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const viewId = await openView(DECISION)
      if (chat === 'working') {
        await rig.workingSend()
      }
      const operationId = viewOperationId()
      // the receipt is the transaction's last write, so the view, message and card are already in it
      db().exec(
        "CREATE TRIGGER cut_reply BEFORE INSERT ON agent_session_command_receipts WHEN NEW.method = 'agentSession.view.reply' BEGIN SELECT RAISE(ABORT, 'cut'); END"
      )
      expect(await replyToView(keep(viewId), { operationId })).toMatchObject({
        ok: false,
        reason: 'session-refused'
      })
      expect(await answersInChat()).toEqual(NO_ANSWER)
      db().exec('DROP TRIGGER cut_reply')

      expect(await replyToView(keep(viewId), { operationId })).toMatchObject({
        ok: true,
        replayed: false
      })
      expect(await answersInChat()).toEqual({
        messages: chat === 'idle' ? 1 : 0,
        cards: chat === 'idle' ? 0 : 1,
        answered: 1
      })
    }
  )

  /** An answer committed while the agent it asks for stays in its spawn until released. */
  async function answerBeforeHandOff() {
    const viewId = await openView(DECISION)
    await rig.host.close(SESSION, 'evict')
    const starts = rig.starts.mock.calls.length
    const releaseStart = rig.holdNextStart()
    const operationId = viewOperationId()
    expect(await replyToView(keep(viewId), { operationId })).toMatchObject({ ok: true })
    await eventually(() => expect(rig.starts.mock.calls.length).toBeGreaterThan(starts))
    return { viewId, operationId, releaseStart }
  }

  function killHost(): void {
    rig.crashRestartHostProcess()
    setStructuredAgentSessionHost(rig.host)
  }

  it('after the commit and before the hand-off, another device reads one answer, sent once', async () => {
    const { viewId, operationId, releaseStart } = await answerBeforeHandOff()
    const quit = rig.quitRestartHostProcess()
    releaseStart()
    await quit
    expect(deliveredAnswers()).toEqual([])
    setStructuredAgentSessionHost(rig.host)

    const retried = await replyToView(keep(viewId), { operationId, as: PHONE_OWNER })
    const other = await replyToView(lazyLoad(viewId), { as: PHONE_OWNER })

    expect(retried).toMatchObject({ ok: true, replayed: true, delivery: 'queued' })
    expect(other).toMatchObject({ reason: 'answered', reply: { messageId: operationId } })
    expect(await rig.drafts()).toEqual([{ messageId: operationId, state: 'waiting' }])
    expect(await rig.resume()).toMatchObject({ ok: true })
    await eventually(() => expect(deliveredAnswers()).toEqual([KEEP_TEXT]))
    expect(await replyToView(keep(viewId), { operationId })).toMatchObject({ replayed: true })
    expect(deliveredAnswers()).toEqual([KEEP_TEXT])
  })

  it('killed right after the commit, the answer is kept with its message waiting', async () => {
    const { viewId, operationId } = await answerBeforeHandOff()
    killHost()

    expect(await replyToView(keep(viewId), { operationId, as: PHONE_OWNER })).toMatchObject({
      ok: true,
      replayed: true,
      delivery: 'queued'
    })
    expect(await replyToView(lazyLoad(viewId))).toMatchObject({ reason: 'answered' })
    expect(await rig.drafts()).toEqual([{ messageId: operationId, state: 'waiting' }])
  })

  it('killed after the hand-off, the answer is in doubt and never sent again', async () => {
    const viewId = await openView(DECISION)
    const operationId = viewOperationId()
    await replyToView(keep(viewId), { operationId })
    await eventually(() => expect(deliveredAnswers()).toEqual([KEEP_TEXT]))
    killHost()
    const retry = () => replyToView(keep(viewId), { operationId, as: PHONE_OWNER })

    expect(await retry()).toMatchObject({ ok: true, replayed: true, delivery: 'unconfirmed' })
    expect(await replyToView(lazyLoad(viewId))).toMatchObject({ reason: 'answered' })
    expect(await rig.drafts()).toEqual([])
    await rig.settleAccepted(operationId, 'late')
    expect(await retry()).toMatchObject({ delivery: 'sent' })
    expect(deliveredAnswers()).toEqual([KEEP_TEXT])
  })
})

describe('while the host takes no answers from views', () => {
  it('refuses a new one, still shows the view and leaves the person to reply in text', async () => {
    const viewId = await openView(DECISION)
    takesAnswers = false

    expect(await replyToView(keep(viewId))).toEqual({ ok: false, reason: 'unsupported' })
    expect(await answersInChat()).toEqual(NO_ANSWER)
    expect(await readView(viewId)).toMatchObject({
      spec: DECISION,
      interaction: { status: 'available', answerable: false }
    })
    await settledSend('Keep it, please', 'typed')

    takesAnswers = true
    expect(await replyToView(keep(viewId))).toMatchObject({ ok: true })
  })

  it('keeps an earlier answer, and a late retry of it reads it back', async () => {
    const viewId = await openView(DECISION)
    const operationId = viewOperationId()
    const first = await replyToView(keep(viewId), { operationId })
    takesAnswers = false

    expect(await replyToView(keep(viewId), { operationId })).toMatchObject({
      ok: true,
      replayed: true,
      reply: first.reply
    })
    expect(await replyToView(lazyLoad(viewId))).toMatchObject({ reason: 'answered' })
    expect(await answersInChat()).toEqual({ messages: 1, cards: 0, answered: 1 })
  })
})

describe('an answer that is refused leaves the chat as it was', () => {
  async function refused(result: Promise<ViewReplyResult>, reason: string): Promise<void> {
    const answered = await answersInChat()
    expect(await result).toMatchObject({ ok: false, reason })
    expect(answered).toEqual(NO_ANSWER)
    expect(await answersInChat()).toEqual(NO_ANSWER)
    expect(deliveredAnswers()).toEqual([])
  }

  it('for a view this chat never showed, a passive one, or one closed or revised since', async () => {
    const passive = await openView(PASSIVE_VIEW_SPEC)
    const closed = await openView(DECISION)
    await writeView('close', { viewId: closed, expectedVersion: 1 })
    const revised = await openView(DECISION)
    await writeView('update', {
      viewId: revised,
      spec: { ...DECISION, title: 'Newer' },
      expectedVersion: 1
    })

    await refused(replyToView(keep('view-elsewhere')), 'not-found')
    await refused(replyToView(keep(passive)), 'not-interactive')
    await refused(replyToView(keep(closed, 2)), 'closed')
    await refused(replyToView(keep(revised)), 'stale-version')
    await refused(replyToView(keep(revised), { sessionId: 'session-elsewhere' }), 'session-refused')
  })

  it('for a view another chat shows', async () => {
    const elsewhere = 'session-beta'
    const { envelope } = hostTestAttachParams(null)
    const attached = await rig.host.attach(
      CALLER,
      hostTestAttachParams(null, {
        envelope: { ...envelope, sessionId: elsewhere },
        providerHandle: { kind: 'codex', threadId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f61' }
      })
    )
    expect(attached).toMatchObject({ ok: true })
    await writeView('open', { spec: DECISION }, { sessionId: elsewhere })
    const [shown] = await journaledViews(rig.host, elsewhere)
    if (!shown) {
      throw new Error('expected the view')
    }

    await refused(replyToView(keep(shown.viewId)), 'not-found')
    expect(await journaledViews(rig.host, elsewhere)).toEqual([shown])
  })

  it('for an answer the stored view does not offer, without repeating or logging what was typed', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const viewId = await openView(FORM)
    const typed = { channel: 'purple-secret', 'bake-days': 3 }
    const submit = { viewId, expectedVersion: 1, actionId: 'submit', values: typed }

    await refused(replyToView({ ...submit, actionId: 'approve' }), 'unknown-action')
    const invalid = replyToView(submit)
    await refused(invalid, 'invalid-values')

    expect(await invalid).toMatchObject({ errors: [{ path: 'values.channel' }] })
    const logged = inspect(warned.mock.calls, { depth: null })
    expect(logged).toContain("reason: 'invalid-values'")
    expect(logged).toContain('answers: 2')
    expect(inspect([logged, await invalid], { depth: null })).not.toContain('purple-secret')
    expect(logged).not.toContain(viewId)
  })

  it('when the stored spec is no longer whole', async () => {
    const viewId = await openView(DECISION)
    const [view] = await journaledViews(rig.host)
    if (!view) {
      throw new Error('expected the view')
    }
    await journal().appendItem(
      visualIdentity(viewId),
      { ...view, spec: { ...view.spec, truncated: true } },
      { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )

    await refused(replyToView(keep(viewId)), 'spec-unavailable')
  })

  it.each([
    ['the agent that asked', viewCallContext()],
    ['a process that proves no owner', viewCallContext(null)]
  ])('from %s', async (_caller, ctx) => {
    const viewId = await openView(DECISION)

    await expect(replyToView(keep(viewId), { ctx })).rejects.toMatchObject({
      code: 'unauthorized'
    })
    expect(await answersInChat()).toEqual(NO_ANSWER)
  })

  it('once the chat runs on another harness', async () => {
    const viewId = await openView(DECISION)
    expect(await readView(viewId)).toMatchObject({ interaction: { answerable: true } })
    await appendRow('switch-1', {
      kind: 'switch',
      fromAgent: 'codex',
      toAgent: 'claude',
      fromSegmentId: 'segment-1',
      toSegmentId: 'segment-2',
      resumed: false,
      permission: null,
      handoff: { state: 'pending' },
      origin: 'switch'
    })

    await refused(replyToView(keep(viewId)), 'superseded')
    expect(await readView(viewId)).toMatchObject({ interaction: { answerable: false } })
  })

  it('once the chat was cleared', async () => {
    await settledSend('before', 'before')
    const viewId = await openView(DECISION)
    await clearChat()

    await refused(replyToView(keep(viewId)), 'superseded')
  })

  it.each(['the whole chat', 'the chat after a clear'])(
    'once a rewind of %s copied the question',
    async (scope) => {
      if (scope !== 'the whole chat') {
        await settledSend('before the clear', 'cleared')
        await clearChat()
      }
      await settledSend('kept', 'kept')
      const viewId = await openView(DECISION)
      const removed = await settledSend('removed', 'removed')
      const fields = {
        itemId: agentJournalSubmissionKey(removed),
        expectedEpoch: journal().cursor().epoch
      }
      expect(
        await rig.host.rewind(CALLER, {
          ...fields,
          envelope: rig.envelope(fields, 'agentSession.rewind', hostTestOperationId())
        })
      ).toMatchObject({ ok: true })

      expect(await journaledViews(rig.host)).toMatchObject([{ viewId, version: 2, closed: true }])
      await refused(replyToView(keep(viewId, 2)), 'closed')
    }
  )
})
