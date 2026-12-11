import type { AvatarSessionState, AvatarSettings } from '../../shared/avatar/avatar-types'
import type { AvatarVisibleRule } from '../../shared/avatar/avatar-visible-rules'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-host'
import type { structuredAgentSessionConversationFence } from '../native-chat/agent-session-wire/structured-agent-session-provider-child'
import type { StructuredAgentTurnHost } from '../runtime/orchestration/send-agent-turn'
import type { AvatarGate } from './avatar-gate'
import type { AvatarHome } from './avatar-home'
import type { AvatarSessionStatePort } from './avatar-session-state-file'
import type { AvatarStores } from './avatar-stores'

/** The host ledger's caller for wakes and seeds: never a client, so the journal records host origin. */
export const AVATAR_WAKE_CALLER_KEY = 'avatar-wake'
/** The host ledger's caller for the avatar's own context clears, and its feed subscriptions. */
export const AVATAR_RUNTIME_CALLER_KEY = 'avatar-runtime'
export const AVATAR_MAX_RESTARTS = 3
export const AVATAR_RESTART_WINDOW_MS = 10 * 60_000
/** The `pendingWakes` value of a seed send: a host-started turn, like a wake, with no batch. */
export const AVATAR_SEED_WAKE_ID = 'seed'
/** The `pendingWakes` value of your actions steered into a running turn: host-started, no batch. */
export const AVATAR_STEER_WAKE_ID = 'steer'
/** When a usage limit names no reset time, how long the avatar stays down before trying again. */
export const AVATAR_USAGE_RECHECK_MS = 60 * 60_000

/** The structured host calls the runtime makes, all in-process. */
export type AvatarSessionHost = StructuredAgentTurnHost &
  Pick<
    StructuredAgentSessionHost,
    | 'conversationCommand'
    | 'subscribeTurnCompletions'
    | 'subscribeStatus'
    | 'history'
    | 'isWorking'
    | 'close'
    | 'readOptions'
  > & { deps: { store: Parameters<typeof structuredAgentSessionConversationFence>[0] } }

/** How the avatar's chat is made and found; startup wires it to `executeAgentLaunch` and the record store. */
export type AvatarLauncher = {
  ensureHome(): Promise<AvatarHome>
  mintSessionId(): string
  /** A new chat in the home with `prompt` as its first message. */
  launch(args: {
    home: AvatarHome
    sessionId: string
    prompt: string
    model: string | null
  }): Promise<{ tabId: string | null }>
  /** A new chat in the home continuing a dead session's provider conversation. */
  resume(args: {
    home: AvatarHome
    sessionId: string
    providerSessionId: string
    model: string | null
  }): Promise<void>
  providerConversationOf(sessionId: string): string | null
  /** An idle chat is resumable; only a live owner can act. */
  sessionHealth(
    sessionId: string,
    homeWorkspaceKey: string | null
  ): 'alive' | 'idle' | 'crashed' | 'unverified' | 'missing'
  onDeath(listener: (sessionId: string) => void): Promise<() => void>
  /** The id a client opens the home folder workspace by. */
  worktreeIdOf(homeWorkspaceKey: string): Promise<string>
}

/** Presence on every host: while present, holds keep items for the avatar; absent, they deliver directly. */
export type AvatarPresencePort = { setPresent(present: boolean): void }

export type AvatarRuntimeLogger = {
  info(message: string, fields: Record<string, unknown>): void
  warn(message: string, fields: Record<string, unknown>): void
}

/** What the runtime uses of the gate; narrow so startup can bind a gate built with the runtime as its session. */
export type AvatarRuntimeGate = Pick<AvatarGate, 'invoke' | 'endTurn'>

export type AvatarRuntimeDeps = {
  settings: () => AvatarSettings
  setEnabledSetting: (enabled: boolean) => void
  isDesktopHost: boolean
  stores: Pick<AvatarStores, 'log' | 'rules' | 'directives' | 'inbox'>
  /** Every live rule the avatar sees: its own and each workstream's standing rules. */
  visibleRules: () => Promise<AvatarVisibleRule[]>
  stateFile: AvatarSessionStatePort
  host: () => Promise<AvatarSessionHost>
  launcher: AvatarLauncher
  gate: AvatarRuntimeGate
  presence?: AvatarPresencePort
  now?: () => number
  setTimer?: (run: () => void, delayMs: number) => () => void
  logger?: AvatarRuntimeLogger
}

export type AvatarThread = { sessionId: string; tabId: string; worktreeId: string }

/** A timer that never keeps the process alive; returns its cancel. */
export function unrefTimer(run: () => void, delayMs: number): () => void {
  const timer = setTimeout(run, delayMs)
  timer.unref()
  return () => clearTimeout(timer)
}

/** The state of an avatar that has never run: down, because it is off by default. */
export function emptyAvatarSessionState(now: number): AvatarSessionState {
  return {
    status: 'down',
    downReason: 'disabled',
    sessionId: null,
    providerSessionId: null,
    tabId: null,
    homeWorkspaceKey: null,
    engine: null,
    fallbackUntil: null,
    restarts: [],
    turnOriginsByTurnId: {},
    pendingWakes: {},
    rulesRevision: null,
    updatedAt: now
  }
}
