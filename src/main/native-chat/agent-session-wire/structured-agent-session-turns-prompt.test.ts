import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemIdentity,
  type AgentSessionJournalIdentity
} from '../../../shared/agent-session-journal-types'
import { codexProviderHandle } from '../../../shared/agent-session-provider-handle-encoding'
import { claudeProviderHandle } from '../../../shared/agent-session-provider-handle-encoding'
import { createTrackedJournalOpener } from '../agent-session-journal/journal-host-database-test-support'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { budgetQuestionItemId } from '../consult/consult-budget'
import { registerHostQuestion } from '../consult/host-question-prompts'
import type { StructuredAgentSessionAdapter } from './structured-agent-session-adapter'
import { NO_STRUCTURED_AGENTS } from './structured-agent-session-adapter-router-test-support'
import { createStructuredAgentSessionLogger } from './structured-agent-session-logger'
import { performPrompt, type AgentSessionTurnContext } from './structured-agent-session-turns'

const IDENTITY: AgentSessionJournalIdentity = {
  sessionId: 'session-1',
  workspaceId: 'workspace-1',
  hostId: 'host-1',
  agent: 'codex',
  providerHandle: codexProviderHandle('thread-1')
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

async function questionIn(
  identity: AgentJournalItemIdentity
): Promise<{ journal: AgentSessionJournal; itemId: string }> {
  root = await mkdtemp(join(tmpdir(), 'quirky-turns-prompt-'))
  const journal = await journals.open({ identity: IDENTITY, stateDirectory: root })
  const item = await journal.appendItem(
    identity,
    {
      kind: 'question',
      question: 'Codex wants to consult again: neon.',
      options: [
        { id: 'allow', label: 'Allow once' },
        { id: 'continue-without', label: 'Continue without' }
      ],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  return { journal, itemId: item.itemId }
}

function context(
  journal: AgentSessionJournal,
  answerPrompt: StructuredAgentSessionAdapter['answerPrompt']
) {
  const adapter: StructuredAgentSessionAdapter = {
    open: vi.fn(async () => ({ reportedOptions: {} })),
    acquire: vi.fn(async () => {
      throw new Error('a host question never acquires')
    }),
    dispatch: vi.fn(async () => ({ state: 'admitted' as const })),
    closeSession: vi.fn(async () => true),
    releaseAcquisition: vi.fn(async () => true),
    cancelTurn: vi.fn(async () => ({ cancelled: false })),
    answerPrompt,
    setOption: vi.fn(async () => undefined)
  }
  return {
    logger: createStructuredAgentSessionLogger(),
    sessionId: 'session-1',
    journal,
    fence: 1,
    agents: NO_STRUCTURED_AGENTS,
    agent: 'codex',
    adapter,
    persistOptions: async () => undefined,
    resolvedBy: 'client-1',
    publish: vi.fn(),
    now: () => 5
  } satisfies AgentSessionTurnContext
}

describe('Claude plan decisions', () => {
  it.each([
    ['allow', 'plan', 'default'],
    ['deny', 'default', 'plan'],
    ['cancel', 'plan', 'plan']
  ])('keeps plan approval and next-turn intent in sync on %s', async (optionId, before, after) => {
    root = await mkdtemp(join(tmpdir(), 'quirky-turns-prompt-'))
    const journal = await journals.open({
      identity: {
        ...IDENTITY,
        agent: 'claude',
        providerHandle: claudeProviderHandle('claude-session', null)
      },
      stateDirectory: root
    })
    const item = await journal.appendItem(
      { provider: 'claude', sessionId: 'claude-session', uuid: 'plan-approval' },
      {
        kind: 'approval',
        title: 'Review proposed plan',
        detail: 'The plan',
        subject: { kind: 'plan', text: 'The plan' },
        options: ['allow', 'deny', 'cancel'].map((id) => ({ id, label: id })),
        resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    let saved = { interactionMode: before, model: 'sonnet' }
    const ctx: AgentSessionTurnContext = {
      ...context(journal, async ({ commit }) => {
        await commit()
      }),
      agent: 'claude',
      persistedOptions: saved,
      persistOptions: async (options) => {
        saved = { interactionMode: options.interactionMode, model: options.model }
      }
    }
    await expect(
      performPrompt(ctx, {
        itemId: item.itemId,
        expectedRevision: item.revision,
        kind: 'approval',
        optionId
      })
    ).resolves.toMatchObject({ ok: true, value: { resolution: { selectedOptionId: optionId } } })
    expect(saved).toEqual({ interactionMode: after, model: 'sonnet' })
  })
})

it('refuses a stale journal, a stale revision and a persistent grant without reaching the provider', async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-phone-approval-'))
  const journal = await journals.open({ identity: IDENTITY, stateDirectory: root })
  const item = await journal.appendItem(
    { provider: 'quirky', clientMessageId: 'approval-fixture' },
    {
      kind: 'approval',
      title: 'Run preflight',
      detail: 'printf preflight',
      options: [
        { id: 'once', label: 'Allow', intent: 'allow_once' },
        { id: 'persistent', label: 'Allow' }
      ],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const deliver = vi.fn<StructuredAgentSessionAdapter['answerPrompt']>(async ({ commit }) => {
    await commit()
  })
  const ctx = context(journal, deliver)
  const reply = {
    itemId: item.itemId,
    expectedRevision: item.revision,
    expectedEpoch: journal.cursor().epoch,
    kind: 'approval',
    optionId: 'once',
    singleUseApproval: true
  } as const
  await expect(
    performPrompt(ctx, { ...reply, expectedEpoch: 'other-journal' })
  ).resolves.toMatchObject({
    ok: false,
    refusal: { details: { reason: 'promptGone' } }
  })
  await expect(
    performPrompt(ctx, { ...reply, expectedRevision: reply.expectedRevision + 1 })
  ).resolves.toMatchObject({
    ok: false,
    refusal: { details: { reason: 'promptMoved' } }
  })
  await expect(performPrompt(ctx, { ...reply, optionId: 'persistent' })).resolves.toMatchObject({
    ok: false,
    refusal: { details: { reason: 'optionRejected' } }
  })
  expect(deliver).not.toHaveBeenCalled()
  await expect(performPrompt(ctx, reply)).resolves.toMatchObject({ ok: true })
  await expect(performPrompt(ctx, reply)).resolves.toMatchObject({ ok: false })
  expect(deliver).toHaveBeenCalledTimes(1)
})

describe('performPrompt for a question Quirky asked', () => {
  it('records the answer and hands it to the asker, never the adapter', async () => {
    const identity = { provider: 'quirky' as const, clientMessageId: 'host-question-1' }
    const { journal, itemId } = await questionIn(identity)
    const asked = vi.fn()
    const release = registerHostQuestion('session-1', itemId, asked)
    const answerPrompt: StructuredAgentSessionAdapter['answerPrompt'] = vi.fn(async () => undefined)
    try {
      const result = await performPrompt(context(journal, answerPrompt), {
        itemId,
        expectedRevision: 1,
        kind: 'question',
        optionId: 'allow'
      })

      expect(result).toMatchObject({
        ok: true,
        value: { resolution: { state: 'resolved', selectedOptionId: 'allow' } }
      })
      expect(asked).toHaveBeenCalledWith('allow')
      expect(answerPrompt).not.toHaveBeenCalled()
      expect(journal.itemBody(itemId)).toMatchObject({
        resolution: { state: 'resolved', resolvedBy: 'client-1' }
      })
    } finally {
      release()
    }
  })

  it('settles a budget question a restart left with no asker without reaching the adapter', async () => {
    const itemId = budgetQuestionItemId('consult-before-restart')
    const { journal } = await questionIn({
      provider: 'quirky',
      clientMessageId: 'consult-budget:consult-before-restart'
    })
    const answerPrompt: StructuredAgentSessionAdapter['answerPrompt'] = vi.fn(async () => undefined)

    const result = await performPrompt(context(journal, answerPrompt), {
      itemId,
      expectedRevision: 1,
      kind: 'question',
      optionId: 'continue-without'
    })

    expect(result).toMatchObject({ ok: true })
    expect(answerPrompt).not.toHaveBeenCalled()
    expect(journal.itemBody(itemId)).toMatchObject({ resolution: { state: 'resolved' } })
  })
})
