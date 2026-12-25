import { vi } from 'vitest'
import type { InboxItem } from '../../shared/avatar/avatar-types'
import { AvatarDatabase } from './avatar-database'
import type { AvatarFloorHoldInput, AvatarFloorOutcome } from './avatar-floor-hold'
import type { AvatarAgentPort } from './avatar-agent-message'
import type { AgentSpeaker } from './avatar-agent-send'
import { AvatarGate, type AvatarTurnContext } from './avatar-gate'
import type { GateBotPort } from './avatar-gate-bots'
import { AvatarQuestionAnswerer } from './avatar-question-answer'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError, type AvatarRpcPort } from './avatar-rpc-port'
import { AvatarSettlement } from './avatar-settle'
import { createAvatarStores, type AvatarStores } from './avatar-stores'
import type { AvatarGateHoldIds } from './avatar-gate-hold-ids'

export const SESSION_ID = 'avatar-session'
export const REMOTE_HOST = 'runtime:env-remote'
export const BILLING_WORKTREE = 'repo-billing::/work/billing'
export const WEB_WORKTREE = 'repo-web::/work/web'
export const FOLDER_WORKTREE =
  'folder-notes::/work/notes::workspace:11111111-2222-4333-8444-555555555555'

type Handler = (params: unknown) => unknown

/**
 * A small world the fake RPC port answers from: two git repos with one worktree each, a folder
 * workspace, and a loop in each repo. Tests override single methods with `rpc.on`.
 */
function defaultHandlers(): Map<string, Handler> {
  const worktrees = [
    { id: BILLING_WORKTREE, repoId: 'repo-billing', displayName: 'billing main', branch: 'main' },
    { id: WEB_WORKTREE, repoId: 'repo-web', displayName: 'web main', branch: 'main' },
    { id: FOLDER_WORKTREE, repoId: 'folder-notes', displayName: 'notes', branch: '' }
  ]
  const loops: Record<string, { id: string; worktreeId: string; name: string }> = {
    'loop-billing': { id: 'loop-billing', worktreeId: BILLING_WORKTREE, name: 'billing loop' },
    'loop-web': { id: 'loop-web', worktreeId: WEB_WORKTREE, name: 'web loop' }
  }
  const byId = (params: unknown): { worktree: string } =>
    typeof params === 'object' && params !== null && 'worktree' in params
      ? { worktree: String(params.worktree) }
      : { worktree: '' }
  const handlers = new Map<string, Handler>()
  for (const host of [AVATAR_LOCAL_HOST_ID, REMOTE_HOST]) {
    const on = (method: string, handler: Handler): void => {
      handlers.set(`${host} ${method}`, handler)
    }
    on('repo.list', () => ({
      repos: [
        { id: 'repo-billing', displayName: 'billing-api' },
        { id: 'repo-web', displayName: 'web-app' },
        { id: 'folder-notes', displayName: 'notes' }
      ]
    }))
    on('project.list', () => ({ projects: [] }))
    on('worktree.list', () => ({ worktrees }))
    on('worktree.show', (params) => {
      const selector = byId(params).worktree
      const worktree = worktrees.find((w) => w.id === selector || w.displayName === selector)
      if (!worktree) {
        throw new AvatarRpcCallError('selector_not_found', `No worktree ${selector}`)
      }
      return { worktree }
    })
    on('loops:get', (params) => {
      const loopId =
        typeof params === 'object' && params !== null && 'loopId' in params
          ? String(params.loopId)
          : ''
      const loop = loops[loopId]
      if (!loop) {
        throw new AvatarRpcCallError('loop_not_found', `No loop ${loopId}`)
      }
      return {
        ...loop,
        state: 'paused',
        pauseReason: 'cap-iterations',
        iterationsCompleted: 5,
        config: { caps: { maxIterations: 5 } }
      }
    })
    on('settings.get', () => ({ settings: {} }))
    on('settings.getAgentLaunch', () => ({
      settings: { agentCmdOverrides: {}, agentDefaultArgs: {} }
    }))
    on('terminal.send', () => ({ send: { accepted: true } }))
    on('git.status', () => ({ upstreamStatus: { hasUpstream: true, ahead: 0 } }))
    on('worktree.ps', () => ({ worktrees: [] }))
    on('workspaceCleanup.scan', () => ({
      candidates: worktrees.map((worktree) => ({
        worktreeId: worktree.id,
        executionHostId: AVATAR_LOCAL_HOST_ID,
        git: { atRiskLocalFiles: { count: 0, samplePaths: [], paths: [], complete: true } }
      }))
    }))
  }
  return handlers
}

export type FakeRpc = AvatarRpcPort & {
  calls: { hostId: string; method: string; params: unknown }[]
  on(hostId: string, method: string, handler: Handler): void
  mutations(): { hostId: string; method: string; params: unknown }[]
}

const READ_METHODS = new Set([
  'repo.list',
  'files.read',
  'folderWorkspace.list',
  'project.list',
  'worktree.list',
  'worktree.show',
  'worktree.ps',
  'workspaceCleanup.scan',
  'terminal.list',
  'terminal.agentStatus',
  'loops:get',
  'git.status',
  'heimdall:detail',
  'heimdall:fleet',
  'heimdall:blockedOperations',
  'ask.snapshot',
  'automation.show',
  'hostedReview.failures',
  'hostedReview.checks',
  'hostedReview.show',
  'status.get',
  'settings.get',
  'settings.getAgentLaunch',
  'agentSession.currentRequests',
  'agentSession.history',
  'avatarAgent.presence'
])

export function createFakeRpc(): FakeRpc {
  const handlers = defaultHandlers()
  const calls: FakeRpc['calls'] = []
  return {
    calls,
    on: (hostId, method, handler) => {
      handlers.set(`${hostId} ${method}`, handler)
    },
    mutations: () => calls.filter((call) => !READ_METHODS.has(call.method)),
    call: async (hostId, method, params) => {
      calls.push({ hostId, method, params })
      const handler = handlers.get(`${hostId} ${method}`)
      return handler === undefined ? { ok: true } : handler(params)
    },
    isPairedHost: (hostId) => hostId === REMOTE_HOST,
    pairedHostIds: () => [REMOTE_HOST]
  }
}

export type GateHarness = {
  gate: AvatarGate
  stores: AvatarStores
  rpc: FakeRpc
  session: { sessionId: string | null; turn: AvatarTurnContext | null }
  floor: {
    outcome: AvatarFloorOutcome
    holds: AvatarFloorHoldInput[]
    /** Runs while a hold waits, so a test can change the world before it is answered. */
    whileHeld?: () => void
    /** The ask id each hold's card is registered under. */
    askId?: string
  }
  releases: { itemIds: string[]; outcome: string }[]
  destructive: Set<string>
  agent: {
    presence: { lastPersonInputAt: number | null; focused: boolean }
    sent: { sessionId: string; text: string; speaker?: AgentSpeaker }[]
    terminalWrites: string[]
    now: number
  }
}

export function userTurn(
  text: string,
  options: { turnId?: string; screenWorktreeId?: string | null } = {}
): AvatarTurnContext {
  const screen = options.screenWorktreeId ?? null
  return {
    turnId: options.turnId ?? 'turn-user',
    origin: 'user',
    batchId: null,
    userText: text,
    screenContext:
      screen === null
        ? null
        : {
            windowId: 'w1',
            label: 'billing',
            view: 'terminal',
            worktreeId: screen,
            hostId: AVATAR_LOCAL_HOST_ID,
            tab: null,
            file: null
          },
    batchTargetKeys: []
  }
}

export function inboxTurn(targetKeys: string[], turnId = 'turn-inbox'): AvatarTurnContext {
  return {
    turnId,
    origin: 'inbox',
    batchId: 'batch-1',
    userText: null,
    screenContext: null,
    batchTargetKeys: targetKeys
  }
}

export function createGateHarness(
  turn: AvatarTurnContext | null = userTurn(''),
  options: {
    /** Replaces the fixture's method-name set, so a test can wire the host's real classifier. */
    isDestructive?: (method: string, params: unknown) => boolean
    /** Builds the bots' gate: its callers are the bot sessions this port lists. */
    bots?: GateBotPort
    /** Also delivers each chat send, so a test can run the host's real chat send path. */
    sendChat?: AvatarAgentPort['sendChat']
    hostIds?: () => string[]
    /** Remembers the ask ids of this gate's own cards, as the avatar's gate does in the app. */
    ownHolds?: AvatarGateHoldIds
    /** Replaces the scripted outcome, so a test can answer the real card as a client does. */
    holdForYou?: (input: AvatarFloorHoldInput) => Promise<AvatarFloorOutcome>
  } = {}
): GateHarness {
  const stores = createAvatarStores(new AvatarDatabase(':memory:'))
  const rpc = createFakeRpc()
  const session: GateHarness['session'] = { sessionId: SESSION_ID, turn }
  const floor: GateHarness['floor'] = { outcome: 'approved', holds: [] }
  const releases: GateHarness['releases'] = []
  const destructive = new Set<string>()
  const hold = {
    release: vi.fn(async (itemIds: string[], outcome: string) => {
      releases.push({ itemIds, outcome })
      return { items: itemIds.map((itemId) => ({ itemId, state: null })) }
    })
  }
  const { isDestructive, bots } = options
  const settlement = new AvatarSettlement({ stores, rpc, hold })
  const agent: GateHarness['agent'] = {
    presence: { lastPersonInputAt: null, focused: false },
    sent: [],
    terminalWrites: [],
    now: 1_760_000_000_000
  }
  const agentPort: AvatarAgentPort = {
    presence: async () => agent.presence,
    sendChat: async (sessionId, text, speaker) => {
      agent.sent.push(speaker === undefined ? { sessionId, text } : { sessionId, text, speaker })
      await options.sendChat?.(sessionId, text, speaker)
    },
    noteTerminalWrite: (handle) => {
      agent.terminalWrites.push(handle)
    }
  }
  const gate = new AvatarGate({
    questions: new AvatarQuestionAnswerer({ stores, rpc, settlement, hold }),
    agent: agentPort,
    now: () => agent.now,
    session: {
      currentSessionId: () => session.sessionId,
      currentTurn: () => session.turn
    },
    stores,
    rpc,
    hold,
    inHost: settlement,
    holdForYou: async (input) => {
      floor.holds.push(input)
      if (options.holdForYou !== undefined) {
        return options.holdForYou(input)
      }
      const askId = floor.askId ?? `ask_fixture_${floor.holds.length}`
      input.onRegistered?.(askId)
      floor.whileHeld?.()
      if (floor.outcome === 'approved') {
        input.onApproved?.(askId)
      }
      return floor.outcome
    },
    isDestructive: isDestructive ?? ((method) => destructive.has(method)),
    hostIds: options.hostIds ?? (() => [AVATAR_LOCAL_HOST_ID]),
    ...(bots === undefined ? {} : { bots }),
    ...(options.ownHolds === undefined ? {} : { ownHolds: options.ownHolds })
  })
  return { gate, stores, rpc, session, floor, releases, destructive, agent }
}

let itemCounter = 0

/** An inbox item as the hold would persist it. */
export function inboxItem(
  overrides: Partial<InboxItem> & Pick<InboxItem, 'kind' | 'holdKey'>
): InboxItem {
  itemCounter += 1
  return {
    id: `itm_test_${itemCounter}`,
    hostId: AVATAR_LOCAL_HOST_ID,
    remoteItemId: null,
    source: { kind: overrides.kind, id: `source-${itemCounter}` },
    originalText: 'original words',
    floor: null,
    blocked: false,
    informational: false,
    directNotice: { channel: 'native', request: null },
    summary: null,
    deadlineAt: 0,
    state: 'held',
    batchId: null,
    settledBy: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}
