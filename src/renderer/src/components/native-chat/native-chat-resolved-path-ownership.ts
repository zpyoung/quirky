import { translate } from '@/i18n/i18n'
import type { NativeChatAttachmentOwner } from './native-chat-attachment-upload'

export type NativeChatAttachmentFocusOptions = { focus?: boolean }

export type NativeChatResolvedPathOperation = {
  apply: (insertReferences: ((paths: string[]) => void) | null) => boolean
  cancel: () => void
}

export type NativeChatResolvedPathOptions = NativeChatAttachmentFocusOptions & {
  operation?: NativeChatResolvedPathOperation
  /** Revalidates the destination without granting workspace-file provenance. */
  destinationIsCurrent?: () => boolean
  /** Revalidates internal path ownership when an IME-delayed attachment is applied. */
  targetOwnerIsCurrent?: () => boolean
}

export function nativeChatWorkspaceAttachmentMismatchNotice(): string {
  return translate(
    'components.native-chat.composer.workspaceAttachmentMismatch',
    'Files can only be attached to their source workspace.'
  )
}

/** Whether an attachment captured against `captured` may still land on `current`.
 *  `not-ready` never matches: an unknown owner is not evidence of the same one. */
export function nativeChatAttachmentOwnerUnchanged(
  captured: NativeChatAttachmentOwner,
  current: NativeChatAttachmentOwner
): boolean {
  if (captured.kind === 'remote' && current.kind === 'remote') {
    const before = captured.staging
    const after = current.staging
    return (
      captured.clipboardImageEnvironmentId === current.clipboardImageEnvironmentId &&
      (before === undefined || after === undefined
        ? before === after
        : before.environmentId === after.environmentId &&
          before.pairingRevision === after.pairingRevision &&
          before.worktreeId === after.worktreeId &&
          before.worktreePath === after.worktreePath &&
          before.expectedExecutionHostId === after.expectedExecutionHostId &&
          before.expectedSshConnectionGeneration === after.expectedSshConnectionGeneration)
    )
  }
  if (captured.kind === 'runtime-session' && current.kind === 'runtime-session') {
    return (
      captured.environmentId === current.environmentId &&
      captured.sessionId === current.sessionId &&
      captured.pairingRevision === current.pairingRevision
    )
  }
  if (captured.kind === 'local' && current.kind === 'local') {
    return captured.structuredSessionId === current.structuredSessionId
  }
  return captured.kind === current.kind && captured.kind !== 'not-ready'
}
