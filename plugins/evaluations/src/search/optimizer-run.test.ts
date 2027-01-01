import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Context } from '@quirky/plugin-sdk'
import { openAttemptFolders, openFolders, takeResult } from '../experiments/attempt-folders'
import {
  openRecordedFixture,
  person,
  statement,
  type RecordedFixture
} from '../experiments/recorded-experiment.fixture'
import { awaitedWork, checkId, checkProgress } from './check-attempts'
import { draftingAttempt } from './imported-drafts'
import { searchFile, setup } from './manual-search.fixture'
import {
  addManualSearch,
  awaitedCheck,
  loadManualSearch,
  saveManualSearch,
  searchState
} from './manual-search'
import {
  OPTIMIZER_CONTRACTS,
  optimizerStopOperationId,
  type OptimizerSupport
} from './optimizer-worker'
import {
  approveOptimizerRun,
  disableOptimizerRun,
  loadOptimizerBinding,
  openOptimizerRows,
  optimizerRowBySend,
  OPTIMIZER_DRAFT,
  OPTIMIZER_RUN,
  reconcileOptimizerDraft
} from './optimizer-run'
import { previewSearch, searchPorts, startSearch } from './search-opening'
import { draftRequestSchema } from './search-ports'
import { searchKeyOf } from './search-run'
import { advanceManualSearch, endSearch } from './search-steps'
import type { SearchFile } from './search-file'

// Four independent families (8 attempts per check, half the full corpus): familyUnits groups
// by family, so at confidence 0.8 (tail 0.1) three families bound a perfect score at
// 0.1^(1/3) = 0.464, below the 0.5 pass-rate limit; four bound it at 0.1^(1/4) = 0.562.
const FAMILIES = ['alpha', 'beta', 'gamma', 'delta']
const personActor = person

type FakeChat = {
  operationId: string
  sessionId: string
  workspaceId: string
  state: 'working' | 'ended'
  replyText: string | null
  startedAtMs: number
}

function fakeProvider() {
  const chats = new Map<string, FakeChat>()
  const starts: string[] = []
  const stops: string[] = []
  const folders: {
    operationId: string
    name: string
    workspaceId: string
    seedFiles: unknown
  }[] = []
  const deleted: string[] = []
  let support: Record<string, unknown> = {
    isolated: true,
    readOnlyTools: ['Read'],
    filesOutsideWorkspace: 'denied',
    workspaceWrites: 'confined',
    hardCostCap: true,
    reason: null
  }
  let loseReply = false
  let refuseDeletes = false
  let replyArtifact: unknown = setup('Read the diff.')
  const chatOf = (sessionId: string): FakeChat => {
    const chat = [...chats.values()].find((item) => item.sessionId === sessionId)
    if (!chat) {
      throw new Error('chat_unknown')
    }
    return chat
  }
  const sessions = {
    accessSupport: async () => support,
    startChat: async (input: { operationId: string; workspaceId: string }) => {
      starts.push(input.operationId)
      const known = chats.get(input.operationId)
      if (known) {
        return {
          status: 'started' as const,
          sessionId: known.sessionId,
          agent: 'claude',
          model: 'claude-sonnet',
          startedAt: new Date(known.startedAtMs).toISOString()
        }
      }
      const chat: FakeChat = {
        operationId: input.operationId,
        sessionId: `session-${chats.size + 1}`,
        workspaceId: input.workspaceId,
        state: 'working',
        replyText: null,
        startedAtMs: Date.now()
      }
      chats.set(chat.operationId, chat)
      if (loseReply) {
        loseReply = false
        throw new Error('reply_lost')
      }
      return {
        status: 'started' as const,
        sessionId: chat.sessionId,
        agent: 'claude',
        model: 'claude-sonnet',
        startedAt: new Date(chat.startedAtMs).toISOString()
      }
    },
    readChat: async ({ sessionId }: { sessionId: string }) => {
      const chat = [...chats.values()].find((item) => item.sessionId === sessionId)
      if (!chat) {
        return { found: false as const }
      }
      return {
        found: true as const,
        state: chat.state === 'working' ? ('working' as const) : ('ended' as const),
        agentEnded: chat.state === 'ended',
        startedAt: new Date(chat.startedAtMs).toISOString(),
        endedAt: chat.state === 'ended' ? new Date(chat.startedAtMs + 60_000).toISOString() : null,
        model: 'claude-sonnet',
        permissionMode: 'ask',
        cost: {
          micros: 1_000,
          currency: 'USD' as const,
          quality: (chat.state === 'ended' ? 'reported' : 'partial') as 'reported' | 'partial',
          isComplete: chat.state === 'ended'
        },
        limits: null,
        newestTurn:
          chat.state === 'working'
            ? {
                operationId: chat.operationId,
                finishedAt: null,
                model: 'claude-sonnet',
                outcome: 'running' as const
              }
            : {
                operationId: chat.operationId,
                finishedAt: new Date(chat.startedAtMs + 60_000).toISOString(),
                model: 'claude-sonnet',
                outcome: 'completed' as const
              },
        undelivered: null,
        hasOtherMessages: false
      }
    },
    readReply: async ({ sessionId }: { sessionId: string }) => {
      const chat = [...chats.values()].find((item) => item.sessionId === sessionId)
      if (!chat) {
        return { found: false as const }
      }
      return {
        found: true as const,
        reply:
          chat.state === 'ended' && chat.replyText !== null
            ? {
                operationId: chat.operationId,
                finishedAt: new Date(chat.startedAtMs + 60_000).toISOString(),
                model: 'claude-sonnet',
                text: chat.replyText,
                isComplete: true,
                outcome: 'completed' as const
              }
            : null
      }
    },
    stop: async ({ operationId, sessionId }: { operationId: string; sessionId: string }) => {
      stops.push(operationId)
      const chat = [...chats.values()].find((item) => item.sessionId === sessionId)
      if (chat) {
        chat.state = 'ended'
      }
      return { status: 'stopped' as const }
    },
    receipt: async ({ operationId }: { operationId: string }) => {
      const chat = chats.get(operationId)
      return chat
        ? {
            state: 'started' as const,
            sessionId: chat.sessionId,
            surface: 'chat' as const,
            agent: 'claude',
            startedAt: new Date(chat.startedAtMs).toISOString(),
            prompt: 'sent' as const
          }
        : { state: 'missing' as const }
    }
  }
  const workspaces = {
    createFolder: async (input: {
      operationId: string
      projectKey: string
      name: string
      seedFiles?: { relativePath: string; content: string }[]
    }) => {
      const known = folders.find((folder) => folder.operationId === input.operationId)
      if (known) {
        return {
          status: 'created' as const,
          workspaceId: known.workspaceId,
          hostId: 'host-1',
          path: `/tmp/${known.workspaceId}`,
          createdFiles: []
        }
      }
      const isTaken = folders.some(
        ({ name, workspaceId }) => name === input.name && !deleted.includes(workspaceId)
      )
      if (isTaken) {
        return { status: 'refused' as const, code: 'already_exists', reason: 'Name taken' }
      }
      const folder = {
        operationId: input.operationId,
        name: input.name,
        workspaceId: `folder-${folders.length + 1}`,
        seedFiles: input.seedFiles ?? []
      }
      folders.push(folder)
      return {
        status: 'created' as const,
        workspaceId: folder.workspaceId,
        hostId: 'host-1',
        path: `/tmp/${folder.workspaceId}`,
        createdFiles: []
      }
    },
    deleteFolder: async (input: { operationId: string; workspaceId: string }) => {
      if (refuseDeletes) {
        return { status: 'refused' as const, code: 'scope_denied', reason: 'Not allowed' }
      }
      deleted.push(input.workspaceId)
      return { status: 'deleted' as const }
    }
  }
  const contracts: Record<string, number> = Object.fromEntries(
    OPTIMIZER_CONTRACTS.map((name) => [name, 1])
  )
  return {
    context: { sessions, workspaces, contracts } as unknown as Pick<
      Context,
      'sessions' | 'workspaces' | 'contracts'
    >,
    chats,
    starts,
    stops,
    folders,
    deleted,
    // SAFETY: the fake support record carries the host shape; setSupport widens it on purpose.
    probeSupport: () => support as unknown as OptimizerSupport,
    setSupport(next: Record<string, unknown>): void {
      support = { ...support, ...next }
    },
    loseNextReply(): void {
      loseReply = true
    },
    setReplyArtifact(next: unknown): void {
      replyArtifact = next
    },
    setRefuseDeletes(next: boolean): void {
      refuseDeletes = next
    },
    endChat(sessionId: string): void {
      const chat = chatOf(sessionId)
      chat.state = 'ended'
      chat.replyText = JSON.stringify({
        hypothesis: 'A sharper prompt passes the same tests for less.',
        expectedTradeoff: 'Same time, less cost.',
        artifact: replyArtifact
      })
    }
  }
}

const probeOf = (fake: ReturnType<typeof fakeProvider>) => ({
  contracts: Object.fromEntries(OPTIMIZER_CONTRACTS.map((name) => [name, 1])),
  support: fake.probeSupport()
})

const choice = { agent: 'claude', model: 'claude-sonnet', costMicros: 1_000_000, activeMs: 600_000 }

let fixture: RecordedFixture
let searchId: string
let file: SearchFile

let seeded = false

// Exactly one fresh store per test (opened in beforeEach, closed once in afterEach).
// seedSearch only creates the file/search on that store, once; a second seeding with a
// change is a test bug and fails loudly instead of silently re-seeding a closed database.
function seedSearch(change: Partial<SearchFile> = {}): void {
  if (seeded) {
    if (Object.keys(change).length > 0) {
      throw new Error('seedSearch: search already seeded for this test')
    }
    return
  }
  seeded = true
  // Test-only admission for the trimmed cohort: four families cannot meet the shared fixture's
  // minimumUnits of 8, and at confidence 0.8 a perfect score over four family units bounds at
  // 0.562, below the shared 0.7 pass-rate limit. Production and shared fixtures stay as-is.
  file = searchFile({
    minimumUnits: FAMILIES.length,
    metrics: [
      { id: 'hidden-tests-passed', tolerance: 0, limit: 0.5 },
      { id: 'cost', tolerance: 0, limit: null }
    ],
    ...change
  })
  searchId = addManualSearch(fixture.store, { operationId: 'search-1', file, by: personActor })
}

beforeEach(async () => {
  fixture = await openRecordedFixture(FAMILIES)
  seeded = false
})

afterEach(() => fixture.db.close())

function startPlanned(change?: Partial<SearchFile>): void {
  seedSearch(change)
  const { store } = fixture
  const preview = previewSearch(store, searchId, Date.now())
  expect(preview.reasons).toEqual([])
  startSearch(store, searchId, { shownDigest: preview.digest, by: personActor }, Date.now())
}

async function makeAttempts(context: ReturnType<typeof fakeProvider>['context']): Promise<void> {
  const { store } = fixture
  let advances = 0
  let lastDone = -1
  for (;;) {
    const awaited = awaitedCheck(store, searchId)
    const progress = awaited === null ? null : checkProgress(store, checkId(searchId, awaited))
    if (progress?.isReadyForTests) {
      return
    }
    let progressed = false
    if (awaited !== null && progress !== null && progress.attempts > 0) {
      const id = checkId(searchId, awaited)
      await openAttemptFolders(store, id, Date.now() + 60_000, awaitedWork)
      for (const folder of openFolders(store, id)) {
        await fixture.solve(folder, 1)
        await takeResult(store, folder.workspaceId, statement(), personActor, awaitedWork)
      }
      const done = checkProgress(store, id)?.done ?? 0
      progressed = done > lastDone
      lastDone = Math.max(lastDone, done)
    }
    if (progressed) {
      continue
    }
    // No awaited check, no planned attempts, or folders persisted without a recorded
    // result: only a search pass can move the state (settle the draft, plan the check,
    // expire the lease). Bounded, and the failure names the actual progress state.
    advances += 1
    if (advances > 64) {
      throw new Error(
        `makeAttempts made no progress: check=${awaited ?? 'none'} progress=${JSON.stringify(progress)} advances=${advances}`
      )
    }
    await advance(context)
  }
}

function advance(context?: ReturnType<typeof fakeProvider>['context']): Promise<void> {
  fixture.clock.time += 60_000
  const { store, clock } = fixture
  return advanceManualSearch(
    (work) => work(store),
    store.projectKey,
    searchId,
    { now: () => clock.time, deadline: clock.time + 30_000 },
    context
  )
}

/** Baseline attempts done and the search opened, with the optimizer approved first. */
async function openWithOptimizer(
  fake: ReturnType<typeof fakeProvider>,
  change?: Partial<SearchFile>
): Promise<void> {
  const { store } = fixture
  startPlanned(change)
  const approved = approveOptimizerRun(
    store,
    searchId,
    probeOf(fake),
    choice,
    personActor,
    Date.now()
  )
  if (approved.length > 0) {
    throw new Error(JSON.stringify(approved))
  }
  await makeAttempts(fake.context)
  await advance(fake.context)
}

it('approves once, immutably, and only on a host that proves every guarantee', () => {
  seedSearch()
  const { store } = fixture
  expect(
    approveOptimizerRun(
      store,
      searchId,
      probeOf(fakeProvider()),
      choice,
      personActor,
      Date.now()
    ).map(({ code }) => code)
  ).toEqual(['optimizer_search_not_started'])
  startPlanned()
  const weak = fakeProvider()
  weak.setSupport({ filesOutsideWorkspace: 'not-denied' })
  expect(
    approveOptimizerRun(store, searchId, probeOf(weak), choice, personActor, Date.now()).map(
      ({ code }) => code
    )
  ).toEqual(['optimizer_files_outside_workspace'])
  expect(loadOptimizerBinding(store, searchId)).toBeNull()
  const fake = fakeProvider()
  expect(
    approveOptimizerRun(store, searchId, probeOf(fake), choice, personActor, Date.now())
  ).toEqual([])
  expect(loadOptimizerBinding(store, searchId)).toMatchObject({
    state: 'enabled',
    agent: 'claude',
    model: 'claude-sonnet',
    costMicros: 1_000_000
  })
  expect(
    approveOptimizerRun(store, searchId, probeOf(fake), choice, personActor, Date.now()).map(
      ({ code }) => code
    )
  ).toEqual(['optimizer_already_approved'])
  disableOptimizerRun(store, searchId, Date.now())
  expect(
    approveOptimizerRun(store, searchId, probeOf(fake), choice, personActor, Date.now()).map(
      ({ code }) => code
    )
  ).toEqual(['optimizer_disabling'])
})

it('keeps manual drafting on an old host without sessions, approval or not', async () => {
  const fake = fakeProvider()
  startPlanned()
  const approved = approveOptimizerRun(
    fixture.store,
    searchId,
    probeOf(fake),
    choice,
    personActor,
    Date.now()
  )
  expect(approved).toEqual([])
  await makeAttempts(fake.context)
  await advance()
  expect(fake.starts).toHaveLength(0)
  const state = searchState(fixture.store, searchId)
  expect(state?.policy.models).toEqual(['claude-sonnet'])
  const drafting = draftingAttempt(fixture.store, searchId)
  expect(drafting?.attemptId).toBeTruthy()
  const key = searchKeyOf(fixture.store.projectKey, searchId)
  const send = fixture.store.records.sends(key).find((row) => row.kind === 'draft')
  if (!send) {
    throw new Error('draft_send_missing')
  }
  const request = draftRequestSchema.parse(send.request)
  const ports = searchPorts(fixture.store, searchId, file)
  expect(await ports.worker.start(request, file.baseline.artifact)).toMatchObject({
    status: 'started',
    reference: `person:${request.brief.attemptId}`
  })
  expect(fake.starts).toHaveLength(0)
})

it('drafts through the real search route, seeds only the parent inputs and closes the folder', async () => {
  const fake = fakeProvider()
  // Exactly one draft granted up front (consistent stop/budget schema): after that draft
  // settles and its folder closes, the exhausted search must not launch a replacement.
  // shortlistLimit 2 still fits the schema (max 8) with a single candidate.
  await openWithOptimizer(fake, {
    limits: { costMicros: 100_000_000, attemptCostMicros: 500_000, drafts: 1, days: 30 },
    stopAfterDraftsWithoutProgress: 1
  })
  const objectiveBefore = loadManualSearch(fixture.store, searchId).value.start?.objective
  expect(fake.starts).toHaveLength(1)
  expect(fake.folders).toHaveLength(1)
  const [folder] = fake.folders
  expect(JSON.stringify(folder.seedFiles)).toContain('parent-artifact.json')
  expect(JSON.stringify(folder.seedFiles)).toContain('Read every file.')
  const [chat] = [...fake.chats.values()]
  fake.endChat(chat.sessionId)
  await advance(fake.context)
  await makeAttempts(fake.context)
  await advance(fake.context)
  await advance(fake.context)
  const state = searchState(fixture.store, searchId)
  const drafted = Object.values(state?.attempts ?? {}).filter(
    (attempt) => attempt.candidate !== null
  )
  expect(drafted).toHaveLength(1)
  expect(loadManualSearch(fixture.store, searchId).value.drafts).toEqual({})
  expect(loadManualSearch(fixture.store, searchId).value.start?.objective).toEqual(objectiveBefore)
  expect(fake.deleted).toEqual([folder.workspaceId])
  expect(openOptimizerRows(fixture.store, searchId)).toEqual([])
  expect(optimizerRowBySend(fixture.store, [...fake.chats.keys()][0])?.phase).toBe('done')
  expect(fake.starts).toHaveLength(1)
  expect(fake.chats.size).toBe(1)
})

it('discards a draft that changes a protected input, and still closes its folder', async () => {
  const fake = fakeProvider()
  fake.setReplyArtifact({ prompt: 'Read the diff.', scoring: { passAt: 2 } })
  await openWithOptimizer(fake)
  const [chat] = [...fake.chats.values()]
  fake.endChat(chat.sessionId)
  await advance(fake.context)
  await advance(fake.context)
  const state = searchState(fixture.store, searchId)
  const attempts = Object.values(state?.attempts ?? {})
  const codes = attempts.flatMap((attempt) => attempt.reasons.map(({ code }) => code))
  expect(codes).toContain('protected_path_changed')
  expect(fake.deleted).toHaveLength(1)
})

it('finds a chat whose reply was lost, after a restart, without starting another', async () => {
  const fake = fakeProvider()
  fake.loseNextReply()
  await openWithOptimizer(fake)
  expect(fake.starts).toHaveLength(1)
  const [chat] = [...fake.chats.values()]
  fake.endChat(chat.sessionId)
  await advance(fake.context)
  await advance(fake.context)
  expect(fake.starts).toHaveLength(1)
  expect(fake.chats.size).toBe(1)
  const state = searchState(fixture.store, searchId)
  const drafted = Object.values(state?.attempts ?? {}).filter(
    (attempt) => attempt.candidate !== null
  )
  expect(drafted.length).toBeGreaterThan(0)
})

it('stops the optimizer chat and closes its folder on cancel', async () => {
  const fake = fakeProvider()
  await openWithOptimizer(fake)
  expect(fake.starts).toHaveLength(1)
  endSearch(fixture.store, searchId, 'cancelled', Date.now())
  await advance(fake.context)
  await advance(fake.context)
  expect(fake.stops).toEqual([optimizerStopOperationId([...fake.chats.keys()][0])])
  expect(fake.deleted).toHaveLength(1)
  expect(loadOptimizerBinding(fixture.store, searchId)?.state).toBe('enabled')
})

it('resumes manual drafting after disable drains, and drops the binding', async () => {
  const fake = fakeProvider()
  await openWithOptimizer(fake)
  const [chat] = [...fake.chats.values()]
  fake.endChat(chat.sessionId)
  await advance(fake.context)
  disableOptimizerRun(fixture.store, searchId, Date.now())
  await makeAttempts(fake.context)
  await advance(fake.context)
  await advance(fake.context)
  expect(loadOptimizerBinding(fixture.store, searchId)).toBeNull()
  expect(
    fixture.store.records
      .openStates(fixture.store.projectKey, OPTIMIZER_RUN)
      .some((key) => key.stateId === searchId)
  ).toBe(false)
}, 60_000)

it('keeps a refused folder deletion outstanding, then reconciles it on a later pass', async () => {
  const fake = fakeProvider()
  fake.setRefuseDeletes(true)
  await openWithOptimizer(fake)
  const [chat] = [...fake.chats.values()]
  fake.endChat(chat.sessionId)
  await advance(fake.context)
  const outstanding = optimizerRowBySend(fixture.store, chat.operationId)
  expect(outstanding?.phase).toBe('closing')
  expect(outstanding?.problem).toBe('cleanup_outstanding')
  expect(fake.deleted).toEqual([])
  fake.setRefuseDeletes(false)
  await advance(fake.context)
  expect(fake.deleted).toEqual([fake.folders[0].workspaceId])
  expect(optimizerRowBySend(fixture.store, chat.operationId)?.phase).toBe('done')
})

it('goes on with an outstanding folder cleanup once its search is over', async () => {
  const { store } = fixture
  const fake = fakeProvider()
  fake.setRefuseDeletes(true)
  await openWithOptimizer(fake)
  const [chat] = [...fake.chats.values()]
  fake.endChat(chat.sessionId)
  await advance(fake.context)
  const [waiting] = store.records.openStates(store.projectKey, OPTIMIZER_DRAFT)
  fake.setRefuseDeletes(false)
  await reconcileOptimizerDraft(store, waiting.stateId, fake.context)
  expect(fake.deleted).toEqual([])

  saveManualSearch(store, searchId, (current) => current, false)
  await reconcileOptimizerDraft(store, waiting.stateId, fake.context)
  expect(fake.deleted).toEqual([fake.folders[0].workspaceId])
  expect(store.records.openStates(store.projectKey, OPTIMIZER_DRAFT)).toEqual([])
})
