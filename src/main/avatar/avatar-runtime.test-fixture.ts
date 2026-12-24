import { vi, type Mock } from 'vitest'
import type {
  AvatarLogEntry,
  AvatarSessionState,
  AvatarSettings
} from '../../shared/avatar/avatar-types'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session-journal-types'
import type { AgentMessageSource } from '../../shared/agent-session-message-source'
import type { AgentSessionStatusEvent } from '../../shared/agent-session-wire'
import type { AgentSessionTurnCompletionEvent } from '../../shared/agent-session-turn-completion-wire'
import type { StandingRule } from '../../shared/avatar/avatar-visible-rules'
import { AvatarDatabase } from './avatar-database'
import { AVATAR_TOOL_FULL_NAME } from './avatar-launch-binding'
import { readAvatarRules, type WorkstreamRuleReader } from './avatar-rule-read'
import { AvatarRuntime } from './avatar-runtime'
import type {
  AvatarLauncher,
  AvatarMercuryPort,
  AvatarPresencePort,
  AvatarSessionHost
} from './avatar-runtime-ports'
import { createAvatarStores, type AvatarStores } from './avatar-stores'
import type { AvatarGateHoldIds } from './avatar-gate-hold-ids'

// operation ids embed a 13-digit epoch, so the clock must look like a real one
export const NOW = 1_765_000_000_000
export const HOME = {
  folderWorkspaceId: 'home-1',
  workspaceKey: 'folder:home-1',
  folderPath: '/p/home'
} as const

type SentTurn = { callerKey: string; clientMessageId: string; text: string }
type ClearAnswer = { ok: true; value: object } | { ok: false; refusal: { code: string } }

function contextUsageAt(percentage: number) {
  return {
    used: {
      kind: 'report' as const,
      model: 'claude-test',
      usedTokens: percentage * 1000,
      windowTokens: 100_000,
      percentage,
      categories: [],
      capturedAt: 1
    }
  }
}

type SendMutation = {
  envelope: { clientOperationId: string }
  body: { blocks: { type: string; text: string }[]; from?: AgentMessageSource }
}
type SendAnswer = {
  ok: true
  value: {
    clientMessageId: string
    submission: { clientMessageId: string; dispatchState: 'accepted'; providerItemId: null }
  }
}
type ContextUsage = ReturnType<typeof contextUsageAt>

export type FakeQueuedCard = {
  messageId: string
  state: 'waiting' | 'returned'
  returnedReason?: string | null
  fingerprint?: string
}

/** The host's journal as a test sets it: rows, submissions, queued messages and working state. */
export type FakeJournal = {
  items: AgentJournalRenderItem[]
  submissions: AgentJournalSubmission[]
  working: boolean
  percent: number
  clearAnswers: ClearAnswer[]
  queued: FakeQueuedCard[]
}

export type FakeHost = {
  host: AvatarSessionHost
  raw: {
    send: Mock<(caller: { callerKey: string }, mutation: SendMutation) => Promise<SendAnswer>>
    conversationCommand: Mock<() => Promise<ClearAnswer>>
    close: Mock<() => Promise<void>>
    readOptions: Mock<() => Promise<{ contextUsage: { current: ContextUsage } }>>
  }
  journal: FakeJournal
  sent: SentTurn[]
  completeTurn(sessionId: string, turnId: string): void
  working(sessionId: string): void
}

/** A structured host that records what the runtime asks of it; tests drive its feeds by hand. */
export function fakeHost(): FakeHost {
  const journal: FakeJournal = {
    items: [],
    submissions: [],
    working: false,
    percent: 0,
    clearAnswers: [],
    queued: []
  }
  const sent: SentTurn[] = []
  const feeds: {
    status?: (event: AgentSessionStatusEvent) => void
    completion?: (event: AgentSessionTurnCompletionEvent) => void
  } = {}
  const host = {
    deps: { store: { getRecord: () => ({ lease: { runtimeFence: 7 } }) } },
    send: vi.fn(
      async (caller: { callerKey: string }, mutation: SendMutation): Promise<SendAnswer> => {
        const clientMessageId = mutation.envelope.clientOperationId
        sent.push({
          callerKey: caller.callerKey,
          clientMessageId,
          text: mutation.body.blocks[0]!.text
        })
        return {
          ok: true,
          value: {
            clientMessageId,
            submission: { clientMessageId, dispatchState: 'accepted', providerItemId: null }
          }
        }
      }
    ),
    waitForSendSettlement: vi.fn(),
    conversationCommand: vi.fn(
      async (): Promise<ClearAnswer> => journal.clearAnswers.shift() ?? { ok: true, value: {} }
    ),
    subscribeStatus: (subscriber: { emit: (event: AgentSessionStatusEvent) => void }) => {
      feeds.status = subscriber.emit
      return () => {}
    },
    subscribeTurnCompletions: (subscriber: {
      emit: (event: AgentSessionTurnCompletionEvent) => void
    }) => {
      feeds.completion = subscriber.emit
      return () => {}
    },
    history: async () => ({
      ok: true,
      page: {
        items: journal.items,
        submissions: journal.submissions,
        queuedMessages: journal.queued
      }
    }),
    isWorking: async () => journal.working,
    close: vi.fn(async () => {}),
    readOptions: vi.fn(async () => ({
      contextUsage: { current: contextUsageAt(journal.percent) }
    })),
    conversationJournal: async () => ({
      submission: (id: string) =>
        journal.submissions.find((row) => row.clientMessageId === id) ?? null,
      queuedMessages: {
        list: () => journal.queued,
        returnUnsent: async (row: FakeQueuedCard, reason: string) => {
          const card = journal.queued.find(
            (entry) => entry.messageId === row.messageId && entry.state === 'waiting'
          )
          if (!card) {
            return false
          }
          card.state = 'returned'
          card.returnedReason = reason
          return true
        }
      }
    })
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime calls only the members built above; the rest of the host is never read.
    host: host as unknown as AvatarSessionHost,
    raw: host,
    journal,
    sent,
    completeTurn: (sessionId: string, turnId: string) =>
      feeds.completion?.({
        type: 'completion',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime reads only the session and turn ids of a completion.
        completion: { sessionId, turnId, outcome: 'completed', completedAt: 1 } as never
      }),
    working: (sessionId: string) =>
      feeds.status?.({
        type: 'status',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime reads only the session id and status of a summary.
        session: { sessionId, status: 'working' } as never
      })
  }
}

type FakeLauncher = AvatarLauncher & {
  ensureHome: Mock<AvatarLauncher['ensureHome']>
  launch: Mock<AvatarLauncher['launch']>
  resume: Mock<AvatarLauncher['resume']>
  providerConversationOf: Mock<AvatarLauncher['providerConversationOf']>
  sessionHealth: Mock<AvatarLauncher['sessionHealth']>
}

function fakeLauncher(): { launcher: FakeLauncher; die: (sessionId: string) => void } {
  let minted = 0
  let deathListener: ((sessionId: string) => void) | null = null
  const launcher: FakeLauncher = {
    ensureHome: vi.fn<AvatarLauncher['ensureHome']>(async () => HOME),
    mintSessionId: () => `avatar-${++minted}`,
    launch: vi.fn<AvatarLauncher['launch']>(async () => ({ tabId: 'tab-1' })),
    resume: vi.fn<AvatarLauncher['resume']>(async () => {}),
    providerConversationOf: vi.fn<AvatarLauncher['providerConversationOf']>(() => 'provider-1'),
    sessionHealth: vi.fn<AvatarLauncher['sessionHealth']>(() => 'alive'),
    onDeath: async (listener: (sessionId: string) => void) => {
      deathListener = listener
      return () => {}
    },
    worktreeIdOf: async () => 'folder:home-1'
  }
  return {
    launcher,
    die: (sessionId: string) => {
      deathListener?.(sessionId)
    }
  }
}

export type AvatarRigOptions = {
  stores?: AvatarStores
  host?: FakeHost
  saved?: AvatarSessionState
  settings?: Partial<AvatarSettings>
  mercury?: AvatarMercuryPort
  /** The rig's clock; `NOW` unless a test moves time. */
  now?: () => number
  /** Also told of every presence change, e.g. a real hold the test wires over the rig's stores. */
  presence?: (stores: AvatarStores) => AvatarPresencePort
  /** The avatar gate's own cards, shared with a gate harness so its approvals can be recognised. */
  ownHolds?: AvatarGateHoldIds
}

/** Workstreams by id with their standing rules, read the way the workstream service lists them. */
export type FakeWorkstreams = Map<string, StandingRule[]>

function workstreamReader(workstreams: FakeWorkstreams): WorkstreamRuleReader {
  return {
    list: async () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rules read uses only each summary's id.
      [...workstreams.keys()].map((id) => ({ id }) as never),
    get: (id) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rules read uses only the workstream's rules.
      ({ workstream: { rules: workstreams.get(id) ?? [] }, liveWorkerCount: 0 }) as never
  }
}

/** A standing rule you added to a workstream. */
export function standingRule(id: string, text: string): StandingRule {
  return {
    id,
    text,
    createdBy: 'user',
    createdAt: '2026-12-04T23:54:39.519Z',
    removedAt: null
  }
}

/** One runtime over in-memory stores, a fake host and launcher, and recorded presence and timers. */
export type AvatarRig = {
  runtime: AvatarRuntime
  stores: AvatarStores
  workstreams: FakeWorkstreams
  host: FakeHost
  launcher: FakeLauncher
  die: (sessionId: string) => void
  presence: boolean[]
  timers: { run: () => void; delayMs: number }[]
  saved: () => AvatarSessionState | null
  logKinds: () => AvatarLogEntry['kind'][]
}

export function setup(options: AvatarRigOptions = {}): AvatarRig {
  const now = options.now ?? ((): number => NOW)
  const stores = options.stores ?? createAvatarStores(new AvatarDatabase(':memory:'), now)
  let saved: AvatarSessionState | null = options.saved ?? null
  const presence: boolean[] = []
  const timers: { run: () => void; delayMs: number }[] = []
  const settings: AvatarSettings = {
    enabled: true,
    engine: { agent: 'claude', model: null },
    fallback: null,
    ...options.settings
  }
  const host = options.host ?? fakeHost()
  const { launcher, die } = fakeLauncher()
  const workstreams: FakeWorkstreams = new Map()
  const alsoPresence = options.presence?.(stores)
  const runtime = new AvatarRuntime({
    settings: () => settings,
    setEnabledSetting: (enabled) => {
      settings.enabled = enabled
    },
    isDesktopHost: true,
    stores,
    visibleRules: async () =>
      (
        await readAvatarRules({
          rules: stores.rules,
          workstreams: () => workstreamReader(workstreams)
        })
      ).visible,
    stateFile: {
      load: () => saved,
      save: (state) => {
        saved = state
      }
    },
    host: async () => host.host,
    launcher,
    gate: { invoke: async () => ({ result: null }), endTurn: () => {} },
    presence: {
      setPresent: (present) => {
        presence.push(present)
        alsoPresence?.setPresent(present)
      }
    },
    ...(options.mercury ? { mercury: options.mercury } : {}),
    ...(options.ownHolds ? { ownHolds: options.ownHolds } : {}),
    now,
    setTimer: (run, delayMs) => {
      timers.push({ run, delayMs })
      return () => {}
    },
    logger: { info: () => {}, warn: () => {} }
  })
  return {
    runtime,
    stores,
    workstreams,
    host,
    launcher,
    die,
    presence,
    timers,
    saved: () => saved,
    logKinds: () => stores.log.list().map((entry) => entry.kind)
  }
}

/** Starts fresh and passes the init probe, so the avatar is running on `avatar-1`. */
export async function running(options: AvatarRigOptions = {}): Promise<AvatarRig> {
  const rig = setup(options)
  await rig.runtime.start()
  rig.runtime.launchBinding().observeInit('avatar-1', [AVATAR_TOOL_FULL_NAME])
  return rig
}

export function runningTurn(
  turnId: string,
  userItemId: string,
  sequence: number
): AgentJournalRenderItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: turn reading uses only the item's sequence, root-ness and turn body.
  return {
    itemId: `turn:${turnId}`,
    revision: 1,
    sequence,
    observedAt: 1,
    body: { kind: 'turn', turnId, state: 'running', userItemId }
  } as AgentJournalRenderItem
}

export function userRow(itemId: string, sequence: number, text: string): AgentJournalRenderItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a user row is read for its id, role and text blocks only.
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: 1,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
  } as AgentJournalRenderItem
}

/** The submission behind a turn's root row; by default your own send from a client. */
export function rootSubmission(
  providerItemId: string,
  overrides: Partial<AgentJournalSubmission> = {}
): AgentJournalSubmission {
  return {
    clientMessageId: `send-${providerItemId}`,
    fence: 7,
    payloadFingerprint: 'fp',
    dispatchState: 'accepted',
    providerItemId,
    reason: null,
    submittedAt: 1,
    resolvedAt: 1,
    origin: 'client',
    source: { kind: 'user' },
    ...overrides
  }
}
