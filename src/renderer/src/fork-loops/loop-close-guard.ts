import { toast } from 'sonner'
import { shouldConfirmRunningTerminalClose } from '@/components/terminal/running-terminal-close-guard'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { TerminalTabCloseReason } from '@/store/slices/terminal-tab-retirement'
import type { TerminalTabCloseIntent } from '@/components/terminal/terminal-tab-close-intent'
import type { LoopSnapshot } from '../../../shared/fork-loops/loop-types'
import { loopHostContact, loopOwnerEnvironmentId } from './loop-host'
import { loopHostApi } from './loop-host-api'
import { markPairedLoopsUnconfirmed, pairedLoopsStore } from './paired-loops-store'
import { hostTerminalTabId } from './use-pane-loop'

export type LoopCloseChoice = 'keep-running' | 'stop'

type LoopCloseOptions = {
  force?: boolean
  rejectPinned?: boolean
  reason?: TerminalTabCloseIntent
  hostCloseReason?: TerminalTabCloseReason
  lifecyclePtyId?: string
  skipRunningProcessConfirm?: boolean
  onCancel?: () => void
}

let pendingCancel: (() => void) | undefined

type LiveTabLoop = { loop: LoopSnapshot; environmentId?: string }

function isLiveInTab(loop: LoopSnapshot, tabId: string): boolean {
  return loop.tab?.tabId === tabId && (loop.state === 'running' || loop.state === 'needs-you')
}

/** Only a host that can answer the choice counts, or the prompt would block every close. */
function findLivePairedLoopForTab(terminalTabId: string): LiveTabLoop | undefined {
  const state = useAppStore.getState()
  for (const [environmentId, read] of pairedLoopsStore.getState().reads) {
    const tabId = hostTerminalTabId(terminalTabId)
    const loop = read.confirmed && read.loops?.find((candidate) => isLiveInTab(candidate, tabId))
    if (
      loop &&
      loopOwnerEnvironmentId(state, loop.worktreeId) === environmentId &&
      loopHostContact(state.runtimeStatusByEnvironmentId.get(environmentId)) === 'live'
    ) {
      return { loop, environmentId }
    }
  }
  return undefined
}

function findLiveLoopForTab(terminalTabId: string): LiveTabLoop | undefined {
  const loopsById = useAppStore.getState().loopsById ?? {}
  const loop = Object.values(loopsById).find((candidate) => isLiveInTab(candidate, terminalTabId))
  return loop ? { loop } : findLivePairedLoopForTab(terminalTabId)
}

/**
 * Takes over the close of a tab hosting a running or needs-you loop and asks whether to keep the
 * loop running in the background or stop it. Returns `true` when it took over; `reenter` runs after
 * the user's choice has been applied. Returns `false` without prompting for closes that must never
 * raise a modal (agent exit, lifecycle and bulk closes, and the post-confirmation re-entry).
 */
export function guardLoopTerminalClose(
  terminalTabId: string,
  options: LoopCloseOptions | undefined,
  reenter: () => void
): boolean {
  const live = findLiveLoopForTab(terminalTabId)
  if (!live || !shouldConfirmRunningTerminalClose(options)) {
    return false
  }
  pendingCancel = options?.onCancel
  useAppStore.getState().requestLoopCloseConfirm({
    loopId: live.loop.id,
    loopName: live.loop.name,
    environmentId: live.environmentId,
    tabId: terminalTabId,
    onDone: reenter
  })
  return true
}

/** Applies the user's choice to the pending loop close, then lets the close proceed. */
export async function resolveLoopCloseChoice(choice: LoopCloseChoice): Promise<void> {
  const pending = useAppStore.getState().loopCloseConfirm
  if (!pending) {
    return
  }
  const { environmentId } = pending
  try {
    const api = loopHostApi(
      environmentId === undefined ? { kind: 'local' } : { kind: 'environment', environmentId }
    )
    await (choice === 'keep-running' ? api.detach(pending.loopId) : api.stop(pending.loopId, 'now'))
  } catch (error) {
    // closing anyway would end the agent PTY with the loop still marked running
    toast.error(
      translate(
        'fork.loops.status.close.failed',
        'Could not update the loop, so the tab stays open.'
      ),
      { description: error instanceof Error ? error.message : undefined }
    )
    if (environmentId !== undefined) {
      // nothing re-reads the host while its tabs are hidden, so a stale loop would block every close
      markPairedLoopsUnconfirmed(environmentId)
    }
    cancelLoopClose()
    return
  }
  pendingCancel = undefined
  useAppStore.getState().resolveLoopCloseConfirm()
}

/** Abandons the pending loop close and reports it to the original caller. */
export function cancelLoopClose(): void {
  const onCancel = pendingCancel
  pendingCancel = undefined
  useAppStore.setState({ loopCloseConfirm: null })
  onCancel?.()
}
