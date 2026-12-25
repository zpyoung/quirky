import { providerDiagnostic, withProviderDiagnostic } from '../../shared/agent-session-failure'
import { configuredClaudePermissionMode } from './claude-plan-approval-mode'
import {
  AgentSessionAcquisitionRefusal,
  type AgentSessionAcquisition,
  type StructuredAgentSessionAcquireInput
} from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { openClaudeStreamJsonConnection } from './claude-stream-json-connection'
import { botReviewHandoverFence } from '../avatar/avatar-launch-binding'
import type { OpenClaudeRelay } from './claude-relay-connection'
import { AgentSessionRelayAdoptionError } from '../native-chat/agent-session-wire/structured-agent-session-acquisition-errors'
import { buildClaudePermissionCallbacks } from './claude-structured-inbound-control'
import { resolveClaudeReplayTurn } from './claude-replay-turn-resolution'
import { claudeStartedUnechoedSend } from './claude-command-lifecycle'
import { claudeSessionStateEndsTurn } from './claude-session-state-turn-over'
import { settleClaudeTurnEndWaiters } from './claude-request-end-wait'
import {
  claudeForeignFrameRefusesStartup,
  createClaudeInitProof,
  readClaudeCapabilities,
  readClaudeFrameString,
  readClaudeInit
} from './claude-structured-init-proof'
import { claudeConfigDirEnvPatch } from './claude-config-dir-pin'
import { claudeProcessIdentity } from './claude-structured-owner-identity'
import { ClaudePromptRegistry } from './claude-structured-prompt-replies'
import { adoptClaudeStructuredSpawnOptions } from './claude-structured-spawn-options'
import { claudeContextResetKind } from './claude-context-usage'
import { observeClaudeExecutionModel } from './claude-structured-execution-observations'
import { observeClaudeFastModeFacts } from './claude-structured-session-options'
import { createClaudeSessionPublication } from './claude-structured-session-publication'
import {
  mintClaudeAcquisitionGeneration,
  type ClaudeAcquisitionRegistry,
  type ClaudeSession,
  type ClaudeSessionExit,
  type ClaudeStructuredSessionAdapterDeps,
  type ClaudeAcquireCallbacks,
  type ClaudeLateDispatchOutcome
} from './claude-structured-session-state'
import { resolveClaudeAcquisitionError } from './claude-structured-session-close'
import { withObservedProviderExit } from '../native-chat/agent-session-wire/structured-agent-session-failure-text'
import { readClaudeTranscriptEntryUuid } from './claude-transcript-entry-uuid'
import { persistClaudeTurnResumePoint } from './claude-structured-resume-point'
import { withAgentSessionCreatePhase } from '../observability/agent-session-instrumentation'
import {
  resolveClaudeAcquisitionLaunch,
  type ClaudeAcquisitionLaunch
} from './claude-structured-acquisition-launch'
import { CLAUDE_READ_ONLY_TOOLS } from './claude-isolated-tool-access'
import { reportedToolsProblem } from './claude-reported-tools'
import { READ_ONLY_CHAT_REASON } from '../native-chat/read-only-session-gate'
import { observeAvatarInitFrame } from '../avatar/avatar-launch-binding'
import {
  bindClaudeConnectionJournalControls,
  createClaudeSessionJournalTranslator
} from './claude-structured-session-journal-control'

export async function acquireClaudeSession({
  input,
  deps,
  sessions,
  acquisitions,
  exits,
  callbacks
}: {
  input: StructuredAgentSessionAcquireInput
  deps: ClaudeStructuredSessionAdapterDeps
  sessions: Map<string, ClaudeSession>
  acquisitions: ClaudeAcquisitionRegistry
  exits: Map<string, ClaudeSessionExit>
  callbacks: ClaudeAcquireCallbacks
}): Promise<AgentSessionAcquisition> {
  const sessionId = input.identity.sessionId
  const prompts = new ClaudePromptRegistry()
  const { previous, attempt } = acquisitions.start(sessionId, prompts)
  let unbindReadingControl: (() => void) | undefined
  let liveSession: ClaudeSession | null = null
  let observedLeafUuid: string | null = null,
    launched: Pick<
      ClaudeAcquisitionLaunch,
      'providerSessionId' | 'resumesTranscript' | 'readOnlyCallRefusal'
    > | null = null
  // The CLI's own account of why it ended (stderr included): the only reason a user can act on.
  let childEnded: Error | null = null
  let conversationReset = false
  // Frames are admitted only after launch resolution proves the provider session
  // this acquisition owns. Keep the check ahead of every stateful consumer.
  const initProof = createClaudeInitProof()
  const translator = createClaudeSessionJournalTranslator(input.events, String(input.fence), {
    attempt,
    initProof,
    callbacks,
    sessionId
  })
  const onMessage = (message: Record<string, unknown>): void => {
    const init = readClaudeInit(message)
    if (readClaudeFrameString(message, 'session_id') !== launched?.providerSessionId) {
      // An init proof for another (or unnamed) provider must fail the start or end the session
      // promptly, while ordinary foreign frames stay quarantined silently.
      if (launched && claudeForeignFrameRefusesStartup(message, launched)) {
        if (conversationReset) {
          // The CLI moved on: nothing it does from here would show, so the chat ends visibly.
          callbacks.deliver(attempt, sessionId, () =>
            callbacks.handleExit(
              sessionId,
              attempt,
              new Error('claude moved to a new session after resetting its conversation')
            )
          )
        } else {
          initProof.refuse()
        }
      }
      return
    }
    conversationReset ||= claudeContextResetKind(message) === 'conversation'
    const toolsProblem = launched?.readOnlyCallRefusal
      ? reportedToolsProblem(CLAUDE_READ_ONLY_TOOLS, message)
      : null
    if (toolsProblem) {
      callbacks.deliver(attempt, sessionId, () =>
        callbacks.handleExit(
          sessionId,
          attempt,
          withProviderDiagnostic(
            new AgentSessionAcquisitionRefusal(toolsProblem, 'extraToolsOffered'),
            providerDiagnostic(toolsProblem, 'log')
          )
        )
      )
      return
    }
    observeAvatarInitFrame(sessionId, message)
    const modelChanged =
      liveSession && init?.model ? observeClaudeExecutionModel(liveSession, init.model) : false
    if (init) {
      initProof.resolve(init)
      if (liveSession) {
        liveSession.capabilities = readClaudeCapabilities(liveSession.capabilities, init.message)
      }
    }
    observedLeafUuid = readClaudeTranscriptEntryUuid(message) ?? observedLeafUuid
    if (liveSession) {
      liveSession.leafUuid = observedLeafUuid
      observeClaudeFastModeFacts(liveSession, message)
      // Recording a turn end is an owner action; a result that trails the child's exit has no owner.
      if (message.type === 'result' && sessions.get(sessionId) === liveSession) {
        persistClaudeTurnResumePoint(sessionId, liveSession, deps)
      }
      // The CLI's idle wakes whatever waits for its turn to end.
      if (claudeSessionStateEndsTurn(message) && sessions.get(sessionId) === liveSession) {
        settleClaudeTurnEndWaiters(liveSession)
      }
    }
    // Settled after the turn this echo opens is emitted: a send read as answered before its turn
    // lands reads as nothing running, and Stop and Working blink off in between.
    const settlements: ClaudeLateDispatchOutcome[] = []
    const turnOrigin = liveSession
      ? resolveClaudeReplayTurn(liveSession, message, (settlement) => settlements.push(settlement))
      : null
    const startsTurn = turnOrigin !== null
    // Turn endpoints are stamped on the host clock, never the frame's own timestamp.
    const observedAt =
      startsTurn || message.type === 'result' ? { observedAt: deps.now?.() ?? Date.now() } : {}
    const requestedAt = turnOrigin?.requestedAt
    const startedSend = !startsTurn && liveSession ? claudeStartedUnechoedSend(liveSession) : null
    // Still held until reported: the emit can publish at once, and the host holds a settled send
    // only from its report, so dropping it any earlier reads it as held by nobody (doubt).
    const session = liveSession
    const reported = session?.unreportedSettlements
    if (session && settlements.length > 0) {
      session.unreportedSettlements = new Set([
        ...(reported ?? []),
        ...settlements.map((settlement) => settlement.clientMessageId)
      ])
    }
    try {
      callbacks.deliver(attempt, sessionId, () => {
        if (modelChanged && liveSession && init?.model) {
          callbacks.emit(liveSession, input.events, {
            type: 'options-reported',
            sessionId,
            fence: liveSession.fence,
            acquisitionGeneration: liveSession.acquisitionGeneration,
            reportedOptions: { model: init.model }
          })
        }
        callbacks.emit(liveSession, input.events, {
          type: 'message',
          sessionId,
          message,
          ...(startsTurn ? { startsTurn: true } : {}),
          ...(requestedAt === null || requestedAt === undefined ? {} : { requestedAt }),
          ...(turnOrigin?.clientMessageId ? { clientMessageId: turnOrigin.clientMessageId } : {}),
          ...(startedSend ? { startedSend } : {}),
          ...observedAt
        })
      })
    } finally {
      try {
        for (const settlement of settlements) {
          deps.onDispatchSettledLate?.({ sessionId, ...settlement })
        }
      } finally {
        if (session) {
          session.unreportedSettlements = reported
        }
      }
    }
  }
  const emit = (event: Parameters<typeof callbacks.emit>[2]): void =>
    callbacks.deliver(attempt, sessionId, () => callbacks.emit(liveSession, input.events, event))
  const { canUseTool, onUserDialog } = buildClaudePermissionCallbacks({
    sessionId,
    prompts,
    emit,
    readOnlyCallRefusal: (tool, input) =>
      launched?.readOnlyCallRefusal
        ? launched.readOnlyCallRefusal(tool, input)
        : READ_ONLY_CHAT_REASON
  })

  try {
    const launch = await resolveClaudeAcquisitionLaunch({
      input,
      deps,
      sessions,
      acquisitions,
      exits,
      callbacks,
      previous,
      attempt
    })
    launched = launch
    attempt.account = launch.account
    attempt.startedFromEarlierConversation = launch.startedFromEarlierConversation === true
    observedLeafUuid = launch.resumeLeafUuid
    const open = deps.openConnection ?? openClaudeStreamJsonConnection
    const { openRelay } = deps
    const placeRelay: OpenClaudeRelay | undefined = openRelay
      ? (spec, inheritedEnv) => openRelay(input, spec, inheritedEnv)
      : undefined
    const canHandOverUserMessage = botReviewHandoverFence(sessionId)
    const connection = await withAgentSessionCreatePhase('spawn', input.recordPhase, () =>
      open(
        {
          pathToClaudeCodeExecutable: launch.pathToClaudeCodeExecutable,
          options: launch.options,
          cwd: launch.cwd,
          env: {
            ...launch.env,
            // Compared against what the child would otherwise inherit, so the record's
            // account home still wins over a diverging overlay without a needless pin.
            // (`process` is shadowed by a local later in this function, so it is not named here.)
            ...claudeConfigDirEnvPatch(
              launch.claudeConfigDir,
              launch.env ? { env: launch.env } : {}
            )
          },
          ...(launch.envToDelete ? { envToDelete: launch.envToDelete } : {}),
          ...(launch.inheritsNoEnv ? { inheritsNoEnv: launch.inheritsNoEnv } : {})
        },
        {
          onMessage,
          canUseTool,
          onUserDialog,
          ...(canHandOverUserMessage ? { canHandOverUserMessage } : {}),
          onFault: (error) => {
            childEnded ??= error
            initProof.reject(error)
          },
          onExit: (error, exit) => {
            if (exit?.expected) {
              // The end of a close Quirky began; that close settles it, or finishes it now.
              callbacks.finishClose(sessionId, attempt)
              return
            }
            // The child exited on its own; marked in place, as the fault report may hold this error.
            withObservedProviderExit(error)
            childEnded ??= error
            initProof.reject(error)
            callbacks.handleExit(sessionId, attempt, error)
          }
        },
        undefined,
        undefined,
        placeRelay
      )
    )
    attempt.connection = connection
    unbindReadingControl = bindClaudeConnectionJournalControls(
      input.events,
      connection,
      translator,
      deps.now ? { now: deps.now } : {}
    )
    acquisitions.assertCurrent(sessionId, attempt)
    if (connection.pid === undefined) {
      // A pid-less spawn always reports its error next; surface that, not the missing pid.
      await initProof.promise
    }
    const placement = connection.relay?.placement
    const process =
      placement?.process ??
      (await claudeProcessIdentity(
        { ...input, pid: connection.pid },
        deps.readProcessStartTime
      ).catch((error: unknown) => {
        // A child that already ended explains a missing pid or a failed read.
        throw childEnded ?? error
      }))
    acquisitions.assertCurrent(sessionId, attempt)
    if (connection.closed) {
      throw (
        childEnded ??
        new Error(`claude stream-json for session ${sessionId} exited while being acquired`)
      )
    }
    const publication = createClaudeSessionPublication({
      connection,
      providerSessionId: launch.providerSessionId,
      leafUuid: observedLeafUuid,
      turnEndLeafUuid: launch.resumeLeafUuid,
      fence: input.fence,
      continuesChain: launch.continuesChain,
      ...(launch.forkedFromKey ? { forkedFromKey: launch.forkedFromKey } : {}),
      prompts,
      translator,
      events: input.events,
      ...(unbindReadingControl ? { unbindReadingControl } : {}),
      process:
        placement && !placement.process
          ? {
              ...process,
              relay: {
                protocolVersion: placement.channel.protocolVersion,
                daemonInstance: placement.channel.daemonInstance,
                relayId: placement.relayId
              }
            }
          : process,
      acquisitionGeneration: mintClaudeAcquisitionGeneration(deps),
      options: launch.savedOptions.options,
      initialization: {
        proof: initProof,
        account: launch.account,
        resumesTranscript: launch.resumesTranscript,
        onLateRefusal: (error) => callbacks.handleExit(sessionId, attempt, error)
      },
      ...(deps.mintLinkId ? { linkId: deps.mintLinkId() } : {}),
      observedAt: deps.now?.() ?? Date.now()
    })
    const session = publication.session
    session.launchPermissionMode = configuredClaudePermissionMode(launch.options)
    liveSession = session
    adoptClaudeStructuredSpawnOptions(session, launch.savedOptions)
    acquisitions.deleteIfCurrent(sessionId, attempt)
    await withAgentSessionCreatePhase('publish', input.recordPhase, async () => {
      sessions.set(sessionId, session)
      attempt.published = true
      for (const event of attempt.buffered.splice(0)) {
        event()
      }
    })
    // A child whose exit already reached `handleExit` is not handed over as live: the create
    // fails with the CLI's own diagnostic, as one that died before publish does.
    if (sessions.get(sessionId) !== session) {
      throw (
        exits.get(sessionId)?.error ?? new Error('claude session ended before acquisition returned')
      )
    }
    // The host calls open after publication and holds input until it settles.
    return publication.acquisition
  } catch (error) {
    unbindReadingControl?.()
    const relay = attempt.connection?.relay
    if (relay?.placement.reattaching && !relay.exited) {
      await relay.detach()
      relay.release()
      translator?.dispose()
      acquisitions.deleteIfCurrent(sessionId, attempt)
      throw new AgentSessionRelayAdoptionError(error)
    }
    const acquisitionError = await resolveClaudeAcquisitionError({
      error,
      sessionId,
      sessions,
      attempt,
      translator,
      prompts,
      releaseAcquisition: () => acquisitions.deleteIfCurrent(sessionId, attempt)
    })
    throw acquisitionError
  } finally {
    attempt.finish()
  }
}
