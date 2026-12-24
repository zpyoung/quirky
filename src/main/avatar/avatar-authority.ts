import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { waitForLaunchedAgentComposer } from '../runtime/launched-agent-composer-readiness'
import type { TuiAgent } from '../../shared/tui-agent'
import { approvalCategoryFor, destructiveSpecFor } from '../runtime/rpc/public-contract-gate'
import { avatarAgentPresenceDeps, avatarAgentSendDeps } from '../runtime/rpc/methods/avatar-agent'
import type { AvatarAgentPort } from './avatar-agent-message'
import { avatarTerminalWriteLog, readAvatarAgentPresence } from './avatar-agent-presence'
import { sendAvatarAgentMessage } from './avatar-agent-send'
import { holdForYou } from './avatar-floor-hold'
import { AVATAR_HELD_CALL_REPLY_MS } from './avatar-held-call-reply'
import { AvatarQuestionAnswerer } from './avatar-question-answer'
import { AvatarGate, type AvatarHoldPort, type AvatarSessionPort } from './avatar-gate'
import { currentBotSession, type AvatarBotVerbPort, type GateBotPort } from './avatar-gate-bots'
import { bindAvatarSettlement } from '../runtime/rpc/methods/avatar'
import { bindNeedsYouAnswers } from '../runtime/rpc/methods/needs-you'
import { createAvatarRpcPort, createUserItemActionRunner } from './avatar-rpc-dispatch'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { AvatarSettlement, type AvatarSettlementDeps } from './avatar-settle'
import type { AvatarStores } from './avatar-stores'
import type { AvatarGateHoldIds } from './avatar-gate-hold-ids'
import {
  createAvatarTerminalQuestionReader,
  createAvatarTerminalQuestions
} from './avatar-terminal-questions'

/**
 * A hold port that phase-3 `AvatarHold` attaches to later. Until then nothing is held, so a
 * release reports every item as unknown to the hold.
 */
export function createDeferredAvatarHoldPort(): {
  port: AvatarHoldPort
  attach(hold: AvatarHoldPort): void
} {
  let attached: AvatarHoldPort | null = null
  return {
    port: {
      release: (itemIds, outcome) =>
        attached === null
          ? Promise.resolve({ items: itemIds.map((itemId) => ({ itemId, state: null })) })
          : attached.release(itemIds, outcome)
    },
    attach: (hold) => {
      attached = hold
    }
  }
}

export type AvatarAuthorityOptions = {
  runtime: QuirkyRuntimeService
  stores: AvatarStores
  userDataPath: string
  session: AvatarSessionPort
  hold: AvatarHoldPort
  pass?: AvatarSettlementDeps['pass']
  /** Builds the bots' gate instead: callers are bot sessions, checked against the bot catalog. */
  bots?: GateBotPort
  /** The avatar's verbs that draft and message bots. */
  botVerbs?: AvatarBotVerbPort
  /** The avatar's own gate only: where its cards' ask ids are remembered. */
  ownHolds?: Pick<AvatarGateHoldIds, 'remember' | 'markApproved' | 'markReleased'>
}

/** True when the method is destructive or needs approval, so the gate always holds it for you. */
export function isDestructiveAvatarMethod(method: string, params: unknown): boolean {
  const destructive = destructiveSpecFor(method, params)
  return destructive !== undefined || approvalCategoryFor(method, params, destructive) !== undefined
}

const DIALOG_RECHECK_MS = 1_000

/**
 * True once a woken agent can take a message. A resumed agent is a fresh process in its pane, so
 * it reads ready the way a launch does; a start-up dialog is the person's to answer, so it is
 * waited out until the budget ends and never typed into.
 */
async function waitForWokenAgentComposer(
  runtime: QuirkyRuntimeService,
  handle: string,
  agent: TuiAgent,
  timeoutMs: number
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const wait = await waitForLaunchedAgentComposer(
      runtime,
      handle,
      agent,
      Math.max(1, deadline - Date.now())
    )
    if (wait.satisfied && wait.blockedReason === undefined) {
      return true
    }
    if (wait.blockedReason === undefined || deadline - Date.now() <= DIALOG_RECHECK_MS) {
      return false
    }
    await new Promise<void>((done) => setTimeout(done, DIALOG_RECHECK_MS))
  }
}

/** The avatar's view of this host's agents, read from and written through `runtime`. */
export function createAvatarAgentPort(
  runtime: QuirkyRuntimeService,
  avatarSessionId: () => string | null
): AvatarAgentPort {
  return {
    presence: (target, now) =>
      readAvatarAgentPresence(avatarAgentPresenceDeps(runtime), target, now),
    sendChat: (sessionId, text, speaker) =>
      sendAvatarAgentMessage(
        avatarAgentSendDeps(runtime, avatarSessionId),
        sessionId,
        text,
        undefined,
        speaker
      ),
    noteTerminalWrite: (handle, at) => {
      const ptyId = runtime.resolveLeafForHandle(handle)?.ptyId
      if (ptyId) {
        avatarTerminalWriteLog().noteAvatarWrite(ptyId, at)
      }
    },
    sleepingAgent: (handle) => runtime.sleepingAgentForTerminalHandle(handle),
    wakeSleepingAgents: (worktreeId) => runtime.wakeSleepingAgents(worktreeId),
    liveHandleForPane: (paneKey) =>
      runtime.hasLiveTerminalForPaneKey(paneKey)
        ? runtime.getTerminalHandleForPaneKey(paneKey)
        : null,
    waitForWokenAgent: (handle, agent, timeoutMs) =>
      waitForWokenAgentComposer(runtime, handle, agent, timeoutMs)
  }
}

/**
 * Builds the avatar's gate and settlement for one runtime. The gate dispatches as the session the
 * port names, and settlement releases holds only through `hold`.
 */
export function createAvatarAuthority(options: AvatarAuthorityOptions): {
  gate: AvatarGate
  settlement: AvatarSettlement
} {
  const rpc = createAvatarRpcPort({
    runtime: options.runtime,
    userDataPath: options.userDataPath,
    sessionId:
      options.bots === undefined
        ? () => options.session.currentSessionId()
        : () => currentBotSession()
  })
  const agent = createAvatarAgentPort(options.runtime, () => options.session.currentSessionId())
  const terminalQuestions = createAvatarTerminalQuestions({
    read: createAvatarTerminalQuestionReader({
      row: (paneKey) => options.runtime.agentTransitions.latestRow(paneKey),
      handle: (paneKey) => options.runtime.getTerminalHandleForPaneKey(paneKey)
    }),
    rpc,
    agent,
    now: Date.now
  })
  const settlement = new AvatarSettlement({
    ...(options.bots === undefined ? { terminalQuestions } : {}),
    stores: options.stores,
    rpc,
    hold: options.hold,
    ...(options.pass === undefined ? {} : { pass: options.pass })
  })
  const gate = new AvatarGate({
    session: options.session,
    stores: options.stores,
    rpc,
    hold: options.hold,
    inHost: settlement,
    questions: new AvatarQuestionAnswerer({
      stores: options.stores,
      rpc,
      settlement,
      hold: options.hold
    }),
    agent,
    holdForYou: (input, signal) =>
      holdForYou(options.runtime.getAskServices().registry, input, signal),
    isDestructive: isDestructiveAvatarMethod,
    hostIds: () => [AVATAR_LOCAL_HOST_ID, ...rpc.pairedHostIds()],
    ...(options.bots === undefined
      ? { heldCallReplyMs: AVATAR_HELD_CALL_REPLY_MS }
      : { bots: options.bots }),
    ...(options.botVerbs === undefined ? {} : { botVerbs: options.botVerbs }),
    ...(options.ownHolds === undefined ? {} : { ownHolds: options.ownHolds })
  })
  return { gate, settlement }
}

type RuntimeAvatarHold = ReturnType<typeof createDeferredAvatarHoldPort>

const holds = new WeakMap<QuirkyRuntimeService, RuntimeAvatarHold>()

/** The runtime's one hold port. `AvatarHold` attaches to it; the gate and settlement release through it. */
export function avatarHoldFor(runtime: QuirkyRuntimeService): RuntimeAvatarHold {
  let hold = holds.get(runtime)
  if (hold === undefined) {
    hold = createDeferredAvatarHoldPort()
    holds.set(runtime, hold)
  }
  return hold
}

const resolvedListeners = new WeakMap<QuirkyRuntimeService, () => void>()

/** Told after each of your answers resolves an item on this runtime; the avatar's pass listens. */
export function onAvatarItemResolved(runtime: QuirkyRuntimeService, listener: () => void): void {
  resolvedListeners.set(runtime, listener)
}

/**
 * Binds your `avatar.answer|reopen|ruleConfirm|ruleRemove`, and the answers `needsYou.answer`
 * delegates to, to this runtime's stores. They work whether or not the avatar session runs, so
 * the down pane can still answer items.
 */
export function bindAvatarUserMethods(
  runtime: QuirkyRuntimeService,
  options: { stores: AvatarStores; userDataPath: () => string }
): void {
  const hold = avatarHoldFor(runtime).port
  const settlement = new AvatarSettlement({
    stores: options.stores,
    rpc: createAvatarRpcPort({
      runtime,
      userDataPath: options.userDataPath(),
      sessionId: () => null
    }),
    hold,
    onResolved: () => resolvedListeners.get(runtime)?.(),
    repoPath: (repoId) => runtime.listRepos().find((repo) => repo.id === repoId)?.path ?? null
  })
  const binding = {
    settlement,
    userRunner: (context: Parameters<typeof createUserItemActionRunner>[1]) =>
      createUserItemActionRunner({ runtime, userDataPath: options.userDataPath() }, context)
  }
  bindAvatarSettlement(runtime, binding)
  bindNeedsYouAnswers(runtime, binding)
}
