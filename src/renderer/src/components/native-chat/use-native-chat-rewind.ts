import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ConfirmationDialogContextValue } from '@/components/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import {
  agentSessionRewindFields,
  isAgentSessionRewindTarget,
  type AgentSessionRewindCheckpointAvailability,
  type AgentSessionRewindFilesOutcome,
  type AgentSessionRewindParams,
  type AgentSessionRewindReason,
  type AgentSessionRewindResult,
  type AgentSessionRewindSupport
} from '../../../../shared/agent-session-rewind'
import { readAgentJournalTurn } from '../../../../shared/agent-session-turn-record'
import type { AgentSessionWriteFailure } from '../../../../shared/agent-session-write-failure'
import type { StructuredAgentSessionState } from '../../../../shared/structured-agent-session-reducer'
import {
  nativeChatRewindFilesOutcomeCopy,
  nativeChatRewindFilesRestoredCopy,
  nativeChatRewindFilesUnavailableCopy,
  nativeChatRewindFilesUndoneCopy,
  nativeChatRewindLaterTurnsCopy,
  nativeChatRewindUndoFilesLabel,
  nativeChatRewindUndoWindowCopy,
  nativeChatRewindPendingCopy,
  nativeChatRewindReasonCopy,
  nativeChatRewindReturnedUnknownCopy,
  nativeChatRewindTimeoutCopy,
  nativeChatRewindUnavailableCopy
} from './native-chat-rewind-copy'
import type { StructuredAgentSessionWriteOutcome } from './use-structured-agent-session-mutate'
import { returnMessageToComposer } from './structured-agent-session-message-hand-back'
import { nativeChatRewindOffered } from './native-chat-rewind-eligibility'
import {
  agentSessionContextFloorSequence,
  latestAgentSessionContextClearSequence
} from '../../../../shared/agent-session-context-clear'
import type { AgentJournalCursor } from '../../../../shared/agent-session-journal-types'

/** What a rewind from a turn that crosses a harness switch tells the person before it runs. */
export type NativeChatRewindScope = {
  /** The harness that made the turn. */
  agentLabel: string
  /** Turns after it that the rewind removes. */
  laterTurns: number
  /** The chat is on another harness now, so the rewind also returns it to this one. */
  returnsToAgent: boolean
  /** The turn's harness has no native rewind: it starts fresh with the transcript up to the turn. */
  startsFresh: boolean
}

export type NativeChatRewindSurface = {
  disabledReason: string | null
  eligibleItemIds?: ReadonlySet<string>
  request: (
    itemId: string,
    confirm: ConfirmationDialogContextValue,
    scope?: NativeChatRewindScope
  ) => Promise<void>
}

/** How long a confirmed rewind waits for its new conversation before letting go. */
export const NATIVE_CHAT_REWIND_RESET_TIMEOUT_MS = 120_000

export type RewindInput = {
  sessionId: string
  /** The composer the discarded message returns to, after whatever is typed there. */
  composerScopeKey?: string
  /** Called once the discarded message is back in the composer. */
  onMessageReturned?: () => void
  /** Whether the pane is shown, and so reading; absent means shown. */
  isVisible?: boolean
  state: StructuredAgentSessionState
  contextFloor?: AgentJournalCursor
  /** Undefined until the host has answered for the current runtime. */
  support: AgentSessionRewindSupport | undefined
  /** The host's in-doubt latch: disables the action, never sending. */
  hostBlockedReason?: AgentSessionRewindReason
  blocked: boolean
  fileRewindBlockedReason?: () => string | undefined
  canUndoRewind?: boolean
  send: (
    fields: Omit<AgentSessionRewindParams, 'envelope'>
  ) => Promise<StructuredAgentSessionWriteOutcome<AgentSessionRewindResult>>
  /** Whether the workspace files can go back with the message; null when the host can't say. */
  checkFiles?: (
    itemId: string,
    signal: AbortSignal
  ) => Promise<AgentSessionRewindCheckpointAvailability | null>
  /** Puts back the files the chat's latest file rewind replaced. */
  undoFiles?: () => Promise<AgentSessionRewindFilesOutcome>
}

/** How long the confirmation waits to learn whether files can go back too before it opens without. */
const REWIND_FILES_CHECK_TIMEOUT_MS = 5_000

/** The "Also rewind workspace files" option, or null when the host can't restore files. */
async function rewindFilesOption(
  input: RewindInput,
  itemId: string
): Promise<{ available: boolean; note: string } | null> {
  const availability = await input
    .checkFiles?.(itemId, AbortSignal.timeout(REWIND_FILES_CHECK_TIMEOUT_MS))
    .catch(() => ({ canRestoreFiles: false, reason: 'checkpoint-unavailable' }) as const)
  if (!availability) {
    return null
  }
  const blocked = availability.canRestoreFiles ? input.fileRewindBlockedReason?.() : undefined
  if (blocked) {
    return { available: false, note: blocked }
  }
  return availability.canRestoreFiles
    ? {
        available: true,
        note: translate(
          'components.native-chat.rewind.restoreFilesDescription',
          "Undoes every file change in this workspace since this turn: the agent's, yours, other chats', and untracked files."
        )
      }
    : { available: false, note: nativeChatRewindFilesUnavailableCopy(availability.reason) }
}

/** The toast after a rewind that restored files, with the way back to the files it replaced. */
function offerFilesUndo(input: Pick<RewindInput, 'undoFiles' | 'fileRewindBlockedReason'>): void {
  const { undoFiles, fileRewindBlockedReason } = input
  toast.success(nativeChatRewindFilesRestoredCopy(), {
    duration: 15_000,
    ...(undoFiles
      ? {
          action: {
            label: nativeChatRewindUndoFilesLabel(),
            onClick: () => {
              const blocked = fileRewindBlockedReason?.()
              if (blocked) {
                toast.error(blocked)
                return
              }
              void undoFiles()
                .catch(() => ({ ok: false, reason: 'file-restore-failed' }) as const)
                .then((undone) =>
                  undone.ok
                    ? toast.success(nativeChatRewindFilesUndoneCopy())
                    : toast.error(nativeChatRewindReasonCopy(undone.reason))
                )
            }
          }
        }
      : {})
  })
}

/** The confirmation for a rewind: the plain one, or, with `scope`, one that names the harness and
 *  the turns it removes and says when the engine starts fresh instead of rewinding natively. */
function rewindConfirmCopy(
  scope: NativeChatRewindScope | undefined,
  offersFiles: boolean,
  portable: boolean
): {
  title: string
  description: string
  confirmLabel: string
} {
  const fresh =
    portable || scope?.startsFresh
      ? translate(
          'components.native-chat.rewind.startsFresh',
          'The agent starts fresh with the transcript up to this turn.'
        )
      : null
  if (!scope) {
    const description = offersFiles
      ? translate(
          'components.native-chat.rewind.confirmationBase',
          'Discard this message and everything after it? The message returns to the composer so you can edit and resend it.'
        )
      : translate(
          'components.native-chat.rewind.confirmation',
          'Discard this message and everything after it? The message returns to the composer so you can edit and resend it. File changes on disk are kept.'
        )
    return {
      title: translate('components.native-chat.rewind.title', 'Rewind to here?'),
      description: fresh ? `${description}\n\n${fresh}` : description,
      confirmLabel: translate('components.native-chat.rewind.confirm', 'Rewind')
    }
  }
  const agent = scope.agentLabel
  const lines = [
    scope.returnsToAgent
      ? translate(
          'components.native-chat.rewind.returnsToAgent',
          'The chat goes back to {{agent}} at this point.',
          { agent }
        )
      : translate(
          'components.native-chat.rewind.discardsFromHere',
          'Discard this message and everything after it?'
        ),
    ...(scope.laterTurns > 0 ? [nativeChatRewindLaterTurnsCopy(scope.laterTurns)] : []),
    offersFiles
      ? translate(
          'components.native-chat.rewind.messageReturnsBase',
          'The message returns to the composer so you can edit and resend it.'
        )
      : translate(
          'components.native-chat.rewind.messageReturns',
          'The message returns to the composer so you can edit and resend it. File changes on disk are kept.'
        ),
    ...(fresh ? [fresh] : [])
  ]
  return {
    title: scope.returnsToAgent
      ? translate(
          'components.native-chat.rewind.titleAgentTurn',
          'Rewind to this {{agent}} turn?',
          {
            agent
          }
        )
      : translate('components.native-chat.rewind.title', 'Rewind to here?'),
    description: lines.join(' '),
    confirmLabel: scope.returnsToAgent
      ? translate('components.native-chat.rewind.confirmAgent', 'Rewind to {{agent}}', { agent })
      : translate('components.native-chat.rewind.confirm', 'Rewind')
  }
}

/** Which rewind check refused; `outcome-unknown` whenever nothing proves the rewind did not run. */
function rewindFailureReason(failure: AgentSessionWriteFailure): string | undefined {
  if (failure.kind === 'unconfirmed') {
    return 'outcome-unknown'
  }
  if (failure.kind === 'failed') {
    return undefined
  }
  if (failure.code === 'agent_session_operation_unknown') {
    return 'outcome-unknown'
  }
  if (failure.code === 'structured_agent_session_unsupported') {
    return 'unsupported'
  }
  return failure.details && 'rewindReason' in failure.details
    ? failure.details.rewindReason
    : undefined
}

function isRewindTarget(input: RewindInput, itemId: string): boolean {
  const floor = rewindContextFloor(input)
  const opener = turnOpeners(input.state.items)
  return input.state.items.some(
    (item) =>
      item.itemId === itemId &&
      item.sequence > floor &&
      isAgentSessionRewindTarget(item, (turn) => opener.get(turn))
  )
}

/** Each turn record's opening message, by the record's item id. */
function turnOpeners(items: StructuredAgentSessionState['items']): Map<string, string> {
  const openers = new Map<string, string>()
  for (const item of items) {
    const opener = readAgentJournalTurn(item.body)?.userItemId
    if (opener) {
      openers.set(item.itemId, opener)
    }
  }
  return openers
}

function rewindContextFloor(input: RewindInput): number {
  return Math.max(
    latestAgentSessionContextClearSequence(input.state.items),
    agentSessionContextFloorSequence(input.contextFloor, input.state.epoch)
  )
}

function blockedReason(input: RewindInput): string | null {
  if (input.hostBlockedReason) {
    return nativeChatRewindReasonCopy(input.hostBlockedReason)
  }
  if (input.support?.supported === false && !nativeChatRewindOffered(input.support)) {
    return nativeChatRewindReasonCopy(input.support.reason)
  }
  const { state } = input
  if (!input.support || !state.epoch || state.fence === null || state.status !== 'ready') {
    return nativeChatRewindUnavailableCopy()
  }
  return input.blocked ? nativeChatRewindReasonCopy('busy') : null
}

/** Whether the message went back; read from the state the user confirmed against. */
function returnTargetToComposer(input: RewindInput, itemId: string): boolean {
  const target = input.state.items.find((item) => item.itemId === itemId)
  if (!input.composerScopeKey || target?.body.kind !== 'message') {
    return false
  }
  returnMessageToComposer(input.composerScopeKey, `rewound-${itemId}`, target.body.blocks)
  return true
}

export function useNativeChatRewind(input: RewindInput) {
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  const latest = useRef(input)
  useLayoutEffect(() => {
    latest.current = input
  }, [input])
  // Single-flight from the click on; only `sending` (after Confirm) blocks anything else.
  const inFlight = useRef(false)
  const [sending, setSending] = useState(false)
  // A confirmed rewind whose new conversation has not arrived yet.
  const [awaiting, setAwaiting] = useState<{
    sessionId: string
    epoch: string
    sequence?: number
  } | null>(null)
  const awaitingReset =
    awaiting?.sessionId === input.sessionId &&
    awaiting.epoch === input.state.epoch &&
    (awaiting.sequence === undefined || (input.state.cursor?.sequence ?? 0) < awaiting.sequence)
  // A hidden pane stops reading, so its new conversation cannot arrive; that is no failure to report.
  const hiddenWhileAwaiting = useRef(false)
  const visible = input.isVisible !== false
  useLayoutEffect(() => {
    if (!visible) {
      hiddenWhileAwaiting.current = true
    }
  }, [visible])
  useEffect(() => {
    if (!awaitingReset) {
      return
    }
    hiddenWhileAwaiting.current = latest.current.isVisible === false
    const timer = setTimeout(() => {
      setAwaiting(null)
      if (!hiddenWhileAwaiting.current) {
        toast.error(nativeChatRewindTimeoutCopy())
      }
    }, NATIVE_CHAT_REWIND_RESET_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [awaitingReset])
  const pending = sending || awaitingReset
  const disabledReason = pending ? nativeChatRewindPendingCopy() : blockedReason(input)
  const blockedRef = useRef(false)
  useLayoutEffect(() => {
    blockedRef.current = pending
  }, [pending])

  const request = useCallback<NativeChatRewindSurface['request']>(
    async (itemId, confirm, scope) => {
      const captured = latest.current
      if (
        inFlight.current ||
        blockedRef.current ||
        blockedReason(captured) ||
        !isRewindTarget(captured, itemId)
      ) {
        return
      }
      const expectedEpoch = captured.state.epoch!
      inFlight.current = true
      let keepBlocked = false
      try {
        const files = await rewindFilesOption(captured, itemId)
        if (!active.current) {
          return
        }
        let restoreFiles = false
        const copy = rewindConfirmCopy(
          scope,
          files?.available === true,
          captured.support?.supported === true && captured.support.portable === true
        )
        const undoWindow = captured.canUndoRewind ? nativeChatRewindUndoWindowCopy() : null
        const confirmed = await confirm({
          title: copy.title,
          description: undoWindow ? `${copy.description}\n\n${undoWindow}` : copy.description,
          confirmLabel: copy.confirmLabel,
          cancelLabel: translate('components.native-chat.rewind.cancel', 'Cancel'),
          confirmVariant: 'destructive',
          cancelVariant: 'ghost',
          ...(files
            ? {
                option: {
                  label: translate(
                    'components.native-chat.rewind.restoreFilesLabel',
                    'Also rewind workspace files'
                  ),
                  note: files.note,
                  checked: files.available,
                  disabled: !files.available,
                  onConfirmed: (checked: boolean) => {
                    restoreFiles = checked
                  }
                }
              }
            : {})
        })
        const current = latest.current
        if (!confirmed || !active.current || current.sessionId !== captured.sessionId) {
          return
        }
        if (
          current.state.epoch !== expectedEpoch ||
          current.state.cursor?.sequence !== captured.state.cursor?.sequence
        ) {
          toast.error(nativeChatRewindReasonCopy('stale-epoch'))
          return
        }
        const blocked = blockedReason(current)
        if (blocked) {
          toast.error(blocked)
          return
        }
        const filesBlocked = restoreFiles ? current.fileRewindBlockedReason?.() : undefined
        if (filesBlocked) {
          toast.error(filesBlocked)
          return
        }
        blockedRef.current = true
        setSending(true)
        const outcome = await current.send(
          agentSessionRewindFields({
            itemId,
            expectedEpoch,
            ...(restoreFiles ? { restoreFiles: true } : {})
          })
        )
        if (!active.current || latest.current.sessionId !== captured.sessionId) {
          return
        }
        const reset = latest.current.state.epoch !== expectedEpoch
        const giveBack = () => {
          if (returnTargetToComposer(captured, itemId)) {
            latest.current.onMessageReturned?.()
          }
        }
        if (outcome.kind === 'done') {
          giveBack()
          const filesNote = restoreFiles ? nativeChatRewindFilesOutcomeCopy(outcome.value) : null
          if (filesNote) {
            toast.error(filesNote)
          } else if (outcome.value.filesRestored === true) {
            offerFilesUndo(current)
          }
          const caughtUp =
            reset ||
            (outcome.value.sequence !== undefined &&
              (latest.current.state.cursor?.sequence ?? 0) >= outcome.value.sequence)
          keepBlocked = !caughtUp
          setAwaiting(
            caughtUp
              ? null
              : {
                  sessionId: captured.sessionId,
                  epoch: expectedEpoch,
                  ...(outcome.value.sequence !== undefined
                    ? { sequence: outcome.value.sequence }
                    : {})
                }
          )
          return
        }
        if (outcome.kind === 'dropped') {
          return
        }
        const reason = rewindFailureReason(outcome.failure)
        // A rewind that may have run must never lose the message; a duplicate draft is harmless.
        if (reason === 'outcome-unknown') {
          giveBack()
        }
        if (reset) {
          return
        }
        toast.error(
          reason === 'outcome-unknown' && captured.composerScopeKey
            ? nativeChatRewindReturnedUnknownCopy()
            : nativeChatRewindReasonCopy(reason)
        )
      } finally {
        inFlight.current = false
        blockedRef.current = keepBlocked
        setSending(false)
      }
    },
    []
  )
  /** Whether a send may go now; one refused during a confirmed rewind says why. */
  const admitsSend = useCallback((): boolean => {
    if (blockedRef.current) {
      toast.message(nativeChatRewindPendingCopy())
    }
    return !blockedRef.current
  }, [])
  /** Runs an action only while no confirmed rewind is in flight. */
  const unlessBlocked = useCallback(
    <A extends unknown[]>(run: (...input: A) => void) =>
      (...input: A): void => {
        if (admitsSend()) {
          run(...input)
        }
      },
    [admitsSend]
  )
  const offered = nativeChatRewindOffered(input.support)
  const floor = rewindContextFloor(input)
  const eligibleItemIds = useMemo(() => {
    const opener = turnOpeners(input.state.items)
    return new Set(
      input.state.items
        .filter(
          (item) =>
            item.sequence > floor && isAgentSessionRewindTarget(item, (turn) => opener.get(turn))
        )
        .map((item) => item.itemId)
    )
  }, [floor, input.state.items])
  // Rows re-render only when this changes; none get the action where the provider can never rewind.
  const surface = useMemo<NativeChatRewindSurface | undefined>(
    () => (offered ? { disabledReason, request, eligibleItemIds } : undefined),
    [offered, disabledReason, request, eligibleItemIds]
  )
  return {
    request,
    admitsSend,
    unlessBlocked,
    surface,
    disabledReason,
    pending,
    blockedRef,
    fileRewindBlockedReason: input.fileRewindBlockedReason
  }
}

/** What the pane hosting a structured session tells its rewind. */
export type NativeChatRewindHost = {
  /** The host's in-doubt latch, from its status feed. */
  hostBlockedReason?: AgentSessionRewindReason | null
  onMessageReturned?: () => void
  isVisible?: boolean
  fileRewindBlockedReason?: () => string | undefined
}
