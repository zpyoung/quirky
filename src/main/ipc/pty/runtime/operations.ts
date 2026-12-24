import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime-pty-id'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import type {
  IPtyProvider,
  PtyProviderBufferSnapshotOptions
} from '../../../providers/pty-provider-contract'
import { LocalPtyProvider } from '../../../providers/local-pty-provider'
import { ptyIncarnationById, ptyOwnership } from '../provider/ownership-state'
import { clearProviderPtyState } from '../provider/state-cleanup'
import { SessionNotFoundError } from '../../../daemon/daemon-errors'
import { UNVERIFIED_PROCESS_EXIT_CODE } from '../../../../shared/terminal-exit-cause'
import { isRendererViewShowingPty, ptySizes } from '../delivery/visibility-state'
import { isHiddenRendererPty } from '../../pty-hidden-delivery-gate'
import { seedTerminalRestoreRecordsFromSpawnResult } from '../pane/agent-session-owners'
import { admitProviderReattachLaunchIdentity } from '../pane/launch-authority'
import { seedHeadlessTerminalFromSpawnResult } from '../pane/terminal-spawn-restore'
import { hideRuntimeOwnedRendererDelivery } from './spawn-hidden-delivery'
import { rendererSerializerReadiness } from '../pane/serializer-state'
import { getProviderForPty, localProvider, resolvePtyExecutionHost } from '../provider/registry'
import { inspectPtyProviderProcess } from '../../../providers/pty-process-inspection'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import {
  writeRefused,
  writeUnverifiable,
  isSettledWrite,
  type WriteSettlement
} from '../../../../shared/pty-write-settlement'
import { isDrivingInputKind, type TerminalInputKind } from '../../../../shared/terminal-input-kind'

type RuntimeWriteDeps = Pick<PtyRuntimeControllerDeps, 'runtime'>

export function writePtyFromRuntimeController(
  deps: RuntimeWriteDeps,
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind
): boolean
export function writePtyFromRuntimeController(
  deps: RuntimeWriteDeps,
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind,
  options: { waitForSettlement: true }
): WriteSettlement | Promise<WriteSettlement>
export function writePtyFromRuntimeController(
  deps: RuntimeWriteDeps,
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind,
  options?: { waitForSettlement: true }
): boolean | WriteSettlement | Promise<WriteSettlement> {
  const observeAcceptedInput = (): void => {
    if (isDrivingInputKind(inputKind) && ptyOwnership.get(ptyId) === LOCAL_EXECUTION_HOST_ID) {
      deps.runtime?.observeClaudeTerminalEvidence?.(ptyId, { kind: 'input', data })
    }
  }
  let provider: IPtyProvider
  try {
    provider = getProviderForPty(ptyId)
  } catch {
    return options?.waitForSettlement ? writeRefused('provider_unavailable') : false
  }
  if (options?.waitForSettlement) {
    // A provider that cannot settle says so before any effect; synthesizing acceptance
    // from the fire-and-forget write is what cleared durable mailbox reservations.
    if (!provider.writeWithSettlement) {
      return writeRefused('provider_cannot_settle')
    }
    deps.runtime?.terminalRunFacts?.recordInput(ptyId, inputKind, data)
    try {
      const result = provider.writeWithSettlement(ptyId, data)
      const observe = (settlement: WriteSettlement): WriteSettlement => {
        if (settlement.outcome === 'accepted') {
          observeAcceptedInput()
        }
        return settlement
      }
      return isSettledWrite(result) ? observe(result) : result.then(observe)
    } catch {
      // A synchronous throw cannot prove the transport took nothing.
      return writeUnverifiable('provider_threw_after_handoff', true)
    }
  }
  deps.runtime?.terminalRunFacts?.recordInput(ptyId, inputKind, data)
  try {
    const accepted = provider.write(ptyId, data) !== false
    if (accepted) {
      observeAcceptedInput()
    }
    return accepted
  } catch {
    return false
  }
}

export async function probePtyLivenessFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  ptyId: string
): Promise<boolean | null> {
  try {
    // Why: no locally routed provider can authoritatively answer for a
    // remote host's PTY, so remote-scoped ids stay unknown, never absent.
    if (isRemoteRuntimePtyId(ptyId)) {
      return null
    }
    // Why: during cold start the daemon swap is in flight; the pre-swap
    // fallback would answer absent for every daemon-owned id.
    const startupPromise = deps.getLocalPtyProviderStartupPromise(resolvePtyExecutionHost(ptyId))
    if (startupPromise) {
      await startupPromise
    }
    const provider = getProviderForPty(ptyId)
    if (provider.probePtyLiveness) {
      return await provider.probePtyLiveness(ptyId)
    }
    // Why: the in-process provider is its own sole owner (#12393), so its
    // refusal is authoritative; every other probe-less provider is doubt.
    if (provider instanceof LocalPtyProvider) {
      return provider.hasPty(ptyId)
    }
    return null
  } catch {
    return null
  }
}

/** Reattaches a local daemon stream, retiring a confirmed absent process so its waiters can finish. */
export async function attachPtyFromRuntimeController(
  deps: Pick<
    PtyRuntimeControllerDeps,
    | 'runtime'
    | 'transitionSpawnHiddenRendererPtyDeliveryState'
    | 'syncPtyBackgroundedDelivery'
    | 'sendPtyExitToRenderer'
  >,
  ptyId: string
): Promise<boolean> {
  if (resolvePtyExecutionHost(ptyId) !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  let provider: IPtyProvider
  try {
    provider = getProviderForPty(ptyId)
  } catch {
    return false
  }
  if (provider !== localProvider || provider instanceof LocalPtyProvider) {
    return false
  }
  // A pane's own hidden claim stays its own; a reveal or exit clears main's.
  if (!isRendererViewShowingPty(ptyId) && !isHiddenRendererPty(ptyId)) {
    hideRuntimeOwnedRendererDelivery(deps, ptyId)
  }
  const incarnationId = ptyIncarnationById.get(ptyId)
  try {
    const sequenceBeforeProviderAttach = deps.runtime?.getPtyOutputSequence?.(ptyId) ?? 0
    const attachResult = await provider.attach(ptyId)
    if (attachResult?.providerSequence) {
      deps.runtime?.synchronizePtyOutputSequenceFromProvider?.(
        ptyId,
        attachResult.providerSequence,
        sequenceBeforeProviderAttach
      )
    }
    if (attachResult) {
      const identity = admitProviderReattachLaunchIdentity(attachResult)
      if (identity && attachResult.id === ptyId && !attachResult.exitedBeforeSpawnReply) {
        deps.runtime?.restoreProviderReattachLaunchIdentity(ptyId, identity)
      }
      // A restarted runtime has never seen this screen; an idle agent may print nothing after attach.
      seedHeadlessTerminalFromSpawnResult(deps.runtime, attachResult, null)
      seedTerminalRestoreRecordsFromSpawnResult(deps.runtime, attachResult)
    }
    deps.syncPtyBackgroundedDelivery?.(ptyId, 'main-attach')
    return true
  } catch (error) {
    if (
      error instanceof SessionNotFoundError &&
      provider === localProvider &&
      ptyIncarnationById.get(ptyId) === incarnationId
    ) {
      clearProviderPtyState(ptyId)
      ptyOwnership.delete(ptyId)
      deps.runtime?.onPtyExit(ptyId, UNVERIFIED_PROCESS_EXIT_CODE, incarnationId, {
        hostExitConfirmed: true
      })
      deps.sendPtyExitToRenderer({
        id: ptyId,
        code: UNVERIFIED_PROCESS_EXIT_CODE,
        ...(incarnationId ? { incarnationId } : {})
      })
    }
    return false
  }
}

export async function getForegroundProcessFromRuntimeController(ptyId: string) {
  try {
    return await getProviderForPty(ptyId).getForegroundProcess(ptyId)
  } catch {
    return null
  }
}

export async function inspectProcessFromRuntimeController(
  ptyId: string,
  options?: { expectedIncarnationId?: string }
) {
  return inspectPtyProviderProcess(getProviderForPty(ptyId), ptyId, options)
}

export async function confirmForegroundProcessFromRuntimeController(ptyId: string) {
  try {
    const provider = getProviderForPty(ptyId)
    // Why: cached foreground evidence cannot resolve a fresh shell conflict.
    return (await provider.confirmForegroundProcess?.(ptyId)) ?? null
  } catch {
    return null
  }
}

export async function confirmShellForegroundFromRuntimeController(ptyId: string) {
  try {
    return (await getProviderForPty(ptyId).confirmShellForeground?.(ptyId)) ?? false
  } catch {
    return false
  }
}

export async function getCwdFromRuntimeController(ptyId: string) {
  try {
    const cwd = await getProviderForPty(ptyId).getCwd(ptyId)
    return cwd || null
  } catch {
    return null
  }
}

export async function hasChildProcessesFromRuntimeController(ptyId: string) {
  try {
    return await getProviderForPty(ptyId).hasChildProcesses(ptyId)
  } catch {
    return false
  }
}

export async function clearBufferFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  ptyId: string
): Promise<void> {
  deps.invalidateHiddenRendererPtyTail?.(ptyId)
  // Why: desktop xterm and daemon/SSH providers hold separate buffers; clear both so mobile resubscribe can't resurrect cleared history.
  if (deps.mainWindow && !deps.mainWindow.isDestroyed()) {
    deps.mainWindow.webContents.send('pty:clearBuffer:request', { ptyId })
  }
  try {
    await getProviderForPty(ptyId).clearBuffer(ptyId)
  } catch {
    /* best effort: renderer clear still handles local PTYs */
  }
}

export async function resetInputModesFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  ptyId: string
): Promise<void> {
  deps.invalidateHiddenRendererPtyTail?.(ptyId)
  // Why: a remote client's reset must also ground this host window's view of the pane.
  if (deps.mainWindow && !deps.mainWindow.isDestroyed()) {
    deps.mainWindow.webContents.send('pty:resetInputModes:request', { ptyId })
  }
  try {
    await getProviderForPty(ptyId).resetInputModes(ptyId)
  } catch {
    /* best effort: an older daemon or relay rejects the request */
  }
}

const settledLocalPtyProviderStartups = new WeakSet<Promise<void>>()
const watchedLocalPtyProviderStartups = new WeakSet<Promise<void>>()

export function hasPtyFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  ptyId: string
): boolean | null {
  try {
    // Why: no locally routed provider can authoritatively answer for a
    // remote host's PTY, so remote-scoped ids stay unknown, never absent.
    if (isRemoteRuntimePtyId(ptyId)) {
      return null
    }
    const startupPromise = deps.getLocalPtyProviderStartupPromise(resolvePtyExecutionHost(ptyId))
    if (startupPromise && !settledLocalPtyProviderStartups.has(startupPromise)) {
      // Why: a sync probe cannot wait out the cold-start daemon swap the way
      // probePtyLiveness does, and the pre-swap provider's "no PTY" for a
      // daemon-restored id is fabricated — answer unverifiable until the swap
      // settles (docs/reference/ssh-execution-boundary.md rule 2).
      if (!watchedLocalPtyProviderStartups.has(startupPromise)) {
        watchedLocalPtyProviderStartups.add(startupPromise)
        const markSettled = (): void => {
          settledLocalPtyProviderStartups.add(startupPromise)
        }
        startupPromise.then(markSettled, markSettled)
      }
      return null
    }
    return getProviderForPty(ptyId).hasPty?.(ptyId) ?? null
  } catch {
    return null
  }
}

export function resizePtyFromRuntimeController(
  deps: Pick<PtyRuntimeControllerDeps, 'invalidateHiddenRendererPtyTail'>,
  ptyId: string,
  cols: number,
  rows: number
): boolean {
  try {
    const previousSize = ptySizes.get(ptyId)
    getProviderForPty(ptyId).resize(ptyId, cols, rows)
    ptySizes.set(ptyId, { cols, rows })
    if (previousSize && (previousSize.cols !== cols || previousSize.rows !== rows)) {
      deps.invalidateHiddenRendererPtyTail?.(ptyId)
    }
    return true
  } catch {
    return false
  }
}

export function hasRendererSerializerFromRuntimeController(ptyId: string): boolean {
  // Why: a synchronous probe lets the runtime decide whether to skip the daemon-snapshot seed (renderer will hydrate) or run it (no renderer authoritative).
  return rendererSerializerReadiness.has(ptyId)
}

export function getRendererSerializerGenerationFromRuntimeController(ptyId: string) {
  return rendererSerializerReadiness.generation(ptyId)
}

export function waitForRendererSerializerFromRuntimeController(
  ptyId: string,
  afterGeneration = 0,
  timeoutMs?: number,
  signal?: AbortSignal
) {
  return rendererSerializerReadiness.wait(ptyId, afterGeneration ?? 0, timeoutMs, signal)
}

export function getSizeFromRuntimeController(ptyId: string) {
  return ptySizes.get(ptyId) ?? null
}

export function supportsVisibleProjectionSnapshotFromRuntimeController(ptyId: string): boolean {
  try {
    return getProviderForPty(ptyId).supportsVisibleProjectionSnapshot?.(ptyId) === true
  } catch {
    return false
  }
}

export async function serializeProviderBufferFromRuntimeController(
  ptyId: string,
  opts?: PtyProviderBufferSnapshotOptions
) {
  try {
    // Why: restored daemon PTYs can be live while their desktop pane is unmounted; query the provider model so phone-local navigation works.
    return (await getProviderForPty(ptyId).getBufferSnapshot?.(ptyId, opts)) ?? null
  } catch {
    return null
  }
}
