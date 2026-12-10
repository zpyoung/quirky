import type { AgentSessionAccountKind } from '../../shared/agent-session-availability'
import { throwIfSignalAborted, waitForPromiseWithSignal } from '../../shared/abort-signal-reason'
import type { StructuredAgentSessionAcquireInput } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { AgentSessionAcquisitionRefusal } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import type {
  StructuredAgentSessionProviderOpenInput,
  StructuredAgentSessionProviderOpenResult
} from '../native-chat/agent-session-wire/structured-agent-session-provider-open-contract'
import { initializeCodexAppServerConnection } from './codex-app-server-handshake'
import type { CodexAppServerConnection } from './codex-app-server-connection'
import { CodexBackgroundTaskTracker, codexChildWorkSink } from './codex-background-task-tracker'
import type { CodexSubagentExecutions } from './codex-subagent-executions'
import type { CodexDispatchEchoes } from './codex-structured-dispatch-echo'
import type { CodexJournalTranslator } from './codex-structured-journal-translation'
import { codexProviderHandleLink } from './codex-structured-owner-identity'
import {
  openCodexThread,
  readKeptCodexThread,
  type CodexOpenedThread
} from './codex-structured-thread-open'
import { readCodexKeptTurns } from './codex-structured-thread-facts'
import { withCodexVisualsThreadConfig } from './codex-structured-visuals'
import { NATIVE_CHAT_SCRATCH_DIR_ENV } from '../native-chat/native-chat-visuals-delivery'
import {
  restoredCodexSessionOptions,
  reportedCodexSessionOptions
} from './codex-structured-session-options'
import { startBackgroundCodexCatalogRefresh } from './codex-structured-background-catalog'
import { CodexSkillReport } from './codex-structured-skill-report'
import { codexAcquireCatalogAccess } from './codex-structured-acquire-catalog'
import { reportedCodexThreadOptions } from './codex-structured-service-tier'
import {
  assertCodexConnectionOpen,
  codexSessionLifecycle,
  type CodexAcquisitionRegistry,
  type CodexAcquisitionAttempt,
  type CodexSession,
  type CodexStructuredLaunch,
  type CodexStructuredSessionAdapterDeps
} from './codex-structured-session-state'
import type { CodexStructuredSessionTeardown } from './codex-structured-session-teardown'

type CodexOpenContext = {
  input: StructuredAgentSessionAcquireInput
  deps: CodexStructuredSessionAdapterDeps
  launch: CodexStructuredLaunch
  account: AgentSessionAccountKind | undefined
  sessions: Map<string, CodexSession>
  acquisitions: CodexAcquisitionRegistry
  attempt: CodexAcquisitionAttempt
  connection: CodexAppServerConnection
  translator: CodexJournalTranslator | null
  dispatchEchoes: CodexDispatchEchoes
  subagentExecutions: CodexSubagentExecutions
  keptThreadId: string | null
  setPrimaryThreadId: (threadId: string) => void
  forceCloseUnexpected: CodexStructuredSessionTeardown['forceCloseUnexpected']
  hasUnadmittedNotifications: () => boolean
  unbindReadingControl?: () => void
}

/** The host owns the open promise and closes the spawned child if this rejects. */
export async function openCodexStructuredSession(
  start: CodexOpenContext,
  openInput: StructuredAgentSessionProviderOpenInput
): Promise<StructuredAgentSessionProviderOpenResult> {
  const { input, deps, launch, sessions, acquisitions, attempt, connection, translator } = start
  const relay = connection.relay
  const kept = relay?.reattaching === true
  const sessionId = input.identity.sessionId
  const generation = attempt.acquisitionGeneration
  if (
    generation === undefined ||
    openInput.sessionId !== sessionId ||
    openInput.fence !== input.fence ||
    openInput.acquisitionGeneration !== generation
  ) {
    throw new Error('codex open does not match the spawned child')
  }
  const current = (): void => {
    throwIfSignalAborted(openInput.signal)
    const replayingExit = kept && relay.exited
    if (!replayingExit && attempt.exitError) {
      throw attempt.exitError
    }
    acquisitions.assertCurrent(sessionId, attempt)
    if (!replayingExit) {
      assertCodexConnectionOpen(connection, sessionId)
    }
  }
  current()
  let opened: CodexOpenedThread
  if (kept) {
    const threadId = start.keptThreadId
    if (!threadId) {
      throw new Error('A kept Codex app-server has no proved thread')
    }
    let snapshot: CodexOpenedThread | undefined
    if (!relay.exited) {
      try {
        await waitForPromiseWithSignal(
          initializeCodexAppServerConnection(connection, null),
          openInput.signal
        )
        current()
        if (!relay.exited) {
          snapshot = await waitForPromiseWithSignal(
            readKeptCodexThread(connection, threadId, deps.requestTimeoutMs),
            openInput.signal
          )
        }
      } catch (error) {
        if (!relay.exited) {
          throw error
        }
      }
    }
    if (!snapshot) {
      translator?.beginReplayWithoutSnapshot()
    }
    opened = snapshot ?? { threadId }
  } else {
    await waitForPromiseWithSignal(
      initializeCodexAppServerConnection(connection, null),
      openInput.signal
    )
    current()
    opened = await waitForPromiseWithSignal(
      openFreshThread(start, openInput, current),
      openInput.signal
    )
  }
  current()
  start.setPrimaryThreadId(opened.threadId)
  const keptTurns = kept ? readCodexKeptTurns(opened.thread?.turns) : []
  const restored = kept
    ? undefined
    : translator?.restoreThread(opened.threadId, opened.thread ?? {})
  if (restored && !restored.accepted) {
    throw AgentSessionAcquisitionRefusal.historyTooLarge(
      'Codex thread history exceeds the bounded restore queue; history was not partially imported.'
    )
  }
  if (kept) {
    translator?.seedKeptThread(opened.threadId, keptTurns)
  }
  const catalogAccess = codexAcquireCatalogAccess(deps, launch)
  const session: CodexSession = {
    events: input.events,
    account: start.account,
    connection,
    ...codexSessionLifecycle(input.fence, generation),
    threadId: opened.threadId,
    historyMode: opened.historyMode,
    activeTurnIds: new Set(keptTurns.filter((turn) => turn.running).map((turn) => turn.id)),
    abortedTurnIds: new Set(),
    prompts: attempt.window.prompts,
    options: restoredCodexSessionOptions(input.options),
    reportedOptions: reportedCodexThreadOptions(opened),
    ...(catalogAccess ? { catalogAccess } : {}),
    dispatchEchoes: start.dispatchEchoes,
    translator,
    backgroundTasks: new CodexBackgroundTaskTracker(
      opened.threadId,
      start.subagentExecutions,
      codexChildWorkSink(sessionId, deps, input.events)
    ),
    forceCloseUnexpected: (reason) =>
      start.forceCloseUnexpected(sessionId, input.fence, generation, reason),
    ...(start.unbindReadingControl ? { unbindReadingControl: start.unbindReadingControl } : {})
  }
  if (opened.serviceTier) {
    session.nativeDefaults = { ...session.nativeDefaults, serviceTier: opened.serviceTier }
  }
  current()
  sessions.set(sessionId, session)
  for (const event of attempt.window.drain()) {
    event()
  }
  const written = input.events?.written
  if (connection.relay) {
    await waitForPromiseWithSignal(
      connection.relay.releaseReplay(
        written && translator
          ? {
              flush: () => !start.hasUnadmittedNotifications() && translator.flushRelayOutput(),
              written: () => written.call(input.events)
            }
          : undefined
      ),
      openInput.signal
    )
  }
  current()
  acquisitions.deleteIfCurrent(sessionId, attempt)
  if (!relay?.exited) {
    session.skillReport = new CodexSkillReport({
      connection,
      cwd: launch.cwd,
      sessionId,
      isCurrent: () => sessions.get(sessionId) === session && !session.ended,
      publish: () => input.events?.publish(),
      ...(deps.requestTimeoutMs !== undefined ? { timeoutMs: deps.requestTimeoutMs } : {}),
      ...(deps.logger ? { logger: deps.logger } : {})
    })
    session.skillReport.refresh()
    startBackgroundCodexCatalogRefresh({
      session,
      sessionId,
      sessions,
      timeoutMs: deps.requestTimeoutMs,
      logger: deps.logger
    })
  }
  return {
    ...(!kept
      ? {
          link: codexProviderHandleLink({
            threadId: opened.threadId,
            ...(opened.supersededThreadId
              ? { resumed: false, supersedesThreadId: opened.supersededThreadId }
              : { resumed: launch.resumeThreadId !== null }),
            fence: input.fence,
            linkId: deps.mintLinkId?.(),
            observedAt: deps.now?.() ?? Date.now()
          })
        }
      : {}),
    reportedOptions: reportedCodexSessionOptions(session)
  }
}

async function openFreshThread(
  start: CodexOpenContext,
  openInput: StructuredAgentSessionProviderOpenInput,
  current: () => void
) {
  const { connection, launch, deps } = start
  const threadLaunch = await waitForPromiseWithSignal(
    withCodexVisualsThreadConfig(connection, launch, {
      sessionId: openInput.sessionId,
      ...(deps.logger ? { logger: deps.logger } : {})
    }),
    openInput.signal
  )
  current()
  const commandEnv = {
    ...launch.commandEnv,
    ...(launch.visuals ? { [NATIVE_CHAT_SCRATCH_DIR_ENV]: launch.visuals.folder } : {})
  }
  // The host's start ceiling, a close and a Stop own the deadline for thread resume.
  return openCodexThread(
    connection,
    { ...threadLaunch, commandEnv },
    deps.requestTimeoutMs ?? null,
    openInput.signal
  )
}
