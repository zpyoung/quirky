import { useCallback, type Dispatch, type SetStateAction } from 'react'
import type { DiffComment, MobileDiffReviewState } from '../../../src/shared/diff-comment-types'
import type { ConnectionState } from '../transport/types'
import type { RpcClient } from '../transport/rpc-client'
import { useClipboardWriter } from '../platform/clipboard'
import { triggerError, triggerSelection, triggerSuccess } from '../platform/haptics'
import { formatDiffComments, formatMobileDiffReviewPrompt } from './mobile-diff-comments'
import { clearSentMobileDiffComments } from './mobile-diff-comment-edit'
import { reviewTerminalListRead, reviewTerminalSendRun } from './mobile-review-terminal-operations'
import { launchAgentWithPrompt } from './pr-ai-triage-launch'
import { useReviewNotesInFlight } from './use-review-notes-in-flight'
import { useMarkReviewNotesSent } from './use-mark-review-notes-sent'
import { interpretOrThrowRefusalMessage } from '../transport/rpc-refusal-message'
import { healMobileNativeChatStaleInput } from './mobile-native-chat-stale-input'
import type { ReviewScreenState } from './mobile-diff-review-screen-model'
import type { ReviewSheetIntents } from './mobile-diff-review-sheets'

type SendActionsInput = {
  client: RpcClient | null
  connState: ConnectionState
  hostCapabilities: readonly string[]
  worktreeId: string
  screenState: ReviewScreenState
  setActionError: Dispatch<SetStateAction<string | null>>
  sheets: Pick<ReviewSheetIntents, 'openSheet' | 'closeSheet' | 'updateSendSheet'>
  saveCommentsAndReviewState: (
    comments: DiffComment[],
    reviewState: MobileDiffReviewState
  ) => Promise<void>
}

export function useMobileDiffReviewSendActions(input: SendActionsInput) {
  // The seam, not `expo-clipboard`: inside the shell the page's own clipboard needs a secure
  // context, which the iOS custom scheme is not and Android's https is.
  const clipboard = useClipboardWriter()
  const {
    client,
    connState,
    hostCapabilities,
    worktreeId,
    screenState,
    setActionError,
    sheets,
    saveCommentsAndReviewState
  } = input
  const { openSheet, closeSheet, updateSendSheet } = sheets

  const copyNotes = useCallback(async () => {
    if (screenState.kind !== 'ready' || screenState.comments.length === 0) {
      return
    }
    // Caught here because the only caller is `void controller.copyNotes()`: the seam rejects when
    // the pasteboard refused, and an uncaught rejection would leave "copied" as the last word.
    try {
      await clipboard.writeText(formatDiffComments(screenState.comments))
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to copy the review notes')
      return
    }
    triggerSuccess()
    setActionError('Review notes copied')
  }, [clipboard, screenState, setActionError])

  const clearSentNotes = useCallback(async () => {
    if (screenState.kind !== 'ready') {
      return
    }
    const nextComments = clearSentMobileDiffComments(screenState.comments)
    await saveCommentsAndReviewState(nextComments, screenState.reviewState)
  }, [saveCommentsAndReviewState, screenState])

  const markNotesSent = useMarkReviewNotesSent(screenState, saveCommentsAndReviewState)
  const { claimNotes, releaseNotes } = useReviewNotesInFlight()

  // From the picker, a send closes it; a direct send has no picker and must not close one opened meanwhile.
  const sendPromptToTerminal = useCallback(
    async (terminal: string, requested: readonly DiffComment[], fromPicker = true) => {
      // Close first: the screen's line, under the sheet, shows progress and failures.
      if (fromPicker) {
        closeSheet('send')
      }
      const comments = claimNotes(requested)
      if (comments.length === 0) {
        return
      }
      try {
        if (!client || connState !== 'connected') {
          throw new Error('Waiting for desktop...')
        }
        triggerSelection()
        // Marked by terminal handle, not by surface, so a paste orphaned here by native
        // chat would ride along with these notes (#10228). Diff review carries no device token.
        if (!(await healMobileNativeChatStaleInput({ client, terminal, deviceToken: null }))) {
          throw new Error('Failed to send notes')
        }
        const response = await reviewTerminalSendRun.request(client, {
          terminal,
          text: formatMobileDiffReviewPrompt(comments),
          enter: true
        })
        const accepted = interpretOrThrowRefusalMessage(
          () => reviewTerminalSendRun.interpret(response),
          'Failed to send notes'
        )
        if (!accepted) {
          throw new Error('Terminal input is locked')
        }
      } catch (err) {
        releaseNotes(comments)
        triggerError()
        setActionError(err instanceof Error ? err.message : 'Failed to send notes')
        return
      }
      try {
        await markNotesSent(comments)
      } catch {
        // The save reports its own failure.
        return
      } finally {
        releaseNotes(comments)
      }
      triggerSuccess()
      setActionError('Review notes sent')
    },
    [claimNotes, client, connState, closeSheet, markNotesSent, releaseNotes, setActionError]
  )

  const createTerminalAndSend = useCallback(
    async (requested: readonly DiffComment[]) => {
      // Closed up front so the wait (up to a minute for a terminal agent) shows its progress here.
      closeSheet('send')
      // Reported, not thrown: the sheet's caller drops the promise, so a throw would show nothing.
      if (!client || connState !== 'connected') {
        setActionError('Waiting for desktop...')
        return
      }
      const comments = claimNotes(requested)
      if (comments.length === 0) {
        return
      }
      setActionError('Starting an agent...')
      try {
        // The desktop asks which agent to use; the review screen has no picker, so this takes the
        // desktop's own default resolution with no saved recipe.
        const result = await launchAgentWithPrompt({
          client,
          hostCapabilities,
          worktreeId,
          prompt: formatMobileDiffReviewPrompt(comments),
          actionId: null,
          launchSource: 'notes_send'
        })
        if (result.kind === 'not-started' || result.kind === 'unconfirmed') {
          setActionError(result.message)
          return
        }
        if (result.kind === 'prompt-not-sent') {
          // Notes stay unsent so Copy Notes and a later send still carry them.
          setActionError(
            "The agent started, but the notes weren't sent. Use Copy Notes to paste them."
          )
          return
        }
        await markNotesSent(comments)
        triggerSuccess()
        // The warning is a note on a launch that went ahead, so it follows the success, not replaces it.
        setActionError(
          result.warning ? `Review notes sent. ${result.warning}` : 'Review notes sent'
        )
      } finally {
        releaseNotes(comments)
      }
    },
    [
      claimNotes,
      client,
      closeSheet,
      connState,
      hostCapabilities,
      markNotesSent,
      releaseNotes,
      setActionError,
      worktreeId
    ]
  )

  const openSendSheet = useCallback(async () => {
    if (!client || connState !== 'connected') {
      setActionError('Waiting for desktop...')
      return
    }
    openSheet({ kind: 'send', load: { kind: 'loading' } })
    try {
      const response = await reviewTerminalListRead.request(client, {
        worktree: `id:${worktreeId}`
      })
      let terminals
      terminals = interpretOrThrowRefusalMessage(
        () => reviewTerminalListRead.interpret(response),
        'Unable to load agent sessions'
      )
      updateSendSheet({ kind: 'ready', terminals })
    } catch (err) {
      updateSendSheet({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Unable to load agent sessions',
        terminals: []
      })
    }
  }, [client, connState, openSheet, setActionError, updateSendSheet, worktreeId])

  return {
    clearSentNotes,
    copyNotes,
    createTerminalAndSend,
    openSendSheet,
    sendPromptToTerminal
  }
}
