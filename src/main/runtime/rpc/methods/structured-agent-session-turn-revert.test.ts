// `agentSession.turnRevert` against the real host, journal and git, with the agent adapter and the
// open windows the doubles.

import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '../../../../shared/agent-session-journal-types'
import { agentSessionFailureFact } from '../../../../shared/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session-failure-words'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session-mutation-envelope'
import { codexProviderHandle } from '../../../../shared/agent-session-provider-handle-encoding'
import { agentJournalTurnBody } from '../../../../shared/agent-session-turn-record'
import type { TurnChangesReview, UnsavedTextGateway } from '../../../../shared/turn-changes-review'
import { parseUnifiedPatchHunks } from '../../../../shared/unified-patch-hunks'
import { listTreeChanges, snapshotWorkspaceTree } from '../../../git/turn-tree-snapshot'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../../native-chat/agent-session-journal/journal-host-database-test-support'
import {
  gitTreeTurnChanges,
  turnChangesIdentity
} from '../../../native-chat/agent-session-timeline/turn-changes-item'
import type {
  AgentSessionDispatchOutcome,
  StructuredAgentSessionAdapter
} from '../../../native-chat/agent-session-wire/structured-agent-session-adapter'
import { claudeAndCodexAgents } from '../../../native-chat/agent-session-wire/structured-agent-session-adapter-router-test-support'
import { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION,
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId
} from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { startsWhenPublished } from '../../../native-chat/agent-session-wire/structured-agent-session-instant-start.test-support'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/structured-agent-session-logger'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import { FileChangeNotes } from '../../../native-chat/turn-review/revert/file-change-notes'
import { openTestAgentSessionRecordStore } from '../../agent-session-record-store-test-harness'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { RpcDispatcher } from '../dispatcher'
import { readTurnDiff } from './structured-agent-session-turn-diff'
import { STRUCTURED_AGENT_SESSION_TURN_REVERT_METHODS } from './structured-agent-session-turn-revert'

const caller = { callerKey: 'desktop' }
const temps: string[] = []
let host: StructuredAgentSessionHost | null = null

afterEach(async () => {
  await host?.flushAllStreamedEvents()
  host = null
  setStructuredAgentSessionHost(null)
  closeTestJournalHostDatabases()
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function folder(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

const REVIEW: TurnChangesReview = { commandRan: false, otherWriters: [], reverted: [] }

type Collect = UnsavedTextGateway['collect']

async function chat(
  options: {
    review?: TurnChangesReview
    retain?: boolean
    gateway?: boolean
    duringCollect?: () => Promise<void>
  } = {}
) {
  const repo = await folder('quirky-turn-revert-repo-')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  git('init', '--quiet')
  git('config', 'user.name', 'Quirky Test')
  git('config', 'user.email', 'quirky@example.test')
  const write = (name: string, text: string) => writeFile(join(repo, name), text)
  const read = (name: string) => readFile(join(repo, name), 'utf8')
  await write('a.ts', 'one\n')
  await write('b.ts', 'one\n')
  git('add', '-A')
  git('commit', '--quiet', '-m', 'base')
  const snapshot = async () => {
    const taken = await snapshotWorkspaceTree(repo)
    if (!('tree' in taken)) {
      throw new Error('snapshot failed')
    }
    return taken.tree
  }
  const fromTree = await snapshot()
  await write('a.ts', 'two\n')
  await write('b.ts', 'two\n')
  const toTree = await snapshot()

  const state = await folder('quirky-turn-revert-state-')
  const store = await openTestAgentSessionRecordStore(state)
  const database = openTestJournalHostDatabase(state)
  const dispatch = vi.fn<StructuredAgentSessionAdapter['dispatch']>(
    async (): Promise<AgentSessionDispatchOutcome> => ({
      state: 'accepted',
      providerIdentity: {
        provider: 'codex',
        threadId: HOST_TEST_THREAD,
        turnId: `turn-${dispatch.mock.calls.length}`,
        ordinal: 0
      }
    })
  )
  const adapter = startsWhenPublished(
    {
      supportsCreate: () => true,
      supportsLocation: () => true,
      acquire: async (input) => ({
        process: {
          hostId: 'local',
          pid: 4100,
          processStartTimeMs: HOST_TEST_NOW,
          spawnToken: input.spawnToken
        },
        acquisitionGeneration: `generation-${input.fence}`,
        link: {
          linkId: `link-${input.fence}`,
          mintedAtFence: input.fence,
          observedAt: HOST_TEST_NOW,
          origin: 'created' as const,
          handle: codexProviderHandle(HOST_TEST_THREAD)
        }
      }),
      dispatch,
      cancelTurn: async () => ({ cancelled: false }),
      answerPrompt: async () => {},
      setOption: async () => {},
      releaseAcquisition: async () => true,
      closeSession: async () => true
    },
    () => host
  )
  const release = vi.fn(async () => undefined)
  const collect = vi.fn<Collect>(async () => {
    await options.duringCollect?.()
    return { texts: [], silentPaths: [], combinedDiffPaths: [], release }
  })
  host = new StructuredAgentSessionHost({
    agents: claudeAndCodexAgents(adapter),
    adapter,
    logger: createStructuredAgentSessionLogger(),
    store,
    journalDatabase: database,
    claimKeyId: 'key',
    now: () => HOST_TEST_NOW,
    resolveWorkspacePath: async () => repo,
    probeOwner: async () => ({ outcome: 'exit-observed' }),
    ...(options.gateway === false ? {} : { unsavedText: { collect } })
  })
  setStructuredAgentSessionHost(host)
  expect(await host.attach(caller, hostTestAttachParams(null))).toMatchObject({ ok: true })
  const journal = await host.conversationJournal(HOST_TEST_SESSION)
  const fence = () => store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence

  const files = await listTreeChanges(repo, fromTree, toTree)
  const review = 'review' in options ? options.review : REVIEW
  await journal.appendItem(
    turnChangesIdentity('t1'),
    gitTreeTurnChanges('t1', fromTree, toTree, files, review)!,
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  if (options.retain !== false) {
    await host.turnReview.retain(HOST_TEST_SESSION, { turnId: 't1', cwd: repo, fromTree, toTree })
  }
  const card = () => journal.itemBody(agentJournalItemKey(turnChangesIdentity('t1')))

  const hunks = async (path: string) => {
    const diff = await readTurnDiff(
      { itemBody: async () => card(), directory: async () => repo },
      't1',
      path
    )
    if (!diff.ok) {
      throw new Error('no diff')
    }
    const hunkIds = parseUnifiedPatchHunks(path, diff.patch).map((hunk) => hunk.id)
    return { kind: 'hunks' as const, path, hunkIds }
  }

  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with the host installed, dispatch reads only the runtime id.
    runtime: { getRuntimeId: () => 'runtime' } as unknown as QuirkyRuntimeService,
    methods: STRUCTURED_AGENT_SESSION_TURN_REVERT_METHODS
  })
  /** One request as a client builds it; sending it again is a retry. */
  const request = (targets: unknown[], turnId = 't1') => ({
    envelope: {
      sessionId: HOST_TEST_SESSION,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: fence(),
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.turnRevert',
        sessionId: HOST_TEST_SESSION,
        fields: { turnId, targets }
      })
    },
    turnId,
    targets
  })
  const call = async (params: unknown) => {
    const response = await dispatcher.dispatch({
      id: 'request',
      authToken: 'token',
      method: 'agentSession.turnRevert',
      params
    })
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return response.result
  }

  /** Sends a message and returns the words the adapter was handed. */
  const send = async (text: string): Promise<string> => {
    const sends = dispatch.mock.calls.length
    const body = hostTestMessage(text)
    await host!.send(caller, {
      envelope: {
        sessionId: HOST_TEST_SESSION,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: fence(),
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.send',
          sessionId: HOST_TEST_SESSION,
          fields: { body }
        })
      },
      body
    })
    await vi.waitFor(() => expect(dispatch.mock.calls.length).toBe(sends + 1), { timeout: 10_000 })
    const sent = dispatch.mock.calls[sends]![0]
    await vi.waitFor(() =>
      expect(journal.submission(sent.clientMessageId)?.dispatchState).not.toBe('pending')
    )
    return sent.body.blocks
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
  }

  const owedNote = () =>
    new FileChangeNotes(() => database).attach(HOST_TEST_SESSION, {
      kind: 'message',
      role: 'user',
      blocks: []
    } satisfies AgentJournalMessageItem)

  const statusRows = () =>
    journal
      .snapshot()
      .items.flatMap((item) => (item.body.kind === 'status' ? [item.body.text] : []))

  return {
    repo,
    read,
    write,
    journal,
    fence,
    card,
    hunks,
    request,
    call,
    send,
    dispatch,
    collect,
    release,
    owedNote,
    statusRows
  }
}

describe('agentSession.turnRevert', () => {
  it('reverts, records it on the card and tells the chat without starting a turn', async () => {
    const subject = await chat()

    const result = await subject.call(subject.request([await subject.hunks('a.ts')]))

    expect(result).toMatchObject({
      ok: true,
      value: { ok: true, files: [{ path: 'a.ts', state: 'reverted' }] }
    })
    expect(await subject.read('a.ts')).toBe('one\n')
    expect(await subject.read('b.ts')).toBe('two\n')
    const card = subject.card()
    expect(card?.kind === 'turn-changes' && card.review?.reverted).toEqual([
      ...(await subject.hunks('a.ts')).hunkIds,
      'a.ts'
    ])
    expect(subject.statusRows()).toEqual([
      'Reverted changes in a.ts. Pi will be told with your next message.'
    ])
    expect(subject.collect).toHaveBeenCalledWith({ workspaceId: 'workspace-1', paths: ['a.ts'] })
    expect(subject.release).toHaveBeenCalledTimes(1)
    expect(subject.dispatch).not.toHaveBeenCalled()
  })

  it('keeps what the card already recorded', async () => {
    const subject = await chat({ review: { ...REVIEW, reverted: ['earlier'] } })

    await subject.call(subject.request([await subject.hunks('a.ts')]))

    const card = subject.card()
    expect(card?.kind === 'turn-changes' && card.review?.reverted[0]).toBe('earlier')
    expect(card?.kind === 'turn-changes' && card.review?.reverted).toContain('a.ts')
  })

  it('tells the agent about two reverts with the next message, once', async () => {
    const subject = await chat()
    await subject.call(subject.request([await subject.hunks('a.ts')]))
    await subject.call(subject.request([await subject.hunks('b.ts')]))

    const first = await subject.send('carry on')
    await vi.waitFor(() => expect(subject.owedNote()).toBeNull())

    expect(first).toContain('"a.ts"')
    expect(first).toContain('"b.ts"')
    expect(first.endsWith('carry on')).toBe(true)
  })

  it('keeps the note when the send that carried it was refused', async () => {
    const subject = await chat()
    await subject.call(subject.request([await subject.hunks('a.ts')]))
    subject.dispatch.mockResolvedValueOnce({
      state: 'rejected',
      ...agentSessionFailureWords(agentSessionFailureFact('providerRejected'), {
        surface: 'rejection'
      })
    })

    expect(await subject.send('first')).toContain('"a.ts"')

    expect(subject.owedNote()).not.toBeNull()
  })

  it('applies a retried request once and gives the same answer', async () => {
    const subject = await chat()
    const request = subject.request([await subject.hunks('a.ts')])
    const first = await subject.call(request)
    await subject.write('a.ts', 'two\n')

    const again = await subject.call(request)

    expect(again).toMatchObject({ ok: true, replayed: true })
    expect(again).toHaveProperty('value', (first as { value: unknown }).value)
    expect(await subject.read('a.ts')).toBe('two\n')
    expect(subject.collect).toHaveBeenCalledTimes(1)
  })

  it('refuses a request whose payload is not the one its fingerprint covers', async () => {
    const subject = await chat()
    const request = subject.request([await subject.hunks('a.ts')])

    const result = await subject.call({ ...request, targets: [await subject.hunks('b.ts')] })

    expect(result).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_conflict' }
    })
    expect(await subject.read('b.ts')).toBe('two\n')
  })

  it('is busy while this chat has a running turn', async () => {
    const subject = await chat()
    const turn = {
      provider: 'codex',
      threadId: HOST_TEST_THREAD,
      turnId: 'running',
      ordinal: 0
    } as const
    await subject.journal.appendItem(
      turn,
      agentJournalTurnBody({
        turnId: 'running',
        state: 'running',
        userItemId: agentJournalSubmissionKey('message'),
        startedAt: HOST_TEST_NOW
      }),
      { fence: subject.fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )

    const result = await subject.call(subject.request([await subject.hunks('a.ts')]))

    expect(result).toMatchObject({ ok: true, value: { ok: false, reason: 'busy' } })
    expect(await subject.read('a.ts')).toBe('two\n')
    expect(subject.collect).not.toHaveBeenCalled()
  })

  it.each([
    ['view-only', 'a turn that can only be viewed', { review: { ...REVIEW, viewOnly: 'not-git' } }],
    ['view-only', 'a turn with no review', { review: undefined }],
    ['gone', 'a turn whose snapshots are not held', { retain: false }],
    ['gone', 'a turn whose card says it expired', { review: { ...REVIEW, viewOnly: 'expired' } }],
    ['view-only', 'a host that cannot ask windows', { gateway: false }]
  ] as const)('refuses with %s: %s', async (reason, _name, options) => {
    const subject = await chat(options)

    const result = await subject.call(subject.request([await subject.hunks('a.ts')]))

    expect(result).toMatchObject({ ok: true, value: { ok: false, reason } })
    expect(await subject.read('a.ts')).toBe('two\n')
  })

  it('is gone for a turn the chat does not have', async () => {
    const subject = await chat()

    const result = await subject.call(
      subject.request([{ kind: 'delete-created', path: 'a.ts' }], 'other')
    )

    expect(result).toMatchObject({ ok: true, value: { ok: false, reason: 'gone' } })
  })

  it('holds back a send until the revert is done, then lets it go', async () => {
    let finish = (): void => {}
    const held = new Promise<void>((resolve) => {
      finish = resolve
    })
    let started = (): void => {}
    const collecting = new Promise<void>((resolve) => {
      started = resolve
    })
    const subject = await chat({
      duringCollect: () => {
        started()
        return held
      }
    })
    const reverting = subject.call(subject.request([await subject.hunks('a.ts')]))
    await collecting

    let passed = false
    const sending = host!.rewindCheckpoints
      .captureTurnBaseline(HOST_TEST_SESSION, 'message')
      .then((release) => {
        passed = true
        release()
      })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(passed).toBe(false)
    finish()
    await reverting
    await sending

    expect(passed).toBe(true)
  })

  it('gives the workspace back when the revert throws', async () => {
    const subject = await chat()
    subject.collect.mockRejectedValueOnce(new Error('windows broke'))

    await expect(subject.call(subject.request([await subject.hunks('a.ts')]))).rejects.toThrow()
    const release = await host!.rewindCheckpoints.captureTurnBaseline(HOST_TEST_SESSION, 'message')
    release()
    const next = await subject.call(subject.request([await subject.hunks('a.ts')]))

    expect(next).toMatchObject({ ok: true, value: { ok: true } })
  })

  it('still answers with the files when the card cannot be updated', async () => {
    const subject = await chat()
    const target = await subject.hunks('a.ts')
    const write = vi.spyOn(subject.journal, 'appendResolvedItem')
    write.mockRejectedValueOnce(new Error('disk full'))

    const result = await subject.call(subject.request([target]))
    expect(write).toHaveBeenCalled()

    expect(result).toMatchObject({
      ok: true,
      value: { ok: true, files: [{ path: 'a.ts', state: 'reverted' }] }
    })
    expect(subject.owedNote()).not.toBeNull()
  })

  it('leaves no note behind for a deleted chat', async () => {
    const subject = await chat()
    await subject.call(subject.request([await subject.hunks('a.ts')]))
    expect(subject.owedNote()).not.toBeNull()

    await host!.purgeConversation(HOST_TEST_SESSION, async () => {})

    expect(subject.owedNote()).toBeNull()
  })

  it('keeps the note of a chat whose deletion failed', async () => {
    const subject = await chat()
    await subject.call(subject.request([await subject.hunks('a.ts')]))
    vi.spyOn(host!.deps.store, 'purgeConversation').mockRejectedValueOnce(new Error('disk full'))

    await expect(host!.purgeConversation(HOST_TEST_SESSION, async () => {})).rejects.toThrow(
      'disk full'
    )

    expect(subject.owedNote()).not.toBeNull()
  })
})
