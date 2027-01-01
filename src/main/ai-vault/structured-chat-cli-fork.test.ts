import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionRecordFixture } from '../../shared/agent-session-record.test-fixture'
import type { AgentSessionLaunchBounds } from '../../shared/agent-session-launch-bounds'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../shared/agent-session-journal-types'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session-journal-item-key'
import type { AgentSessionPendingHandoff } from '../../shared/agent-session-segment'
import { switchItemIdentity } from '../../shared/agent-session-switch-item'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { prepareStructuredChatCliFork } from './structured-chat-cli-fork'
import { prepareLegacySharedCodexSessionResume } from '../codex/codex-legacy-session-resume'

let root: string | undefined
const request = {
  sourceChat: { sessionId: 'session-alpha-1', workspaceId: 'workspace-1' },
  fork: true
} as const
const prepare = vi.fn(async () => ({ useRealCodexHome: false }))
function savedJournal(): AgentJournalSnapshot {
  return {
    sessionId: 'session-alpha-1',
    cursor: { epoch: 'e', sequence: 1 },
    submissions: [],
    items: [
      {
        itemId: 'legacy:pi:source:user-1',
        revision: 0,
        sequence: 1,
        observedAt: 1,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Saved prompt' }] }
      }
    ]
  }
}
function install(record: AgentSessionRecord, copy = vi.fn(), journal = savedJournal()) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preparation reads only these host dependencies.
  setStructuredAgentSessionHost({
    journalSnapshot: async () => journal,
    deps: {
      store: { getRecord: () => record, listRecords: () => [record] },
      adapter: { copyConversation: copy },
      resolveWorkspacePath: async () => root,
      resolveLaunchEnv: () => ({})
    }
  } as never)
}
function openCodeRecord(): AgentSessionRecord {
  const record = agentSessionRecordFixture()
  record.provider = 'opencode'
  record.accountHome = { kind: 'opencode', locator: { kind: 'unmanaged' } }
  record.providerHandleChain = [
    {
      ...record.providerHandleChain[0]!,
      handle: { agent: 'opencode', transport: 'acp', nativeId: 'ses_source' }
    }
  ]
  return record
}
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  prepare.mockClear()
  vi.unstubAllEnvs()
  if (root) {
    await rm(root, { recursive: true, force: true })
  }
  root = undefined
})

it('locates the current Codex rollout in its recorded home and materializes the selected home', async () => {
  root = await mkdtemp(join(tmpdir(), 'chat-cli-fork-'))
  vi.stubEnv('QUIRKY_USER_DATA_PATH', root)
  const home = join(root, 'codex-runtime-home', 'home')
  const system = join(root, 'system')
  const record = agentSessionRecordFixture()
  record.provider = 'codex'
  record.accountHome = { variable: 'CODEX_HOME', path: home }
  record.providerHandleChain = [
    {
      ...record.providerHandleChain[0]!,
      handle: { transport: 'codex-app-server', agent: 'codex', nativeId: 'obsolete' }
    },
    {
      ...record.providerHandleChain[0]!,
      linkId: 'latest',
      handle: { transport: 'codex-app-server', agent: 'codex', nativeId: 'current-conversation' }
    }
  ]
  const relative = join('2026', '10', '15', 'rollout-2026-10-15-current-conversation.jsonl')
  const source = join(home, 'sessions', relative)
  await mkdir(join(home, 'sessions', '2026', '10', '15'), { recursive: true })
  await writeFile(source, '{"saved":true}\n')
  install(record)
  const result = await prepareStructuredChatCliFork(request, async (args) => {
    expect(args.sessionId).toBe('current-conversation')
    expect(args.filePath).toBe(source)
    const prepared = await prepareLegacySharedCodexSessionResume(args, {
      isHostSystemDefaultRealHomeSelected: () => true,
      legacyCodexHomePath: home,
      systemCodexHomePath: system
    })
    // Production uses its system home; this fixture selects the same materialized home explicitly.
    return { ...prepared, useRealCodexHome: false, substituteCodexHome: system }
  })
  expect(result.cliForkSource).toMatchObject({
    sessionId: 'current-conversation',
    codexHome: system,
    filePath: join(system, 'sessions', relative),
    cwd: root
  })
})

it.each([
  {
    thread: 'started after the move, which only the new account holds',
    createdIn: ['codex-accounts', 'account-a', 'home'],
    heldBy: ['current']
  },
  {
    thread: 'linked from the system home into the new account',
    createdIn: ['system'],
    heldBy: ['old', 'current']
  },
  {
    thread: 'left only in the created-in home after the new account was removed',
    createdIn: ['system'],
    heldBy: ['old']
  }
])('opens a moved Codex chat from the home that holds it: thread $thread', async (scenario) => {
  root = await mkdtemp(join(tmpdir(), 'chat-cli-fork-'))
  vi.stubEnv('QUIRKY_USER_DATA_PATH', root)
  const oldHome = join(root, ...scenario.createdIn)
  const currentHome = join(root, 'codex-accounts', 'account-b', 'home')
  const record = agentSessionRecordFixture()
  record.provider = 'codex'
  record.accountHome = { variable: 'CODEX_HOME', path: oldHome }
  record.launchedAccount = {
    provider: 'codex',
    fence: record.lease.runtimeFence,
    home: { variable: 'CODEX_HOME', path: currentHome }
  }
  record.providerHandleChain = [
    {
      ...record.providerHandleChain[0]!,
      handle: { transport: 'codex-app-server', agent: 'codex', nativeId: 'moved-conversation' }
    }
  ]
  const day = join('sessions', '2026', '10', '15')
  const rollout = join(day, 'rollout-2026-10-15-moved-conversation.jsonl')
  const holders = scenario.heldBy.map((home) => (home === 'old' ? oldHome : currentHome))
  for (const home of holders) {
    await mkdir(join(home, day), { recursive: true })
    await writeFile(join(home, rollout), '{"saved":true}\n')
  }
  install(record)
  const result = await prepareStructuredChatCliFork(request, (args) =>
    prepareLegacySharedCodexSessionResume(args, {
      isHostSystemDefaultRealHomeSelected: () => false,
      getSelectedHostAccountCodexHomePath: () =>
        holders.includes(currentHome) ? currentHome : null
    })
  )
  const expectedHome = holders.at(-1)!
  expect(result.cliForkSource).toMatchObject({
    sessionId: 'moved-conversation',
    codexHome: expectedHome,
    filePath: join(expectedHome, rollout)
  })
})

it('copies OpenCode directly from the selected record and preserves its typed account and copy id', async () => {
  root = await mkdtemp(join(tmpdir(), 'chat-cli-fork-'))
  const record = openCodeRecord()
  const copy = vi.fn(async () => ({ sessionId: 'ses_copy' }))
  install(record, copy)
  const result = await prepareStructuredChatCliFork(request, prepare)
  expect(copy).toHaveBeenCalledWith(
    expect.objectContaining({
      accountHome: record.accountHome,
      providerSessionId: 'ses_source',
      identity: expect.objectContaining({ sessionId: record.sessionId })
    })
  )
  expect(result.cliForkSource).toMatchObject({
    agent: 'opencode',
    sourceAgent: 'opencode2',
    sessionId: 'ses_copy'
  })
  expect(prepare).not.toHaveBeenCalled()
})

it('uses the Pi file handle and refuses a mismatched saved header or missing handle', async () => {
  root = await mkdtemp(join(tmpdir(), 'chat-cli-fork-'))
  const filePath = join(root, '2026-10-15_12345678-abcd-1234-abcd-123456789abc.jsonl')
  const record = agentSessionRecordFixture()
  record.provider = 'pi'
  record.providerHandleChain = [
    {
      ...record.providerHandleChain[0]!,
      handle: { agent: 'pi', transport: 'jsonl-rpc', nativeId: filePath }
    }
  ]
  await writeFile(
    filePath,
    `${JSON.stringify({ type: 'session', id: '12345678-abcd-1234-abcd-123456789abc', cwd: root })}\n`
  )
  const journal = savedJournal()
  const savedMessage = journal.items.splice(0)
  install(record, vi.fn(), journal)
  await expect(prepareStructuredChatCliFork(request, prepare)).rejects.toThrow(
    'no saved conversation'
  )
  expect(prepare).not.toHaveBeenCalled()
  await writeFile(
    filePath,
    `${JSON.stringify({ type: 'session', id: '12345678-abcd-1234-abcd-123456789abc', cwd: root })}\n${JSON.stringify({ type: 'message', id: 'user-1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'Saved prompt' }], timestamp: 1 } })}\n`
  )
  journal.items.push(...savedMessage)
  await expect(prepareStructuredChatCliFork(request, prepare)).resolves.toMatchObject({
    cliForkSource: { filePath, sessionId: '12345678-abcd-1234-abcd-123456789abc' }
  })
  journal.items[0]!.itemId = agentJournalSubmissionKey('send-1')
  for (const dispatchState of ['pending', 'rejected', 'unknown', 'accepted'] as const) {
    journal.submissions = [
      {
        clientMessageId: 'send-1',
        fence: 1,
        payloadFingerprint: 'p',
        dispatchState,
        providerItemId: null,
        reason: null,
        submittedAt: 1,
        resolvedAt: null,
        handoverRecorded: true
      }
    ]
    const preparation = prepareStructuredChatCliFork(request, prepare)
    await (dispatchState === 'accepted'
      ? expect(preparation).resolves.toHaveProperty('cliForkSource')
      : expect(preparation).rejects.toThrow(
          dispatchState === 'unknown' ? 'Could not confirm' : 'no saved conversation'
        ))
  }
  await writeFile(filePath, `${JSON.stringify({ type: 'session', id: 'wrong', cwd: root })}\n`)
  await expect(prepareStructuredChatCliFork(request, prepare)).rejects.toThrow('does not match')
  record.providerHandleChain = []
  await expect(prepareStructuredChatCliFork(request, prepare)).rejects.toThrow(
    'no saved conversation'
  )
})

it.each<[string, AgentSessionLaunchBounds]>([
  ['a read-only chat', { v: 1, isIsolated: true, access: 'read-only' }],
  [
    'a chat held to its own folder',
    { v: 1, isIsolated: true, access: 'restricted', disposablePath: '/disposable' }
  ],
  ['a chat with bounds it can’t read', { v: 1, access: 'read-only' }]
])('refuses %s, whose copy in a terminal would have every tool', async (_chat, launchBounds) => {
  root = await mkdtemp(join(tmpdir(), 'chat-cli-fork-'))
  const record = openCodeRecord()
  record.launchBounds = launchBounds
  const copy = vi.fn()
  install(record, copy)

  await expect(prepareStructuredChatCliFork(request, prepare)).rejects.toThrow('read-only')
  expect(copy).not.toHaveBeenCalled()
})

it('refuses a chat switched back to an agent that has not been sent what it missed', async () => {
  root = await mkdtemp(join(tmpdir(), 'chat-cli-fork-'))
  const record = openCodeRecord()
  const copy = vi.fn(async () => ({ sessionId: 'ses_copy' }))
  const journal = savedJournal()
  const row = (
    sequence: number,
    itemId: string,
    body: AgentJournalItemBody
  ): AgentJournalRenderItem => ({ itemId, revision: 0, sequence, observedAt: sequence, body })
  const switchRow = (sequence: number, ordinal: number, back: boolean) =>
    row(sequence, agentJournalItemKey(switchItemIdentity(ordinal)), {
      kind: 'switch',
      fromAgent: back ? 'codex' : 'opencode',
      toAgent: back ? 'opencode' : 'codex',
      fromSegmentId: back ? 'seg_codex' : 'seg_opencode',
      toSegmentId: back ? 'seg_opencode' : 'seg_codex',
      resumed: back,
      permission: null,
      handoff: { state: 'pending' },
      origin: 'switch'
    })
  const saved = journal.items[0]!
  const away = switchRow(2, 1, false)
  const back = switchRow(5, 2, true)
  const pending: AgentSessionPendingHandoff = {
    switchItemId: back.itemId,
    kind: 'catch-up',
    sinceItemId: saved.itemId,
    untilItemId: null,
    carriedPrompts: [],
    planDraft: null
  }
  install(record, copy, journal)
  const refusal = 'has not caught up with this chat'

  const codexReply = agentJournalItemKey({
    provider: 'codex',
    threadId: 'thread-1',
    turnId: 'turn-1',
    ordinal: 0
  })
  const missed = row(4, codexReply, {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text: 'Codex changed the parser' }]
  })
  journal.items = [saved, away, missed, back]
  record.pendingHandoff = pending
  await expect(prepareStructuredChatCliFork(request, prepare)).rejects.toThrow(refusal)
  expect(copy).not.toHaveBeenCalled()
  delete record.pendingHandoff
  await expect(prepareStructuredChatCliFork(request, prepare)).resolves.toHaveProperty(
    'cliForkSource'
  )

  // Switched there and back with only a send no agent was ever handed: nothing was missed.
  const unsent = row(3, agentJournalSubmissionKey('unsent'), {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Never delivered' }]
  })
  journal.submissions = [
    {
      clientMessageId: 'unsent',
      fence: 1,
      payloadFingerprint: 'p',
      dispatchState: 'rejected',
      providerItemId: null,
      reason: null,
      submittedAt: 1,
      resolvedAt: 2,
      handoverRecorded: true
    }
  ]
  for (const [items, sinceItemId] of [
    [[saved, unsent, away, back], unsent.itemId],
    [[saved, unsent, away, back], saved.itemId],
    [[saved, away, unsent, back], saved.itemId]
  ] as const) {
    journal.items = [...items]
    record.pendingHandoff = { ...pending, sinceItemId }
    await expect(prepareStructuredChatCliFork(request, prepare)).resolves.toHaveProperty(
      'cliForkSource'
    )
  }
  copy.mockClear()
  journal.items = [saved, unsent, away, missed, back]
  for (const sinceItemId of [unsent.itemId, saved.itemId]) {
    record.pendingHandoff = { ...pending, sinceItemId }
    await expect(prepareStructuredChatCliFork(request, prepare)).rejects.toThrow(refusal)
  }
  journal.items = [saved, away, back]
  for (const carried of [
    { carriedPrompts: [{ kind: 'question', fromAgent: 'codex', text: 'Which parser?' }] },
    { planDraft: { text: 'Rewrite the lexer' } }
  ] satisfies Partial<AgentSessionPendingHandoff>[]) {
    record.pendingHandoff = { ...pending, ...carried }
    await expect(prepareStructuredChatCliFork(request, prepare)).rejects.toThrow(refusal)
  }
  expect(copy).not.toHaveBeenCalled()
})
