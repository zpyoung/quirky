import { useEffect, useState } from 'react'
import { QUIRKY_EDITOR_FILE_SAVED_EVENT } from '@/components/editor/editor-autosave'
import { getRuntimeTargetForFileOwner } from '@/lib/file-owner-runtime-target'
import { useAppStore } from '@/store'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import {
  isRetryableDirectiveVisualFailure,
  peekCachedDirectiveVisual,
  readDirectiveVisual,
  type DirectiveVisualDocument,
  type DirectiveVisualIdentity
} from './directive-visual-read-client'

export type DirectiveVisualDocumentState =
  | { status: 'loading' }
  | { status: 'ready'; document: DirectiveVisualDocument }
  | { status: 'unavailable' }

/** Waits before each retry of a read that may yet succeed; bounded, then the failure shows. */
export const DIRECTIVE_VISUAL_RETRY_DELAYS_MS = [1_500, 4_000, 10_000] as const

function waitFor(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(!signal.aborted), ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve(false)
      },
      { once: true }
    )
  })
}

async function loadWithRetries(
  identity: DirectiveVisualIdentity,
  signal: AbortSignal,
  setState: (update: (shown: DirectiveVisualDocumentState) => DirectiveVisualDocumentState) => void,
  fresh: boolean
): Promise<void> {
  for (let retry = 0; ; retry += 1) {
    const outcome = await readDirectiveVisual(identity, { fresh })
    if (signal.aborted) {
      return
    }
    if (outcome.ok) {
      setState((shown) =>
        shown.status === 'ready' && shown.document.revision === outcome.document.revision
          ? shown
          : { status: 'ready', document: outcome.document }
      )
      return
    }
    const delay = DIRECTIVE_VISUAL_RETRY_DELAYS_MS[retry]
    if (!isRetryableDirectiveVisualFailure(outcome.reason) || delay === undefined) {
      // Why keep a shown document on `unavailable`: losing contact says nothing about the file.
      setState((shown) =>
        shown.status === 'ready' && outcome.reason === 'unavailable'
          ? shown
          : { status: 'unavailable' }
      )
      return
    }
    if (!(await waitFor(delay, signal))) {
      return
    }
  }
}

/** How many times the editor has saved the visual's file on the chat's own host. */
function useEditorSavesOf(target: RuntimeClientTarget, path: string | null): number {
  const [saves, setSaves] = useState(0)
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  useEffect(() => {
    if (!path) {
      return
    }
    const onSaved = (event: Event): void => {
      const detail: unknown = event instanceof CustomEvent ? event.detail : null
      if (!detail || typeof detail !== 'object' || !('fileId' in detail)) {
        return
      }
      const state = useAppStore.getState()
      const file = state.openFiles.find((open) => open.id === detail.fileId)
      // Same path on another host is another file.
      const owner =
        file?.filePath === path
          ? getRuntimeTargetForFileOwner(state, file.worktreeId, file.runtimeEnvironmentId)
          : null
      if (owner && (owner.kind === 'environment' ? owner.environmentId : null) === environmentId) {
        setSaves((count) => count + 1)
      }
    }
    window.addEventListener(QUIRKY_EDITOR_FILE_SAVED_EVENT, onSaved)
    return () => window.removeEventListener(QUIRKY_EDITOR_FILE_SAVED_EVENT, onSaved)
  }, [environmentId, path])
  return saves
}

/**
 * The visual's current document. Starts from the cached revision when there is one, then asks the
 * host (revalidating it) once `enabled`, and freshly again after each editor save of its file. A
 * later failure keeps a document already shown.
 */
export function useDirectiveVisualDocument(
  identity: DirectiveVisualIdentity,
  enabled: boolean
): DirectiveVisualDocumentState {
  const { sessionId, file } = identity
  const environmentId =
    identity.target.kind === 'environment' ? identity.target.environmentId : null
  const [state, setState] = useState<DirectiveVisualDocumentState>(() => {
    const cached = peekCachedDirectiveVisual(identity)
    return cached ? { status: 'ready', document: cached } : { status: 'loading' }
  })
  const saves = useEditorSavesOf(
    identity.target,
    state.status === 'ready' ? state.document.path : null
  )

  useEffect(() => {
    if (!enabled) {
      return
    }
    const identityNow: DirectiveVisualIdentity = {
      target: environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId },
      sessionId,
      file
    }
    const abort = new AbortController()
    void loadWithRetries(identityNow, abort.signal, setState, saves > 0)
    return () => abort.abort()
  }, [enabled, environmentId, file, sessionId, saves])

  return state
}
