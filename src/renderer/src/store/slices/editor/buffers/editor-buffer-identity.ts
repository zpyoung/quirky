import type { OpenFile } from '../types/open-file'
import type { WorktreeOperationRouteState } from '@/lib/worktree-operation-route'
import { resolveEditorModelOwner } from '@/components/editor/editor-model-owner'
import { resolveContinuedRuntimeEnvironmentRevision } from '@/runtime/runtime-environment-revision'
import { parseExecutionHostId } from '../../../../../../shared/execution-host'

/** The physical file an edit tab shows. Renderer-local; the workspace is never part of it. */
export type EditorBufferIdentity = {
  /** Environment, host, pairing root and path key: equal keys are one file. */
  key: string
  environmentId: string | null
}

/**
 * Null for non-edit views and unresolved owners. SSH files are keyed by connection target; a
 * retarget is caught by the guarded save.
 *
 * The key is not fixed for a live tab: an unpinned runtime tab resolves its pairing live (null
 * before the revision registry loads, the newest proven revision after). A caller must treat a key
 * change as a re-key or join of the existing record, never as a fresh record.
 */
export function editorBufferIdentityOf(
  file: OpenFile,
  state: WorktreeOperationRouteState
): EditorBufferIdentity | null {
  if (file.mode !== 'edit') {
    return null
  }
  const owner = resolveEditorModelOwner(file, state)
  const host = parseExecutionHostId(owner.hostId)
  if (!host) {
    return null
  }
  const { environmentId } = owner
  // A same-host re-pair resolves to the revision it continues; an unproven one stays apart.
  const revisionRoot = environmentId
    ? (resolveContinuedRuntimeEnvironmentRevision(
        environmentId,
        file.operationProvenance?.generation.runtimePairingRevision
      ) ?? null)
    : null
  return {
    // POSIX path spelling remains exact: case and backslashes can distinguish real files.
    key: JSON.stringify([environmentId, host.id, revisionRoot, file.filePath]),
    environmentId
  }
}

/**
 * True when the identity's environment now names another machine. Pass the ids from one
 * `onRuntimeEnvironmentsRetired` event, not a long-lived list: a retired id can be re-paired.
 */
export function isEditorBufferIdentityRetired(
  identity: EditorBufferIdentity,
  retiredEnvironmentIds: readonly string[]
): boolean {
  return identity.environmentId !== null && retiredEnvironmentIds.includes(identity.environmentId)
}
