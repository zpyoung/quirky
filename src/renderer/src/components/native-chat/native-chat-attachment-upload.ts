// Host-aware resolution for composer attachments (STA-1465). The composer's
// attach surfaces (file drop, file picker, image paste) receive client-local
// paths. Structured chats use their session store; terminal chats served by a
// paired runtime stage files in the same workspace as terminal drops.

import { translate } from '@/i18n/i18n'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import {
  getConnectionExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host'
import { getConnectionIdFromState } from '@/lib/connection-context'
import { getKnownExecutionHostIdForWorktree } from '@/lib/worktree-runtime-owner'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/resolve-owner'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import { resolveExactWorktreeRoute } from '@/lib/worktree-owner-route'
import { captureDirectSshMutationExpectation } from '@/lib/ssh-mutation-expectation'
import { getRuntimeEnvironmentRevision } from '@/runtime/runtime-environment-revision'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { RuntimeStatus } from '../../../../shared/runtime-types'
import { AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY } from '../../../../shared/protocol-version'
import { AGENT_SESSION_WRITE_NOTICE_COPY } from '../../../../shared/agent-session-write-notice-copy'
import type {
  AgentSessionAttachmentPathUploadResult,
  AgentSessionAttachmentUploadTarget
} from '../../../../shared/agent-session-attachments'
import type { AppState } from '@/store/types'
import { NATIVE_FILE_DROP_MAX_PATHS } from '../../../../shared/native-file-drop'
import { findTerminalTabWorktreeId } from './native-chat-file-link'

/** A structured chat on a paired server: files upload into that server's attachment store, which
 *  checks every stored path a message names when it admits the message. */
export type NativeChatRuntimeSessionAttachmentOwner = {
  kind: 'runtime-session'
  environmentId: string
  pairingRevision: number
  sessionId: string
}

export type NativeChatRuntimeTerminalAttachmentOwner = {
  kind: 'runtime-terminal'
  environmentId: string
  pairingRevision: number
  worktreeId: string
  worktreePath: string
  expectedExecutionHostId: 'local' | `ssh:${string}`
  expectedSshTargetId?: string
  expectedSshConnectionGeneration?: number
}
export type NativeChatAttachmentOwner =
  /** `structuredSessionId`: a structured chat on this machine, whose sends claim its pastes. */
  | { kind: 'local'; structuredSessionId?: string }
  | NativeChatRuntimeSessionAttachmentOwner
  /** Only a resolved paired-runtime workspace can stage files for a terminal-backed chat. */
  | {
      kind: 'remote'
      /** The paired server whose own host runs this terminal's agent, so a clipboard image
       *  saved there is readable to it, as a terminal paste is. Absent for a nested SSH host. */
      clipboardImageEnvironmentId?: string
      staging?: NativeChatRuntimeTerminalAttachmentOwner
    }
  /** Store not hydrated / worktree unknown. Callers must not attach local
   *  paths in this window — the worktree may turn out to be remote, and the
   *  agent would silently receive paths it cannot read (see #6648). */
  | { kind: 'not-ready'; notice?: string }

type NativeChatAttachmentOwnerState = Pick<
  AppState,
  | 'detectedWorktreesByRepo'
  | 'floatingWorkspacePath'
  | 'folderWorkspaces'
  | 'projectGroups'
  | 'repos'
  | 'settings'
  | 'sshConnectionStates'
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
  | 'worktreesByRepo'
> &
  Partial<Pick<AppState, 'sshStateByEnvironment'>>

/** Resolve who owns the composer's backing worktree at attach time. Mirrors the
 *  terminal drop resolver's order: runtime owner first, then SSH vs local. */
export function resolveNativeChatAttachmentOwner(
  state: NativeChatAttachmentOwnerState,
  terminalTabId: string
): NativeChatAttachmentOwner {
  const worktreeId = findTerminalTabWorktreeId(state.tabsByWorktree, terminalTabId)
  if (!worktreeId) {
    return { kind: 'not-ready' }
  }
  return resolveNativeChatAttachmentOwnerForWorktree(state, worktreeId)
}

export function resolveNativeChatAttachmentHost(
  state: NativeChatAttachmentOwnerState,
  worktreeId: string
): ExecutionHostId | null {
  if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return getKnownExecutionHostIdForWorktree(state, worktreeId)
  }
  const owner = runtimeEnvironmentIdForWorkspaceOwner(state, { workspaceId: worktreeId })
  // Why: an upload writes files; with two hosts publishing this id it must not land on either.
  if (owner.kind === 'ambiguous') {
    return null
  }
  const runtimeId = owner.environmentId
  const connectionId = getConnectionIdFromState(state, worktreeId)
  if (!runtimeId && connectionId === undefined) {
    return null
  }
  const hostId = runtimeId
    ? toRuntimeExecutionHostId(runtimeId)
    : getConnectionExecutionHostId(connectionId)
  return findKnownWorktreeById(state, worktreeId, hostId) ? hostId : null
}

export function resolveNativeChatAttachmentOwnerForWorktree(
  state: NativeChatAttachmentOwnerState,
  worktreeId: string
): NativeChatAttachmentOwner {
  const hostId = resolveNativeChatAttachmentHost(state, worktreeId)
  if (!hostId) {
    return { kind: 'not-ready' }
  }
  if (hostId === 'local') {
    return { kind: 'local' }
  }
  const host = parseExecutionHostId(hostId)
  if (host?.kind !== 'runtime') {
    return { kind: 'remote' }
  }
  const connectionId = getConnectionIdFromState(state, worktreeId)
  const staging = captureRuntimeTerminalStaging(state, host.environmentId, worktreeId, connectionId)
  return {
    kind: 'remote',
    ...(connectionId === null ? { clipboardImageEnvironmentId: host.environmentId } : {}),
    ...(staging ? { staging } : {})
  }
}

function captureRuntimeTerminalStaging(
  state: NativeChatAttachmentOwnerState,
  environmentId: string,
  worktreeId: string,
  connectionId: string | null | undefined
): NativeChatRuntimeTerminalAttachmentOwner | undefined {
  const pairingRevision = getRuntimeEnvironmentRevision(environmentId)
  const worktree = findKnownWorktreeById(state, worktreeId, toRuntimeExecutionHostId(environmentId))
  if (!worktree?.path || pairingRevision === undefined || connectionId === undefined) {
    return undefined
  }
  const resolution = resolveExactWorktreeRoute(state, worktree)
  if (resolution.kind !== 'resolved' || resolution.route.runtimeEnvironmentId !== environmentId) {
    return undefined
  }
  const executionHost = parseExecutionHostId(resolution.route.executionHostId)
  if ((executionHost?.kind === 'ssh' ? executionHost.targetId : null) !== connectionId) {
    return undefined
  }
  try {
    const expectation = connectionId
      ? captureDirectSshMutationExpectation(state, connectionId, environmentId)
      : { expectedExecutionHostId: 'local' as const }
    return {
      kind: 'runtime-terminal',
      environmentId,
      pairingRevision,
      worktreeId,
      worktreePath: worktree.path,
      ...expectation
    }
  } catch {
    return undefined
  }
}

/** The chat behind a structured composer, as the attachment owner needs it. */
export type NativeChatStructuredAttachmentSession = {
  sessionId: string
  /** Null: the chat runs on this machine. */
  runtimeEnvironmentId: string | null
  /** The host has not confirmed this chat, so nothing can be uploaded into it. */
  sessionPending?: boolean
  sessionPendingNotice?: string
}

/** A structured chat on a paired server owns its attachments by where it runs, not by worktree. */
export function resolveNativeChatRuntimeSessionAttachmentOwner(session: {
  sessionId: string
  runtimeEnvironmentId: string
}): NativeChatAttachmentOwner {
  const pairingRevision = getRuntimeEnvironmentRevision(session.runtimeEnvironmentId)
  if (pairingRevision === undefined) {
    return { kind: 'not-ready' }
  }
  return {
    kind: 'runtime-session',
    environmentId: session.runtimeEnvironmentId,
    pairingRevision,
    sessionId: session.sessionId
  }
}

export function nativeChatWorktreeNotReadyNotice(): string {
  return translate(
    'components.native-chat.composer.worktreeNotReady',
    'Worktree not ready — try again in a moment.'
  )
}

export function nativeChatAttachmentOwnerChangedNotice(): string {
  return translate(
    'components.native-chat.composer.attachmentOwnerChanged',
    'This workspace changed hosts while attaching — drop the files again.'
  )
}

export function nativeChatAttachmentUnreadableNotice(): string {
  return translate(
    'components.native-chat.composer.attachmentUnreadable',
    "Couldn't read the dropped files."
  )
}

/** One notice for every file of a drop or pick that did not attach, by name, with the cause they
 *  share when there is one. */
export function nativeChatAttachFailedNotice(names: readonly string[], cause = ''): string {
  const files = names.join(', ')
  const reason = cause.trim().replace(/[^.!?。！？]$/u, '$&.')
  return reason
    ? translate(
        'components.native-chat.composer.attachFailedBecause',
        "Couldn't attach {{files}}. {{reason}}",
        { files, reason }
      )
    : translate('components.native-chat.composer.attachFailed', "Couldn't attach {{files}}.", {
        files
      })
}

export function nativeChatTooManyAttachmentsNotice(): string {
  return translate(
    'components.native-chat.composer.tooManyAttachments',
    'Attach {{value0}} or fewer files at a time.',
    { value0: NATIVE_FILE_DROP_MAX_PATHS }
  )
}

export { nativeChatLocalAttachmentUnsupportedNotice } from './native-chat-composer-target'

/**
 * Ask the chat's server, right before uploading, whether it keeps chat attachments, and which
 * server process will receive the bytes. An older server gets the update notice instead of an
 * upload: a path from this machine would mean nothing to its agent.
 */
export async function prepareNativeChatSessionAttachmentUpload(
  owner: NativeChatRuntimeSessionAttachmentOwner
): Promise<
  { ok: true; target: AgentSessionAttachmentUploadTarget } | { ok: false; notice: string }
> {
  const status = await callRuntimeRpc<RuntimeStatus>(
    { kind: 'environment', environmentId: owner.environmentId },
    'status.get',
    undefined,
    { timeoutMs: 15_000, expectedEnvironmentPairingRevision: owner.pairingRevision }
  )
  if (!status.capabilities?.includes(AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY)) {
    // The same words as any write a server too old for it refuses.
    return {
      ok: false,
      notice: translate(
        'components.native-chat.writeNotice.unsupported',
        AGENT_SESSION_WRITE_NOTICE_COPY.unsupported
      )
    }
  }
  return {
    ok: true,
    target: {
      environmentId: owner.environmentId,
      sessionId: owner.sessionId,
      expectedEnvironmentPairingRevision: owner.pairingRevision,
      expectedEnvironmentRuntimeId: status.runtimeId
    }
  }
}

/**
 * Upload client-local files into the chat's store on its paired server. The chips show progress,
 * so nothing else does; the caller reports what did not attach.
 */
export function uploadNativeChatSessionAttachmentPaths(
  paths: string[],
  target: AgentSessionAttachmentUploadTarget,
  transferId?: string
): Promise<AgentSessionAttachmentPathUploadResult> {
  return window.api.fs.uploadPathsToAgentSessionAttachments({
    ...target,
    paths,
    ...(transferId ? { transferId } : {})
  })
}
