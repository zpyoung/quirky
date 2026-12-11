import { createBrowserUuid } from '@/lib/browser-uuid'
import {
  enqueueAgentProcessInspection,
  type InspectionPriority
} from './agent-process-inspection-queue'
import type { RecognizedAgentProcess } from '../../../../shared/agent-process-recognition'
import type { ProcessMonitorOptions } from './agent-completion-process-types'
import { createAgentCompletionPollScheduler } from './agent-completion-poll-scheduler'
import {
  handleAgentCompletionInspectionResult,
  type RemoteInspectionState
} from './agent-completion-inspection-result'

type ForegroundExitWatch = {
  id: string
  incarnationId: string
  watchId: string
  processName: string
  armed: boolean
}

export function createAgentCompletionProcessMonitor({
  options,
  state,
  pendingTitle,
  establishAgentEvidence,
  clearAgentRunEvidence,
  hasPendingHookDone,
  dispatchCompletion
}: ProcessMonitorOptions) {
  const remoteInspection: RemoteInspectionState = {
    authorityGeneration: null,
    observationEpoch: -1,
    bindingKey: null,
    knownAuthorityGenerations: new Set<string>()
  }
  let foregroundExitWatch: ForegroundExitWatch | null = null
  let watchedBinding: { id: string; incarnationId: string } | null = null

  function bindRemoteInspectionGeneration(ptyId: string, incarnationId: string | null): void {
    if (options.isRemotePtyId?.(ptyId) !== true) {
      return
    }
    const bindingKey = `${ptyId}\0${incarnationId ?? ''}`
    if (remoteInspection.bindingKey === bindingKey) {
      return
    }
    remoteInspection.bindingKey = bindingKey
    remoteInspection.authorityGeneration = null
    remoteInspection.observationEpoch = -1
    remoteInspection.knownAuthorityGenerations.clear()
    // Invalidate reads queued for a prior same-id incarnation.
    state.inspectionGeneration += 1
  }
  const { clearPollTimer, scheduleNextPoll, shouldRunCadenceInspection } =
    createAgentCompletionPollScheduler({
      options,
      state,
      pendingTitle,
      requestInspection,
      hasArmedForegroundExitWatch: () => {
        reconcileWatchBinding()
        if (foregroundExitWatch && !isCurrentWatch(foregroundExitWatch)) {
          cancelForegroundExitWatch()
        }
        return foregroundExitWatch?.armed === true
      }
    })

  function reconcileWatchBinding(): void {
    const id = options.getPtyId()
    if (
      watchedBinding &&
      id &&
      (watchedBinding.id !== id ||
        watchedBinding.incarnationId !== options.getExpectedIncarnationId?.())
    ) {
      watchedBinding = null
      state.lastForegroundAgent = null
      state.pendingProcessExit = null
      state.inspectionGeneration += 1
      cancelForegroundExitWatch()
    }
  }

  function isCurrentWatch(watch: ForegroundExitWatch): boolean {
    return (
      foregroundExitWatch === watch &&
      !state.disposed &&
      options.isLive() &&
      options.getPtyId() === watch.id &&
      options.getExpectedIncarnationId?.() === watch.incarnationId &&
      state.lastForegroundAgent?.processName === watch.processName
    )
  }

  function cancelForegroundExitWatch(): void {
    const watch = foregroundExitWatch
    if (watch) {
      foregroundExitWatch = null
      void options
        .foregroundExitWatch?.({
          action: 'cancel',
          id: watch.id,
          incarnationId: watch.incarnationId,
          watchId: watch.watchId
        })
        .catch(() => {})
    }
  }

  async function armForegroundExitWatch(id: string, incarnationId: string, processName: string) {
    const send = options.foregroundExitWatch
    if (!send || foregroundExitWatch || state.disposed || options.isRemotePtyId?.(id) === true) {
      return
    }
    const key = { id, incarnationId, watchId: createBrowserUuid() }
    const watch: ForegroundExitWatch = { ...key, processName, armed: false }
    foregroundExitWatch = watch
    let settled = false
    try {
      const registration = await send({ ...key, action: 'arm', processName })
      settled = registration !== 'armed'
      if (settled || !isCurrentWatch(watch) || pendingTitle.get()) {
        return
      }
      watch.armed = true
      watchedBinding = { id, incarnationId }
      clearPollTimer()
      const result = await send({ ...key, action: 'wait' })
      settled = true
      if (result === 'exited' && isCurrentWatch(watch)) {
        // Kernel exit only wakes a fresh inspection; it does not prove an idle prompt or turn end.
        requestInspection(pendingTitle.get() ? 'pending-title' : 'cadence', true)
      }
    } catch {
      // Unsupported preloads, denied watches and transport loss all leave cadence authoritative.
    } finally {
      if (foregroundExitWatch === watch) {
        if (settled) {
          foregroundExitWatch = null
        } else {
          cancelForegroundExitWatch()
        }
        scheduleNextPoll()
      }
    }
  }

  function handleRecognizedProcess(process: RecognizedAgentProcess): void {
    reconcileWatchBinding()
    if (foregroundExitWatch && foregroundExitWatch.processName !== process.processName) {
      cancelForegroundExitWatch()
      scheduleNextPoll()
    }
    state.pendingProcessExit = null
    if (state.lastForegroundAgent?.agent !== process.agent) {
      if (state.lastForegroundAgent && state.hasAgentRunEvidence) {
        if (
          options.shouldSuppressProcessReplacementCompletion?.(
            state.lastForegroundAgent,
            process
          ) !== true
        ) {
          dispatchCompletion('process-exit', state.lastForegroundAgent.processName, {
            completionIdentity: {
              source: 'process-exit',
              identity: `${state.lastForegroundAgent.agent}:${state.lastForegroundAgent.processName}`,
              agentIdentity: state.lastForegroundAgent.agent
            }
          })
        }
      }
      state.processSession += 1
    }
    state.lastForegroundAgent = process
    establishAgentEvidence()
  }

  function requestInspection(priority: InspectionPriority, fresh = false): void {
    if (state.disposed || state.inspectionInFlight || !options.isLive()) {
      return
    }
    reconcileWatchBinding()
    if (priority === 'cadence' && !shouldRunCadenceInspection()) {
      return
    }
    const ptyId = options.getPtyId()
    if (!ptyId) {
      return
    }
    if (priority === 'pending-title') {
      cancelForegroundExitWatch()
    }
    const expectedIncarnationIdAtRequest = options.getExpectedIncarnationId?.() ?? null
    bindRemoteInspectionGeneration(ptyId, expectedIncarnationIdAtRequest)
    state.inspectionInFlight = true
    const generationAtRequest = state.inspectionGeneration
    const sameBinding = () =>
      !state.disposed &&
      options.isLive() &&
      generationAtRequest === state.inspectionGeneration &&
      options.getPtyId() === ptyId &&
      (options.getExpectedIncarnationId?.() ?? null) === expectedIncarnationIdAtRequest
    const pendingTitleIdAtRequest = priority === 'pending-title' ? pendingTitle.get()?.id : null
    enqueueAgentProcessInspection({
      priority,
      canRun: () => !state.disposed,
      // Local reads all resolve out of one process-table capture; remote ones each cost their
      // own execution-host round trip and stay admitted one at a time.
      sharesHostObservation: options.isRemotePtyId?.(ptyId) !== true,
      run: async () => {
        let inspectedRecognizedAgent = false
        let inspectionSucceeded = false
        try {
          const titleAtDispatch = pendingTitle.get()
          if (
            !sameBinding() ||
            (priority === 'cadence' && (!shouldRunCadenceInspection() || titleAtDispatch)) ||
            (priority === 'pending-title' && titleAtDispatch?.id !== pendingTitleIdAtRequest)
          ) {
            return
          }
          const requestStartedAtMonotonic = performance.now()
          // Only a cadence tick on a local pane reads nothing but the name; every other read
          // (pending-title, remote) needs the full capture and must not ask for the cheap one.
          const inspectOptions = {
            ...(expectedIncarnationIdAtRequest
              ? { expectedIncarnationId: expectedIncarnationIdAtRequest }
              : {}),
            ...(priority === 'cadence' && !fresh && options.isRemotePtyId?.(ptyId) !== true
              ? { steadyState: true }
              : {})
          }
          const result = await (Object.keys(inspectOptions).length > 0
            ? options.inspectProcess(ptyId, inspectOptions)
            : options.inspectProcess(ptyId))
          if (sameBinding()) {
            const currentPendingTitle = pendingTitle.get()
            const appliesToCurrentPendingTitle =
              !currentPendingTitle ||
              (priority === 'pending-title' && currentPendingTitle.id === pendingTitleIdAtRequest)
            if (appliesToCurrentPendingTitle) {
              inspectedRecognizedAgent = handleAgentCompletionInspectionResult({
                result,
                requestStartedAtMonotonic,
                options,
                state,
                clearAgentRunEvidence,
                hasPendingHookDone,
                scheduleNextPoll,
                handleRecognizedProcess,
                dispatchCompletion,
                remoteInspection
              })
              if (
                priority === 'cadence' &&
                inspectedRecognizedAgent &&
                expectedIncarnationIdAtRequest &&
                state.lastForegroundAgent
              ) {
                void armForegroundExitWatch(
                  ptyId,
                  expectedIncarnationIdAtRequest,
                  state.lastForegroundAgent.processName
                )
              }
            }
            inspectionSucceeded = true
          }
        } catch {
          if (sameBinding()) {
            state.pendingProcessExit = null
            state.consecutiveInspectionErrors += 1
          }
        } finally {
          state.inspectionInFlight = false
          if (!sameBinding()) {
            if (pendingTitle.get()) {
              requestInspection('pending-title')
            } else {
              scheduleNextPoll()
            }
          } else {
            const currentPendingTitle = pendingTitle.get()
            if (currentPendingTitle) {
              if (
                priority === 'pending-title' &&
                currentPendingTitle.id === pendingTitleIdAtRequest
              ) {
                pendingTitle.finishInspection(
                  currentPendingTitle.id,
                  inspectionSucceeded,
                  inspectedRecognizedAgent
                )
              } else {
                requestInspection('pending-title')
              }
            }
            scheduleNextPoll()
          }
        }
      }
    })
  }

  return {
    requestInspection,
    scheduleNextPoll,
    clearPollTimer,
    cancelForegroundExitWatch,
    observeRecognizedProcess: (process: RecognizedAgentProcess) => {
      if (!state.disposed) {
        handleRecognizedProcess(process)
      }
    },
    start: () => {
      state.pollTrackingStarted = true
      scheduleNextPoll()
    },
    recordActivity: () => {
      state.lastPaneActivityAt = Date.now()
      if (state.pollTimer === null || state.pollTimerTier === 'no-evidence') {
        scheduleNextPoll()
      }
    },
    incrementGeneration: () => {
      state.inspectionGeneration += 1
      state.pendingProcessExit = null
      cancelForegroundExitWatch()
      scheduleNextPoll()
    }
  }
}
