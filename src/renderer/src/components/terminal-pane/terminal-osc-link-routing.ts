import { resolveTerminalFileLinkText } from '@/lib/terminal-links'
import { splitPathLineHash } from '../../../../shared/file-link-location'
import type { LinkHandlerDeps } from './terminal-link-handlers'
import { resolveTerminalFileUrlTarget } from '../../../../shared/terminal-file-url-target'
import { isTerminalOwnedLinkGesture } from './terminal-link-activation'
import {
  handleTerminalHttpLink,
  type TerminalHttpLinkActionDestinations,
  type TerminalLinkRoutingPreferenceRequester
} from './terminal-url-link-hit-testing'
import type { HttpLinkSourceOwner } from '@/lib/http-link-routing'
import type { TerminalLinkActionContext } from './terminal-link-action-request'
import { handleTerminalFileLink } from './terminal-file-link-actions'
import { showFileLinkOpenFailureToast } from '@/lib/file-link-open-failure-toast'

type TerminalLinkEvent = Pick<MouseEvent, 'metaKey' | 'ctrlKey'> &
  Partial<
    Pick<
      MouseEvent,
      | 'altKey'
      | 'button'
      | 'clientX'
      | 'clientY'
      | 'shiftKey'
      | 'preventDefault'
      | 'stopPropagation'
    >
  >

export function handleOscLink(
  rawText: string,
  event: TerminalLinkEvent | undefined,
  deps: Pick<LinkHandlerDeps, 'worktreeId' | 'worktreePath'> &
    Partial<
      Pick<
        LinkHandlerDeps,
        'runtimeEnvironmentId' | 'startupCwd' | 'terminalHomePath' | 'sourceTabId'
      >
    > & {
      terminalHandle?: string | null
      sourceOwner?: HttpLinkSourceOwner
      requestOpenLinksInAppPreference?: TerminalLinkRoutingPreferenceRequester
      linkActionContext?: TerminalLinkActionContext | null
      actionDestinations?: TerminalHttpLinkActionDestinations
    }
): boolean {
  // desktop links need an intentional gesture so placing the cursor or selecting text never opens one
  if (!isTerminalOwnedLinkGesture(event)) {
    return false
  }
  const finish = (handled: boolean): boolean => {
    if (handled) {
      // Why: prevent anchor navigation without blocking xterm's document-level selection cleanup.
      event?.preventDefault?.()
    }
    return handled
  }

  const openDetectedPathLink = (): boolean => {
    const lineHash = splitPathLineHash(rawText)
    const resolvedPath = resolveTerminalFileLinkText(
      lineHash?.pathText ?? rawText,
      deps.startupCwd || deps.worktreePath,
      deps.terminalHomePath
    )
    if (!resolvedPath) {
      return false
    }
    const resolved = lineHash
      ? { ...resolvedPath, line: lineHash.line, column: lineHash.column }
      : resolvedPath
    return finish(
      handleTerminalFileLink(
        resolved.absolutePath,
        resolved.line,
        resolved.column,
        event as MouseEvent,
        {
          ...deps,
          onOpenFailure: (failure) => showFileLinkOpenFailureToast(resolved.absolutePath, failure)
        },
        deps.linkActionContext,
        rawText
      )
    )
  }

  let parsed: URL
  try {
    parsed = new URL(rawText)
  } catch {
    return openDetectedPathLink()
  }

  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    return finish(
      handleTerminalHttpLink(parsed.toString(), event as MouseEvent, {
        worktreeId: deps.worktreeId,
        sourceTabId: deps.sourceTabId,
        sourceOwner:
          deps.sourceOwner ??
          (deps.runtimeEnvironmentId
            ? { kind: 'runtime', runtimeEnvironmentId: deps.runtimeEnvironmentId }
            : { kind: 'local' }),
        requestOpenLinksInAppPreference: deps.requestOpenLinksInAppPreference,
        linkActionContext: deps.linkActionContext,
        actionDestinations: deps.actionDestinations,
        actionDestination: rawText
      })
    )
  }

  if (parsed.protocol === 'file:') {
    const resolved = resolveTerminalFileUrlTarget(parsed, { allowUncHost: false })
    if (!resolved) {
      return false
    }
    return finish(
      handleTerminalFileLink(
        resolved.filePath,
        resolved.line,
        resolved.column,
        event as MouseEvent,
        {
          ...deps,
          onOpenFailure: (failure) => showFileLinkOpenFailureToast(resolved.filePath, failure)
        },
        deps.linkActionContext,
        rawText
      )
    )
  }
  return false
}
