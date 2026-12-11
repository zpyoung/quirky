import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isLocalPathOpenBlocked, showLocalPathOpenBlockedToast } from '@/lib/local-path-open-guard'
import { getLinkSourceLocalOpenOwner } from '@/lib/link-source-local-open-owner'
import { useAppStore } from '@/store'
import { openMarkdownExternalUrl } from './markdown-external-url-open'
import { absolutePathToFileUri, resolveMarkdownLinkTarget } from './markdown-internal-links'
import { openMarkdownFileLinkWithSystemDefault } from './markdown-file-link-system-open'
import type { MarkdownPreviewLinkContext } from './markdown-preview-link-actions'
import {
  getMarkdownPreviewLinkTarget,
  isMarkdownPreviewSystemBrowserModifier
} from './markdown-preview-links'

export function handleMarkdownPreviewSystemLinkClick({
  event,
  href,
  filePath,
  context
}: {
  event: React.MouseEvent
  href: string
  filePath: string
  context: MarkdownPreviewLinkContext
}): boolean {
  const { isMac, sourceOwner, sourceRoutingWorktreeId, worktreeRoot } = context
  if (!isMarkdownPreviewSystemBrowserModifier(event, isMac)) {
    return false
  }
  if (sourceOwner.kind === 'unknown') {
    return true
  }
  const osTarget = getMarkdownPreviewLinkTarget(href, filePath)
  if (!osTarget) {
    return true
  }
  let parsed: URL
  try {
    parsed = new URL(osTarget)
  } catch {
    return true
  }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    openMarkdownExternalUrl(parsed.toString(), {
      state: useAppStore.getState(),
      worktreeId: sourceRoutingWorktreeId,
      sourceOwner,
      modifierHeld: true
    })
    return true
  }
  if (parsed.protocol !== 'file:') {
    return true
  }
  if (
    isLocalPathOpenBlocked(
      getLinkSourceLocalOpenOwner(useAppStore.getState(), sourceOwner, sourceRoutingWorktreeId)
    )
  ) {
    // Why: the client OS cannot open server-local runtime or SSH paths.
    showLocalPathOpenBlockedToast()
    return true
  }
  const classified = resolveMarkdownLinkTarget(href, filePath, worktreeRoot)
  if (classified?.kind !== 'markdown' && classified?.kind !== 'file') {
    return true
  }
  const openInEditor = markdownPreviewLinkEditorOpener(href, filePath, context)
  if (classified.kind === 'markdown' || classified.line !== undefined) {
    const cleanUri = absolutePathToFileUri(classified.absolutePath)
    void window.api.shell.pathExists(classified.absolutePath).then((exists) => {
      if (!exists) {
        toast.error(
          translate(
            'auto.components.editor.MarkdownPreview.6c043947ae',
            'File not found: {{value0}}',
            { value0: classified.relativePath ?? classified.absolutePath }
          )
        )
        return
      }
      void openMarkdownFileLinkWithSystemDefault(cleanUri, openInEditor)
    })
    return true
  }
  void openMarkdownFileLinkWithSystemDefault(parsed.toString(), openInEditor)
  return true
}

/** Opens the link in a Quirky editor tab when main declines to launch it; null without a workspace. */
export function markdownPreviewLinkEditorOpener(
  href: string,
  filePath: string,
  context: Pick<
    MarkdownPreviewLinkContext,
    | 'sourceRoutingWorktreeId'
    | 'worktreeRoot'
    | 'sourceOwner'
    | 'resolvedSourceRuntimeEnvironmentId'
    | 'activateMarkdownLink'
  >
): (() => void) | null {
  const { sourceRoutingWorktreeId, worktreeRoot, sourceOwner } = context
  if (!sourceRoutingWorktreeId) {
    return null
  }
  return () =>
    void context.activateMarkdownLink(href, {
      sourceFilePath: filePath,
      worktreeId: sourceRoutingWorktreeId,
      worktreeRoot,
      runtimeEnvironmentId: context.resolvedSourceRuntimeEnvironmentId,
      sourceOwner
    })
}
