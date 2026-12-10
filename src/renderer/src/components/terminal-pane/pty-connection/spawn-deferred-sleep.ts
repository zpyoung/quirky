import { isColdRestoreStartup, paneResumeRecord } from './pane-resume-record'
import { useAppStore } from '@/store'
import { hasWorktreeTeardownStarted } from '@/store/slices/worktree-delete-state-types'
import { hasWorktreeSleepIntent, requestWorktreeWake } from '@/lib/worktree-sleep-intent'
import { writeTerminalOutput } from '@/lib/pane-manager/pane-terminal-output-scheduler'
import type {
  RestoreSpawnIntent,
  SpawnDeferralReason
} from '../../../../../shared/host-spawn-admission'
import {
  agentProviderSessionsEqual,
  type AgentProviderSessionMetadata,
  type SleepingAgentSessionRecord
} from '../../../../../shared/agent-session-resume'
import { parsePaneKey } from '../../../../../shared/stable-pane-id'
import { stablePaneHasLivePty } from '@/lib/sleeping-agent-pane-ownership'
import {
  clearPaneSpawnDeferral,
  getPaneSpawnDeferral,
  setPaneSpawnDeferral
} from '@/lib/pane-spawn-deferral-registry'
import {
  cancelDeferredRestoreRetry,
  queueDeferredRestoreRetry
} from '@/lib/pane-spawn-deferral-drain'
import {
  canResumeHostAutomaticRestores,
  resumeHostAutomaticRestores
} from '@/runtime/resume-host-automatic-restores'
import type { ConnectPanePtySession } from './connect-pane-pty-session'
import { releaseHiddenAgentResumeHold } from './hidden-agent-resume-deferral'
import type { FreshSpawnOptions, PendingStartupCommand } from './fresh-spawn-types'
import { findTerminalTabForPane } from './terminal-tab-id'

const SESSION_RUNNING_ELSEWHERE_NOTICE =
  '\r\n\x1b[2mThis agent session is already running in another tab.\x1b[0m\r\n'

type DeferredSpawn = {
  reason: SpawnDeferralReason
  startupOverride: PendingStartupCommand | null | undefined
  options: FreshSpawnOptions
  record: SleepingAgentSessionRecord | null
  retry?: (intent: RestoreSpawnIntent) => Promise<string | null>
}

function providerSessionLiveInAnotherPane(resume: SleepingAgentSessionRecord): boolean {
  const state = useAppStore.getState()
  return Object.values(state.agentStatusByPaneKey).some((entry) => {
    const pane = entry.paneKey === resume.paneKey ? null : parsePaneKey(entry.paneKey)
    return (
      pane !== null &&
      entry.agentType === resume.agent &&
      agentProviderSessionsEqual(resume.agent, entry.providerSession, resume.providerSession) &&
      stablePaneHasLivePty(
        pane.tabId,
        pane.leafId,
        state.ptyIdsByTabId,
        state.terminalLayoutsByTabId[pane.tabId]
      )
    )
  })
}

function providerSessionQueuedInAnotherTab(
  resume: SleepingAgentSessionRecord,
  ownTabId: string
): boolean {
  const state = useAppStore.getState()
  const sameSession = (
    agent: string | undefined,
    providerSession: AgentProviderSessionMetadata | undefined
  ): boolean =>
    agent === resume.agent &&
    agentProviderSessionsEqual(resume.agent, providerSession, resume.providerSession)
  return (
    Object.entries(state.pendingStartupByTabId).some(
      ([tabId, startup]) =>
        tabId !== ownTabId && sameSession(startup.launchAgent, startup.resumeProviderSession)
    ) ||
    Object.entries(state.automaticAgentResumeClaimsByTabId).some(
      ([tabId, claim]) =>
        tabId !== ownTabId && sameSession(claim.launchAgent, claim.providerSession)
    )
  )
}

/** Adds "Resume automatic restores" once the pane's host proves it can clear the pause. */
function offerHostResume(
  session: ConnectPanePtySession,
  deferral: { reason: SpawnDeferralReason; resume: () => void }
): void {
  const environmentId: string | null = session.runtimeEnvironmentId ?? null
  void canResumeHostAutomaticRestores(environmentId).then((supported) => {
    if (!supported || getPaneSpawnDeferral(session.cacheKey)?.resume !== deferral.resume) {
      return
    }
    setPaneSpawnDeferral(session.cacheKey, {
      ...deferral,
      resumeAutomaticRestores: () => {
        void resumeHostAutomaticRestores(environmentId)
          .catch((error: unknown) => {
            console.warn('[terminal] could not resume automatic restores', error)
          })
          // Why either way: the user asked for this pane, which resumes as their own even if paused.
          .finally(() => deferral.resume())
      }
    })
  })
}

/** A restore the host kept asleep: the pane shows a sleeping overlay and retries when opened. */
export function installSpawnDeferredSleep(session: ConnectPanePtySession): void {
  // Set by the transport for the spawn in flight; read when that spawn settles without a PTY.
  session.pendingSpawnDeferral = null
  session.deferredSpawn = null

  const isCurrent = (deferred: DeferredSpawn): boolean => {
    const state = useAppStore.getState()
    return (
      !session.disposed &&
      session.deps.paneTransportsRef.current.get(session.pane.id) === session.transport &&
      !hasWorktreeTeardownStarted(state.deleteStateByWorktreeId?.[session.deps.worktreeId]) &&
      (findTerminalTabForPane(state, session.deps.worktreeId, session.deps.tabId)?.generation ??
        0) === session.tabGeneration &&
      (!deferred.record ||
        state.sleepingAgentSessionsByPaneKey[deferred.record.paneKey] === deferred.record)
    )
  }

  const show = (deferred: DeferredSpawn): void => {
    session.deferredSpawn = deferred
    const { reason } = deferred
    const deferral = {
      reason,
      resume: () => {
        if (session.deferredSpawn === deferred && isCurrent(deferred)) {
          requestWorktreeWake(session.deps.worktreeId)
          void session.resumeDeferredSpawn('user-resume')
        }
      }
    }
    setPaneSpawnDeferral(session.cacheKey, deferral)
    if (reason === 'paused') {
      offerHostResume(session, deferral)
    } else if (reason !== 'sleeping' && !hasWorktreeSleepIntent(session.deps.worktreeId)) {
      queueDeferredRestoreRetry(
        session.cacheKey,
        session.runtimeEnvironmentId ?? null,
        async () => (await session.resumeDeferredSpawn('automatic-restore')) !== null
      )
    }
  }

  session.enterSpawnDeferredSleep = (
    reason: SpawnDeferralReason,
    startupOverride: PendingStartupCommand | null | undefined,
    options: FreshSpawnOptions,
    visibleAtSpawn: boolean,
    retry?: DeferredSpawn['retry']
  ): void => {
    const state = useAppStore.getState()
    const resume = paneResumeRecord(session, startupOverride)
    const captured = isColdRestoreStartup(startupOverride)
      ? startupOverride.sleepingRecordEntry?.record
      : undefined
    const existing = captured ?? state.sleepingAgentSessionsByPaneKey[session.cacheKey]
    const record =
      existing &&
      (!resume ||
        (existing.agent === resume.agent &&
          agentProviderSessionsEqual(
            resume.agent,
            existing.providerSession,
            resume.providerSession
          )))
        ? existing
        : resume
    if (record && !existing) {
      state.rememberSleepingAgentSession(record)
    }
    const deferred = { reason, startupOverride, options, record, retry }
    if (!isCurrent(deferred)) {
      return
    }
    show(deferred)
    if (!visibleAtSpawn && reason !== 'sleeping') {
      // A reveal that arrived during the hidden attempt is itself a user resume.
      queueMicrotask(() => session.resumeDeferredSpawnOnReveal())
    }
  }

  session.resumeDeferredSpawn = async (intent: RestoreSpawnIntent): Promise<string | null> => {
    const deferred: DeferredSpawn | null = session.deferredSpawn
    if (!deferred || session.disposed || session.transport.getPtyId()) {
      return null
    }
    cancelDeferredRestoreRetry(session.cacheKey)
    if (hasWorktreeSleepIntent(session.deps.worktreeId)) {
      return null
    }
    session.deferredSpawn = null
    if (!isCurrent(deferred)) {
      clearPaneSpawnDeferral(session.cacheKey)
      return null
    }
    const resume = deferred.record
    if (
      resume &&
      (providerSessionLiveInAnotherPane(resume) ||
        providerSessionQueuedInAnotherTab(resume, session.deps.tabId))
    ) {
      clearPaneSpawnDeferral(session.cacheKey)
      // Why no spawn: the session runs or is starting elsewhere, and a second `--resume` forks it.
      writeTerminalOutput(session.pane.terminal, SESSION_RUNNING_ELSEWHERE_NOTICE, {
        foreground: session.deps.isVisibleRef.current === true
      })
      return null
    }
    // Why keep the entry while in flight: until the PTY binds, the pane is still the session's
    // owner, and a sweep in between must not start it in another tab.
    const resuming = { reason: deferred.reason, resume: () => {}, resuming: true as const }
    setPaneSpawnDeferral(session.cacheKey, resuming)
    let ptyId: string | null = null
    let retryGeneration = session.transportStreamGeneration
    try {
      const starting: Promise<string | null> = deferred.retry
        ? deferred.retry(intent)
        : session.startFreshSpawn(deferred.startupOverride, {
            ...deferred.options,
            resumeSpawnIntent: intent
          })
      retryGeneration = session.transportStreamGeneration
      ptyId = await starting
    } catch {
      // A transient owner failure isn't evidence that the conversation was lost.
    } finally {
      if (getPaneSpawnDeferral(session.cacheKey) === resuming) {
        if (
          !ptyId &&
          !session.transport.getPtyId() &&
          retryGeneration === session.transportStreamGeneration &&
          isCurrent(deferred)
        ) {
          show(deferred)
        } else {
          clearPaneSpawnDeferral(session.cacheKey)
        }
      }
    }
    return ptyId
  }

  session.resumeDeferredSpawnOnReveal = (): void => {
    if (session.deferredSpawn && session.deps.isVisibleRef.current) {
      void session.resumeDeferredSpawn('user-resume')
    }
  }

  session.disposeSpawnDeferral = (): void => {
    session.deferredSpawn = null
    cancelDeferredRestoreRetry(session.cacheKey)
    clearPaneSpawnDeferral(session.cacheKey)
    releaseHiddenAgentResumeHold(session)
  }
}
