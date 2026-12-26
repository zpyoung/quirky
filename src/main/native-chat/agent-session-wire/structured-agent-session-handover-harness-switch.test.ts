// The handoff a harness switch owes the chat's next send: attached once, in front of the person's
// words and for the adapter only; kept while the send fails; left for a harness command. Against the
// real journal and record store, with the adapter's dispatch the one double.

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../shared/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemIdentity,
  type AgentJournalMessageItem,
  type AgentSessionJournalIdentity
} from '../../../shared/agent-session-journal-types'
import { codexProviderHandle } from '../../../shared/agent-session-provider-handle-encoding'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session-record.test-fixture'
import type { AgentSessionPendingHandoff } from '../../../shared/agent-session-segment'
import {
  switchItemIdentity,
  type AgentJournalSwitchItem
} from '../../../shared/agent-session-switch-item'
import type { AgentSessionSlashCommand } from '../../../shared/agent-session-wire'
import type {
  NativeChatSkillEngine,
  SharedSkill,
  SharedSkillLaunch,
  SharedSkillState
} from '../../../shared/native-chat-shared-skills'
import {
  openTestAgentSessionRecordStore,
  seedTestAgentSessionRecordStore
} from '../../runtime/agent-session-record-store-test-harness'
import { createTrackedJournalOpener } from '../agent-session-journal/journal-host-database-test-support'
import { queueOwnerConsultDelivery } from '../consult/consult-lead-delivery'
import { handoffTranscriptPath } from '../harness-switch/handoff-transcript-file'
import type {
  AgentSessionDispatchOutcome,
  StructuredAgentSessionAdapter
} from './structured-agent-session-adapter'
import { NO_STRUCTURED_AGENTS } from './structured-agent-session-adapter-router-test-support'
import {
  beginSubmissionHandover,
  type AgentSessionHandoverContext
} from './structured-agent-session-handover'
import { settleStructuredAgentSessionLateDispatch } from './structured-agent-session-late-dispatch'
import { SkillUseLedger } from './structured-agent-session-shared-skills'

const SESSION = 'session-handoff'
const IDENTITY: AgentSessionJournalIdentity = {
  sessionId: SESSION,
  workspaceId: 'workspace-1',
  hostId: 'local',
  agent: 'codex',
  providerHandle: codexProviderHandle('thread-1')
}
const SWITCH_IDENTITY = switchItemIdentity(1)
const SWITCH_ID = agentJournalItemKey(SWITCH_IDENTITY)
const ASSISTANT_ID = agentJournalItemKey({
  provider: 'quirky',
  clientMessageId: 'seed:assistant-1'
})
const WORDS = 'now add a test for the 503 retry path'
const REVIEW_PATH = '/skills/review/SKILL.md'

function reviewSkillLaunch(
  engine: NativeChatSkillEngine,
  state: SharedSkillState,
  engineName: string
): SharedSkillLaunch {
  const skill: SharedSkill = {
    key: 'key:review',
    displayName: 'review',
    frontmatterName: 'review',
    description: '',
    source: { kind: 'personal', label: 'Personal' },
    directoryPath: '/skills/review',
    skillFilePath: REVIEW_PATH,
    copies: [REVIEW_PATH],
    contentHash: 'hash',
    shared: true
  }
  return {
    view: { engine, channel: 'claude', entries: [{ skill, state, engineName }] },
    bundle: null,
    snapshot: { builtAt: 1, entries: [] },
    deliveryRefused: false
  }
}

const PENDING: AgentSessionPendingHandoff = {
  switchItemId: SWITCH_ID,
  kind: 'full',
  sinceItemId: null,
  untilItemId: null,
  carriedPrompts: [{ kind: 'approval', fromAgent: 'claude', text: 'run rm -rf build' }],
  planDraft: null
}
const SWITCH_ITEM: AgentJournalSwitchItem = {
  kind: 'switch',
  fromAgent: 'claude',
  toAgent: 'codex',
  fromSegmentId: 'seg_claude',
  toSegmentId: 'seg_codex',
  resumed: false,
  permission: null,
  handoff: { state: 'pending' },
  origin: 'switch'
}

const ACCEPTED: AgentSessionDispatchOutcome = {
  state: 'accepted',
  providerIdentity: { provider: 'codex', threadId: 'thread-1', turnId: 'turn-1', ordinal: 0 }
}
const REJECTED: AgentSessionDispatchOutcome = {
  state: 'rejected',
  ...agentSessionFailureWords(agentSessionFailureFact('providerRejected'), {
    surface: 'rejection'
  })
}
const ADMITTED: AgentSessionDispatchOutcome = { state: 'admitted' }
type LateAnswer =
  | Extract<AgentSessionDispatchOutcome, { state: 'rejected' }>
  | { providerIdentity: AgentJournalItemIdentity }
const NOT_SIGNED_IN: LateAnswer = {
  state: 'rejected',
  ...agentSessionFailureWords(agentSessionFailureFact('notSignedIn', { neverReachedAgent: true }), {
    surface: 'rejection'
  })
}
const UNKNOWN: AgentSessionDispatchOutcome = { state: 'unknown', reason: 'the reply was lost' }

const journals = createTrackedJournalOpener()
let root: string | null = null

afterEach(async () => {
  await journals.closeAll()
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = null
  }
})

function message(text: string): AgentJournalMessageItem {
  return { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
}

/** A chat just switched from Claude to Codex: two earlier turns, the switch row, a handoff owed. */
async function switchedChat(
  options: {
    pending?: AgentSessionPendingHandoff | null
    switchRowJournaled?: boolean
    commands?: AgentSessionSlashCommand[]
    skills?: { launch: SharedSkillLaunch; commands: AgentSessionSlashCommand[] }
  } = {}
) {
  root = await mkdtemp(join(tmpdir(), 'quirky-handover-harness-switch-'))
  const pending = options.pending === undefined ? PENDING : options.pending
  await seedTestAgentSessionRecordStore(root, {
    records: [
      {
        ...agentSessionRecordFixture(
          agentSessionLeaseFixture({
            sessionId: SESSION,
            runtimeFence: 1,
            claimStatus: 'released',
            ownerProcess: null,
            reservedSpawnToken: null,
            provenHandleLinkId: null
          })
        ),
        provider: 'codex',
        accountHome: { variable: 'CODEX_HOME', path: '/home/dev/.codex' },
        providerHandleChain: [
          {
            linkId: 'link-codex',
            handle: codexProviderHandle('thread-1'),
            origin: 'created',
            mintedAtFence: 1,
            observedAt: 1_000
          }
        ],
        options: { model: 'gpt-6' },
        liveSegmentId: 'seg_codex',
        ...(pending ? { pendingHandoff: pending } : {})
      }
    ]
  })
  const store = await openTestAgentSessionRecordStore(root)
  const journal = await journals.open({ identity: IDENTITY, stateDirectory: root })
  const attribution = { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  await journal.appendItem(
    { provider: 'quirky', clientMessageId: 'seed:user-1' },
    message('the retry loop gives up after one attempt on 503s'),
    attribution
  )
  await journal.appendItem(
    { provider: 'quirky', clientMessageId: 'seed:assistant-1' },
    {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Found it: shouldRetry' }]
    },
    attribution
  )
  if (options.switchRowJournaled !== false) {
    await journal.appendItem(SWITCH_IDENTITY, SWITCH_ITEM, attribution)
  }

  const dispatch = vi.fn(
    async (
      _input: Parameters<StructuredAgentSessionAdapter['dispatch']>[0]
    ): Promise<AgentSessionDispatchOutcome> => ACCEPTED
  )
  const ctx: AgentSessionHandoverContext = {
    sessionId: SESSION,
    journal,
    fence: 1,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a handover reaches only dispatch and the command lists, all supplied.
    adapter: {
      dispatch,
      ...(options.commands ? { readCommands: () => options.commands } : {})
    } as unknown as StructuredAgentSessionAdapter,
    agents: NO_STRUCTURED_AGENTS,
    record: () => store.getRecord(SESSION),
    childWork: () => undefined,
    childWorkOpen: () => false,
    now: () => 1,
    ...(options.skills
      ? {
          sharedSkills: {
            engine: () => options.skills!.launch.view.engine,
            launch: () => options.skills!.launch,
            engineCommands: () => undefined,
            commands: () => options.skills!.commands,
            ledger: new SkillUseLedger()
          }
        }
      : {}),
    harnessHandoff: {
      stateDirectory: () => root!,
      handoffSentReceipt: (sessionId, switchItemId) =>
        store.handoffSentReceipt(sessionId, switchItemId),
      handoffOwedAgainReceipt: (sessionId, liveSegmentId, handoff) =>
        store.handoffOwedAgainReceipt(sessionId, liveSegmentId, handoff)
    }
  }
  let sends = 0
  /** Journals `text` as a submission still waiting to be handed over. */
  async function queue(
    text: string,
    pickedSkill = false,
    attribution?: {
      origin?: 'client' | 'host'
      source?: { kind: 'user' | 'agent' }
      continuationOf?: string
    }
  ) {
    sends += 1
    const clientMessageId = `send-${sends}`
    await journal.appendSubmission({
      clientMessageId,
      payloadFingerprint: `fp-${sends}`,
      body: pickedSkill
        ? { ...message(text), skills: [{ name: 'review', path: REVIEW_PATH }] }
        : message(text),
      fence: 1,
      ...(attribution?.origin ? { origin: attribution.origin } : {}),
      ...(attribution?.source ? { source: attribution.source } : {}),
      ...(attribution?.continuationOf ? { continuationOf: attribution.continuationOf } : {})
    })
    return clientMessageId
  }
  /** Hands the queued `clientMessageId` over as the delivery loop would. */
  async function deliver(
    clientMessageId: string,
    outcome: AgentSessionDispatchOutcome | (() => Promise<AgentSessionDispatchOutcome>) = ACCEPTED
  ) {
    dispatch.mockImplementationOnce(async () =>
      typeof outcome === 'function' ? outcome() : outcome
    )
    const handover = await beginSubmissionHandover(
      ctx,
      journal.submission(clientMessageId)!,
      () => true
    )
    await (
      await handover!.dispatch()
    )()
    handover!.release?.()
    return { clientMessageId, dispatched: dispatchedText(dispatch.mock.calls.length - 1) }
  }
  /** One send of `text`, handed over as the delivery loop would. */
  async function send(
    text: string,
    outcome: AgentSessionDispatchOutcome = ACCEPTED,
    pickedSkill = false
  ) {
    return deliver(await queue(text, pickedSkill), outcome)
  }
  function dispatchedText(call: number): string {
    const block = dispatch.mock.calls[call]![0].body.blocks[0]
    return block?.type === 'text' ? block.text : ''
  }
  /** The provider's answer to a send it had admitted. */
  async function settleLate(clientMessageId: string, answer: LateAnswer) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a late settlement reads only the session's journal, its record and the status publish.
    const context = {
      sessions: new Map([[SESSION, { journal }]]),
      deps: { store },
      publishWorkChanged: () => undefined
    } as unknown as Parameters<typeof settleStructuredAgentSessionLateDispatch>[0]
    await settleStructuredAgentSessionLateDispatch(context, {
      sessionId: SESSION,
      clientMessageId,
      ...answer
    })
  }
  return { store, journal, dispatch, send, queue, deliver, settleLate }
}

describe('the handoff a harness switch owes the next send', () => {
  it('rides in front of the person’s words for the adapter, and the journal keeps only the words', async () => {
    const { journal, send } = await switchedChat()

    const sent = await send(WORDS)

    expect(sent.dispatched.endsWith(`\n\n${WORDS}`)).toBe(true)
    expect(sent.dispatched).toContain('Pending: Claude was waiting for your OK to run rm -rf build')
    expect(sent.dispatched).toContain('User: the retry loop gives up after one attempt on 503s')
    expect(sent.dispatched).toContain('Claude: Found it: shouldRetry')
    // The send is the dispatch's own text, not part of the history it follows.
    expect(sent.dispatched.split(WORDS)).toHaveLength(2)
    expect(journal.itemBody(agentJournalSubmissionKey(sent.clientMessageId))).toEqual(
      message(WORDS)
    )
  })

  it('is recorded on the switch row with its full text and file once the adapter takes the send', async () => {
    const { store, journal, send } = await switchedChat()

    const sent = await send(WORDS)

    const handoffText = sent.dispatched.slice(0, -`\n\n${WORDS}`.length)
    const row = journal.itemBody(SWITCH_ID)
    expect(row).toMatchObject({
      kind: 'switch',
      handoff: {
        state: 'sent',
        kind: 'full',
        text: { head: handoffText },
        carriedBy: agentJournalSubmissionKey(sent.clientMessageId)
      }
    })
    const transcriptPath = handoffTranscriptPath({
      stateDirectory: root!,
      sessionId: SESSION,
      switchItemId: SWITCH_ID
    })
    expect(
      row?.kind === 'switch' && row.handoff.state === 'sent' && row.handoff.transcriptPath
    ).toBe(transcriptPath)
    expect(await readFile(transcriptPath, 'utf8')).toContain(
      'User: the retry loop gives up after one attempt on 503s'
    )
    expect(store.getRecord(SESSION)?.pendingHandoff).toBeUndefined()
  })

  it('leaves sends still queued behind the first out of its history, and puts the handoff in front of that one only', async () => {
    const { queue, deliver } = await switchedChat()
    const first = await queue(WORDS)
    const second = await queue('and the 429 path too')

    const firstSent = await deliver(first)
    const secondSent = await deliver(second)

    expect(firstSent.dispatched).toContain(
      'User: the retry loop gives up after one attempt on 503s'
    )
    expect(firstSent.dispatched.endsWith(`\n\n${WORDS}`)).toBe(true)
    expect(firstSent.dispatched).not.toContain('429')
    expect(firstSent.dispatched.split(WORDS)).toHaveLength(2)
    expect(secondSent.dispatched).toBe('and the 429 path too')
  })

  it('goes in front of one send only', async () => {
    const { send } = await switchedChat()
    await send(WORDS)

    const next = await send('and the 429 path too')

    expect(next.dispatched).toBe('and the 429 path too')
  })

  it.each([
    ['rejected', REJECTED],
    ['unknown', UNKNOWN]
  ] as const)(
    'stays pending when the adapter answers %s, and goes in front of the next send',
    async (_label, outcome) => {
      const { store, journal, send } = await switchedChat()

      const failed = await send(WORDS, outcome)

      expect(failed.dispatched).toContain('Pending: Claude was waiting')
      expect(store.getRecord(SESSION)?.pendingHandoff).toEqual(PENDING)
      expect(journal.itemBody(SWITCH_ID)).toMatchObject({ handoff: { state: 'pending' } })

      const retry = await send('trying again')

      expect(retry.dispatched).toContain('Pending: Claude was waiting')
      expect(retry.dispatched.endsWith('\n\ntrying again')).toBe(true)
      expect(store.getRecord(SESSION)?.pendingHandoff).toBeUndefined()
    }
  )

  it('is owed again, with the peer replies beside it, once an agent refuses the send it admitted', async () => {
    const { store, journal, send, settleLate } = await switchedChat()
    queueOwnerConsultDelivery(SESSION, {
      consultId: 'consult-1',
      messageId: 'send-1',
      ownerText: WORDS,
      replies: 'neon says the backoff is missing'
    })

    const refused = await send(WORDS, ADMITTED)
    const quick = await send('and the 429 path too', ADMITTED)

    expect(refused.dispatched).toContain('Pending: Claude was waiting')
    expect(refused.dispatched).toContain('neon says the backoff is missing')
    expect(quick.dispatched).toBe('and the 429 path too')

    await settleLate(refused.clientMessageId, NOT_SIGNED_IN)

    expect(store.getRecord(SESSION)?.pendingHandoff).toEqual(PENDING)
    expect(journal.itemBody(SWITCH_ID)).toEqual(SWITCH_ITEM)

    const retry = await send(WORDS)

    expect(retry.dispatched).toContain('Pending: Claude was waiting')
    expect(retry.dispatched).toContain('neon says the backoff is missing')
    expect(store.getRecord(SESSION)?.pendingHandoff).toBeUndefined()
  })

  it('stays pending when the refusal lands before the admission is recorded', async () => {
    const { store, journal, queue, deliver, settleLate } = await switchedChat()
    const refused = await queue(WORDS)

    await deliver(refused, async () => {
      await settleLate(refused, NOT_SIGNED_IN)
      return ADMITTED
    })

    expect(store.getRecord(SESSION)?.pendingHandoff).toEqual(PENDING)
    expect(journal.itemBody(SWITCH_ID)).toEqual(SWITCH_ITEM)
  })

  it('stays delivered when the agent goes on to take the send it admitted', async () => {
    const { store, journal, send, settleLate } = await switchedChat()
    const taken = await send(WORDS, ADMITTED)

    await settleLate(taken.clientMessageId, {
      providerIdentity: { provider: 'quirky', clientMessageId: taken.clientMessageId }
    })

    expect(store.getRecord(SESSION)?.pendingHandoff).toBeUndefined()
    expect(journal.itemBody(SWITCH_ID)).toMatchObject({ handoff: { state: 'sent' } })
  })

  it('leaves a harness command to run alone and waits for the next conversational send', async () => {
    const { store, send } = await switchedChat({ commands: [{ name: 'review', kind: 'command' }] })

    const command = await send('/review the diff')

    expect(command.dispatched).toBe('/review the diff')
    expect(store.getRecord(SESSION)?.pendingHandoff).toEqual(PENDING)

    const next = await send(WORDS)

    expect(next.dispatched).toContain('Pending: Claude was waiting')
    expect(next.dispatched.endsWith(`\n\n${WORDS}`)).toBe(true)
  })

  it('reads a slash word the harness does not list as the person’s own words', async () => {
    const { send } = await switchedChat({ commands: [{ name: 'review', kind: 'command' }] })

    const sent = await send('/tmp/retry.log is where it fails')

    expect(sent.dispatched).toContain('Pending: Claude was waiting')
    expect(sent.dispatched.endsWith('\n\n/tmp/retry.log is where it fails')).toBe(true)
  })

  it('clears a handoff whose switch row never reached the journal, after delivering it once', async () => {
    const { store, journal, send } = await switchedChat({ switchRowJournaled: false })
    expect(journal.itemBody(SWITCH_ID)).toBeNull()

    const first = await send(WORDS)

    expect(first.dispatched).toContain('Pending: Claude was waiting')
    expect(first.dispatched.endsWith(`\n\n${WORDS}`)).toBe(true)
    expect(store.getRecord(SESSION)?.pendingHandoff).toBeUndefined()
    expect(journal.itemBody(SWITCH_ID)).toMatchObject({
      kind: 'switch',
      toAgent: 'codex',
      handoff: { state: 'sent', kind: 'full' }
    })

    const second = await send('and the 429 path too')

    expect(second.dispatched).toBe('and the 429 path too')
  })

  it('sends a chat that owes no handoff as it always did', async () => {
    const { send } = await switchedChat({ pending: null })

    const sent = await send(WORDS)

    expect(sent.dispatched).toBe(WORDS)
  })

  it('hands a resumed harness only the turns it missed', async () => {
    const { send } = await switchedChat({
      pending: { ...PENDING, kind: 'catch-up', sinceItemId: ASSISTANT_ID, carriedPrompts: [] }
    })

    const sent = await send(WORDS)

    expect(sent.dispatched).not.toContain('the retry loop gives up')
    expect(sent.dispatched.endsWith(`\n\n${WORDS}`)).toBe(true)
  })

  it('hands a resumed harness only the turns it missed when its record ends at a send never handed over', async () => {
    const { journal, queue, send } = await switchedChat({
      pending: {
        ...PENDING,
        kind: 'catch-up',
        sinceItemId: agentJournalSubmissionKey('send-1'),
        carriedPrompts: []
      }
    })
    await journal.resolveDispatch({
      clientMessageId: await queue('taken back before the start'),
      state: 'rejected',
      ...agentSessionFailureWords(agentSessionFailureFact('cancelled'), { surface: 'rejection' }),
      fence: 1
    })
    await journal.appendItem(
      { provider: 'quirky', clientMessageId: 'seed:missed-1' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Raised the cap' }] },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )

    const sent = await send(WORDS)

    expect(sent.dispatched).toContain('Raised the cap')
    expect(sent.dispatched).not.toContain('the retry loop gives up')
    expect(sent.dispatched).not.toContain('taken back before the start')
  })
})

describe('the handoff and a picked skill', () => {
  const listed = [{ name: 'review', kind: 'skill' as const, path: REVIEW_PATH }]

  it.each([
    ['a Codex skill', reviewSkillLaunch('codex', 'delivered', 'review'), '$review the diff'],
    ['a skill sent as a pointer', reviewSkillLaunch('codex', 'pickToUse', 'review'), 'the diff']
  ] as const)('goes in front of %s picked right after a switch', async (_label, launch, words) => {
    const { store, send } = await switchedChat({ skills: { launch, commands: listed } })

    const sent = await send('/review the diff', ACCEPTED, true)

    expect(sent.dispatched).toContain('Pending: Claude was waiting')
    expect(sent.dispatched).toContain(words)
    expect(store.getRecord(SESSION)?.pendingHandoff).toBeUndefined()
  })

  it('leaves a skill the engine runs as a slash command alone, as it does a native command', async () => {
    const { store, send } = await switchedChat({
      skills: { launch: reviewSkillLaunch('claude', 'delivered', 'review'), commands: listed }
    })

    const sent = await send('/review the diff', ACCEPTED, true)

    expect(sent.dispatched).toBe('/review the diff')
    expect(store.getRecord(SESSION)?.pendingHandoff).toEqual(PENDING)
  })

  it('marks objective continuation only for verified host continuation-of submissions', async () => {
    const cases = [
      {
        label: 'host continuation of the seeded request',
        attribution: (seeded: string) => ({ origin: 'host', continuationOf: seeded }),
        expected: true
      },
      {
        label: 'agent mention is a separate instruction',
        attribution: () => ({ origin: 'host', source: { kind: 'agent' } }),
        expected: undefined
      },
      {
        label: 'host person queued card',
        attribution: (seeded: string) => ({
          origin: 'host',
          source: { kind: 'user' },
          continuationOf: seeded
        }),
        expected: undefined
      },
      {
        label: 'client continuation claim',
        attribution: (seeded: string) => ({ origin: 'client', continuationOf: seeded }),
        expected: undefined
      },
      {
        label: 'host continuation of itself',
        attribution: () => ({ origin: 'host', continuationOf: 'send-2' }),
        expected: undefined
      },
      {
        label: 'host continuation of a missing submission',
        attribution: () => ({ origin: 'host', continuationOf: 'missing' }),
        expected: undefined
      },
      {
        label: 'host source-less correction',
        attribution: () => ({ origin: 'host' }),
        expected: undefined
      },
      { label: 'legacy absent origin', attribution: () => ({}), expected: undefined }
    ] as const
    for (const testCase of cases) {
      const h = await switchedChat()
      const seeded = await h.queue(WORDS)
      await h.deliver(seeded)
      const clientMessageId = await h.queue(WORDS, false, testCase.attribution(seeded))
      await h.deliver(clientMessageId)
      const input = h.dispatch.mock.calls.at(-1)?.[0]
      expect(input?.objectiveContinuation, testCase.label).toBe(testCase.expected)
    }
  })
})
