// A picked skill reaches the adapter in the form its engine runs, the journal keeps what the person
// typed, and the pick is recorded once the adapter took the send. Against the real journal, with
// the adapter's dispatch the one double.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../shared/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentSessionJournalIdentity
} from '../../../shared/agent-session-journal-types'
import { codexProviderHandle } from '../../../shared/agent-session-provider-handle-encoding'
import { skillUseItemIdentity } from '../../../shared/agent-session-skill-use-item'
import type {
  NativeChatSkillEngine,
  SharedSkill,
  SharedSkillLaunch,
  SharedSkillState
} from '../../../shared/native-chat-shared-skills'
import { createTrackedJournalOpener } from '../agent-session-journal/journal-host-database-test-support'
import type {
  AgentSessionDispatchOutcome,
  StructuredAgentSessionAdapter
} from './structured-agent-session-adapter'
import { NO_STRUCTURED_AGENTS } from './structured-agent-session-adapter-router-test-support'
import {
  beginSubmissionHandover,
  type AgentSessionHandoverContext
} from './structured-agent-session-handover'
import { SkillUseLedger } from './structured-agent-session-shared-skills'

const SESSION = 'session-skills'
const IDENTITY: AgentSessionJournalIdentity = {
  sessionId: SESSION,
  workspaceId: 'workspace-1',
  hostId: 'local',
  agent: 'codex',
  providerHandle: codexProviderHandle('thread-1')
}
const REVIEW_PATH = '/skills/review/SKILL.md'
const PERSONAL = { kind: 'personal', label: 'Personal' } as const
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

const journals = createTrackedJournalOpener()
let root: string | null = null

afterEach(async () => {
  await journals.closeAll()
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = null
  }
})

function launchOf(engine: NativeChatSkillEngine, state: SharedSkillState, engineName: string) {
  const skill: SharedSkill = {
    key: 'key:review',
    displayName: 'review',
    frontmatterName: 'review',
    description: '',
    source: PERSONAL,
    directoryPath: '/skills/review',
    skillFilePath: REVIEW_PATH,
    copies: [REVIEW_PATH],
    contentHash: 'hash',
    shared: true
  }
  const launch: SharedSkillLaunch = {
    view: { engine, channel: 'claude', entries: [{ skill, state, engineName }] },
    bundle: null,
    snapshot: { builtAt: 1, entries: [] },
    deliveryRefused: false
  }
  return launch
}

async function chat(engine: NativeChatSkillEngine, state: SharedSkillState, engineName: string) {
  root = await mkdtemp(join(tmpdir(), 'quirky-handover-shared-skills-'))
  const journal = await journals.open({ identity: IDENTITY, stateDirectory: root })
  const launch = launchOf(engine, state, engineName)
  const ledger = new SkillUseLedger()
  const dispatch = vi.fn(
    async (
      _input: Parameters<StructuredAgentSessionAdapter['dispatch']>[0]
    ): Promise<AgentSessionDispatchOutcome> => ACCEPTED
  )
  const ctx: AgentSessionHandoverContext = {
    sessionId: SESSION,
    journal,
    fence: 1,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a handover reaches only dispatch, which is supplied.
    adapter: { dispatch } as unknown as StructuredAgentSessionAdapter,
    agents: NO_STRUCTURED_AGENTS,
    record: () => null,
    childWork: () => undefined,
    childWorkOpen: () => false,
    now: () => 1,
    sharedSkills: {
      engine: () => engine,
      launch: () => launch,
      engineCommands: () => undefined,
      commands: () => undefined,
      ledger
    }
  }
  async function send(text: string, outcome: AgentSessionDispatchOutcome = ACCEPTED) {
    const clientMessageId = 'send-1'
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text }],
      skills: [{ name: 'review', path: REVIEW_PATH }]
    }
    await journal.appendSubmission({
      clientMessageId,
      payloadFingerprint: 'fp-1',
      body,
      fence: 1
    })
    dispatch.mockResolvedValueOnce(outcome)
    const handover = await beginSubmissionHandover(
      ctx,
      journal.submission(clientMessageId)!,
      () => true
    )
    await (
      await handover!.dispatch()
    )()
    handover!.release?.()
    const delivered = dispatch.mock.calls[0]![0].body
    return { body, delivered, clientMessageId }
  }
  const skillUseRow = (clientMessageId: string) =>
    journal.itemBody(agentJournalItemKey(skillUseItemIdentity(`${clientMessageId}:0`)))
  return { journal, send, skillUseRow, ledger }
}

describe('picked skills in a handover', () => {
  it('hands Claude the engine name and journals what the person typed', async () => {
    const { journal, send } = await chat('claude', 'delivered', 'plugin:review')
    const sent = await send('/review the diff')

    expect(sent.delivered.blocks[0]).toEqual({ type: 'text', text: '/plugin:review the diff' })
    expect(journal.itemBody(agentJournalSubmissionKey(sent.clientMessageId))).toEqual(sent.body)
  })

  it('hands a pick-to-use skill over as a pointer to its SKILL.md', async () => {
    const { send } = await chat('claude', 'pickToUse', 'review')
    const sent = await send('/review the diff')

    expect(sent.delivered.blocks).toEqual([
      { type: 'text', text: 'the diff' },
      expect.objectContaining({ text: expect.stringContaining(REVIEW_PATH) })
    ])
  })

  it('records a picked skill-use row once the adapter took the send', async () => {
    const { send, skillUseRow } = await chat('claude', 'delivered', 'review')
    const sent = await send('/review the diff')

    expect(skillUseRow(sent.clientMessageId)).toEqual({
      kind: 'skill-use',
      name: 'review',
      path: REVIEW_PATH,
      source: PERSONAL,
      origin: 'picked'
    })
  })

  it('records no skill-use row for a send the adapter rejected', async () => {
    const { send, skillUseRow } = await chat('claude', 'delivered', 'review')
    const sent = await send('/review the diff', REJECTED)

    expect(skillUseRow(sent.clientMessageId)).toBeUndefined()
  })

  it('tells the ledger so the agent is not shown using the skill again that turn', async () => {
    const { send, ledger } = await chat('claude', 'delivered', 'review')
    await send('/review the diff')

    expect(ledger.claimAgent(SESSION, { kind: 'turn', turnItemId: 'turn-1' }, REVIEW_PATH)).toBe(
      false
    )
  })
})
