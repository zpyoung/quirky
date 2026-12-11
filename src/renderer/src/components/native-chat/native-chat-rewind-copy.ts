import { translate } from '@/i18n/i18n'
import {
  AGENT_SESSION_REWIND_REASONS,
  type AgentSessionRewindCheckpointUnavailableReason,
  type AgentSessionRewindReason,
  type AgentSessionRewindResult
} from '../../../../shared/agent-session-rewind'

const reasonCopy = {
  unsupported: () =>
    translate(
      'components.native-chat.rewind.unsupported',
      "This chat can't go back to an earlier message."
    ),
  'history-not-paginated': () =>
    translate(
      'components.native-chat.rewind.historyNotPaginated',
      "This older Codex chat can't go back to an earlier message. Start a new chat to use Rewind to here."
    ),
  busy: () =>
    translate(
      'components.native-chat.rewind.busy',
      'Available once the agent is idle and nothing in this chat is waiting on you.'
    ),
  'stale-epoch': () =>
    translate(
      'components.native-chat.rewind.staleEpoch',
      'The conversation changed. Review the latest messages and try again.'
    ),
  'invalid-target': () =>
    translate(
      'components.native-chat.rewind.invalidTarget',
      "The conversation can't go back to this message. Nothing was changed."
    ),
  'history-limit': () =>
    translate(
      'components.native-chat.rewind.historyLimit',
      'This conversation is too long to go back in. Nothing was changed.'
    ),
  'provider-refused': () =>
    translate(
      'components.native-chat.rewind.providerRefused',
      "The agent couldn't go back to this message."
    ),
  'proof-mismatch': () =>
    translate(
      'components.native-chat.rewind.proofMismatch',
      "The agent's history didn't match this chat. Check the conversation before continuing."
    ),
  'outcome-unknown': () =>
    translate(
      'components.native-chat.rewind.outcomeUnknown',
      "Quirky couldn't confirm whether the conversation went back to an earlier message. It checks before your next message is sent."
    ),
  'checkpoint-unavailable': () =>
    translate(
      'components.native-chat.rewind.checkpointUnavailable',
      'The file snapshot for this message is no longer available. Nothing was changed.'
    ),
  'workspace-busy': () =>
    translate(
      'components.native-chat.rewind.workspaceBusy',
      'Another chat or a terminal agent is working in this workspace. Stop it first to rewind files, or keep file changes.'
    ),
  'git-index-locked': () =>
    translate(
      'components.native-chat.rewind.gitIndexLocked',
      'Git is busy in this workspace (.git/index.lock is held). Wait for the other Git operation to finish and try again.'
    ),
  'file-restore-failed': () =>
    translate(
      'components.native-chat.rewind.fileRestoreFailed',
      "Quirky couldn't restore the workspace files for this message. Nothing was changed."
    ),
  'file-rollback-incomplete': () =>
    translate(
      'components.native-chat.rewind.fileRollbackIncomplete',
      "Quirky couldn't restore the workspace files, and couldn't put every file back afterwards. The chat wasn't rewound, and a backup of your files was kept on disk."
    ),
  'head-moved': () =>
    translate(
      'components.native-chat.rewind.headMoved',
      "The branch has moved since this message (a commit, checkout or rebase), so its files can't be rewound. Nothing was changed."
    ),
  'undo-unavailable': () =>
    translate(
      'components.native-chat.rewind.undoUnavailable',
      "Quirky couldn't save the current files first, so the rewind couldn't be undone. Nothing was changed."
    )
} satisfies Record<AgentSessionRewindReason, () => string>

export function nativeChatRewindReasonCopy(reason: string | undefined): string {
  const known = AGENT_SESSION_REWIND_REASONS.find((value) => value === reason)
  return known
    ? reasonCopy[known]()
    : translate(
        'components.native-chat.rewind.refused',
        "Quirky couldn't go back to this message. Check the conversation before continuing."
      )
}

export function nativeChatRewindLaterTurnsCopy(count: number): string {
  return count === 1
    ? translate(
        'components.native-chat.rewind.laterTurnOne',
        'The {{count}} turn after it is removed from the chat.',
        { count }
      )
    : translate(
        'components.native-chat.rewind.laterTurnsMany',
        'The {{count}} turns after it are removed from the chat.',
        { count }
      )
}

export function nativeChatRewindUndoWindowCopy(): string {
  return translate(
    'components.native-chat.rewind.undoWindow',
    "Undo is available until the chat changes again. It restores Quirky's transcript, not the agent's original conversation."
  )
}

export function nativeChatRewindUnavailableCopy(): string {
  return translate(
    'components.native-chat.rewind.unavailable',
    'Wait for the chat to finish connecting.'
  )
}

/** The unknown outcome, said where the message has already gone back to the composer. */
export function nativeChatRewindReturnedUnknownCopy(): string {
  return translate(
    'components.native-chat.rewind.outcomeUnknownReturned',
    "Quirky couldn't confirm whether the conversation went back to this message. Your message is back in the composer, and Quirky checks the conversation before your next message is sent."
  )
}

export function nativeChatRewindTimeoutCopy(): string {
  return translate(
    'components.native-chat.rewind.timeout',
    "The chat didn't update after going back to this message. Reopen it to see the latest."
  )
}

export function nativeChatRewindPendingCopy(): string {
  return translate(
    'components.native-chat.rewind.pending',
    'Wait for the conversation to go back to the earlier message.'
  )
}

/** Why "Also rewind workspace files" is off for this message. */
export function nativeChatRewindFilesUnavailableCopy(
  reason: AgentSessionRewindCheckpointUnavailableReason
): string {
  switch (reason) {
    case 'non-git':
      return translate(
        'components.native-chat.rewind.unavailableNonGit',
        'This folder is not a Git repository.'
      )
    case 'workspace-busy':
      return translate(
        'components.native-chat.rewind.unavailableWorkspaceBusy',
        'Another chat or a terminal agent is working in this workspace. Stop it first to rewind files.'
      )
    case 'capture-failed':
      return translate(
        'components.native-chat.rewind.unavailableCaptureFailed',
        "Quirky couldn't snapshot the workspace before this message, often because it is too large to read in time. Its files won't be rewound."
      )
    case 'head-moved':
      return translate(
        'components.native-chat.rewind.unavailableHeadMoved',
        "The branch has moved since this message (a commit, checkout or rebase), so its files can't be rewound."
      )
    case 'no-checkpoint':
      return translate(
        'components.native-chat.rewind.unavailableNoCheckpoint',
        'No file snapshot was saved for this message.'
      )
    case 'checkpoint-unavailable':
    case 'unsupported':
      return translate(
        'components.native-chat.rewind.unavailableExpired',
        'The file snapshot for this message is no longer available.'
      )
  }
}

/** What a rewind that asked for its files says when they didn't come back; null when they did. */
export function nativeChatRewindFilesOutcomeCopy(result: AgentSessionRewindResult): string | null {
  return result.filesRestored === false
    ? translate(
        'components.native-chat.rewind.filesRestoreFailedAfterRewind',
        'Chat was rewound, but workspace files could not be restored. File changes on disk were kept.'
      )
    : null
}

export function nativeChatRewindFilesRestoredCopy(): string {
  return translate(
    'components.native-chat.rewind.filesRestored',
    'Rewound the chat and its workspace files.'
  )
}

export function nativeChatRewindUndoFilesLabel(): string {
  return translate('components.native-chat.rewind.undoFiles', 'Undo file changes')
}

export function nativeChatRewindFilesUndoneCopy(): string {
  return translate(
    'components.native-chat.rewind.filesUndone',
    'Workspace files are back as they were before the rewind. The chat stays rewound.'
  )
}
