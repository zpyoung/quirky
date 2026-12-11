import { translate } from '@/i18n/i18n'
import { getEditorFileOperationContext } from '@/lib/editor-file-operation-owner'
import { resolveOwner } from '@/lib/resolve-owner'
import { structuredAgentSessionHostKey } from '@/runtime/structured-agent-session-host-capability'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { AgentSessionRewindFileScope } from '../../../../../shared/agent-session-rewind'
import { isPathInsideOrEqual } from '../../../../../shared/cross-platform-path'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'

export function rewindFileScopeUnverified(): string {
  return translate(
    'components.native-chat.rewind.workspaceNotConfirmed',
    "Quirky couldn't confirm which workspace files this chat uses."
  )
}

type Review =
  | { ok: false; reason: string }
  | {
      ok: true
      blockedReason: () => string | undefined
      stop: () => void
    }

export function reviewHeaderRewindFiles(
  target: RuntimeClientTarget,
  scope: AgentSessionRewindFileScope
): Review {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const hostId = environmentId ? toRuntimeExecutionHostId(environmentId) : LOCAL_EXECUTION_HOST_ID
  const targetKey = structuredAgentSessionHostKey(target)
  const blockedReason = (state: AppState): string | undefined => {
    const match = resolveOwner(state, { workspaceId: scope.workspaceId, hostId })
    if (
      !state.workspaceSessionReady ||
      !state.hydrationSucceeded ||
      !scope.directory.startsWith('/') ||
      match.kind !== 'resolved' ||
      match.owner.at !== LOCAL_EXECUTION_HOST_ID ||
      (match.owner.endpoint.kind === 'environment' ? match.owner.endpoint.environmentId : null) !==
        environmentId
    ) {
      return rewindFileScopeUnverified()
    }
    for (const file of state.openFiles) {
      if (
        (!file.isDirty && state.editorDrafts[file.id] === undefined) ||
        (file.worktreeId !== scope.workspaceId &&
          !isPathInsideOrEqual(scope.directory, file.filePath))
      ) {
        continue
      }
      try {
        const context = getEditorFileOperationContext(state, file, null)
        if (
          context.expectedExecutionHostId === LOCAL_EXECUTION_HOST_ID &&
          structuredAgentSessionHostKey(context.target) === targetKey
        ) {
          return translate(
            'components.chat.header.rewindSaveEdits',
            'Save your open edits in this workspace before restoring files.'
          )
        }
      } catch {
        return rewindFileScopeUnverified()
      }
    }
    return undefined
  }
  const blocked = blockedReason(useAppStore.getState())
  if (blocked) {
    return { ok: false, reason: blocked }
  }
  // Editing and then saving or reverting while the dialog is open still invalidates its review.
  let changed = false
  const stop = useAppStore.subscribe((state, previous) => {
    if (
      !changed &&
      (state.openFiles !== previous.openFiles || state.editorDrafts !== previous.editorDrafts)
    ) {
      changed = blockedReason(state) !== undefined
    }
  })
  return {
    ok: true,
    stop,
    blockedReason: () =>
      blockedReason(useAppStore.getState()) ??
      (changed
        ? translate(
            'components.chat.header.rewindReviewAgain',
            'Workspace editor buffers changed after review. Review the restore again.'
          )
        : undefined)
  }
}
