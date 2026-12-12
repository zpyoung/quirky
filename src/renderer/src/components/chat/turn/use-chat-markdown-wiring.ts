import { useMemo } from 'react'
import { openDetectedFilePath } from '@/components/terminal-pane/terminal-file-open-routing'
import {
  fileLinkTargetExists,
  mayCheckFileLinkTargetUnprompted,
  resolveFileLinkTarget,
  type FileLinkHost
} from '@/components/terminal-pane/terminal-file-link-target'
import { createTerminalPathExistenceBatch } from '@/components/terminal-pane/terminal-path-existence-batch'
import type { TerminalPathExistsCache } from '@/components/terminal-pane/terminal-path-exists-cache'
import { useAppStore } from '@/store'
import { routeNativeChatHref } from '../../../../../shared/native-chat-href-routing'
import {
  createNativeChatChipAssets,
  resolveUniqueBareWorkspaceFiles
} from '../../native-chat/native-chat-chip-targets'
import { resolveNativeChatFileLink } from '../../native-chat/native-chat-file-link'
import { showFileLinkUnresolvedToast } from '../../native-chat/native-chat-file-link-toasts'
import {
  nativeChatFileOpenDeps,
  resolveNativeChatHttpLinkRouting
} from '../../native-chat/native-chat-link-target-actions'
import { openNativeChatWebLink } from '../../native-chat/native-chat-web-link-actions'
import { useNativeChatFileLinkContext } from '../../native-chat/use-native-chat-file-link-context'
import type { ChatMarkdownAssets } from '../markdown'

const PATH_WITH_POSITION = /^(.*?)(?::(\d+))?(?::(\d+))?$/

type Wiring = { assets: ChatMarkdownAssets | undefined; onOpenLink: (href: string) => void }

/** A name with no separator can only name a file by itself; deeper paths already carry their place. */
function isBareFilename(pathText: string): boolean {
  return (
    pathText !== '' &&
    pathText !== '.' &&
    pathText !== '..' &&
    !pathText.includes('/') &&
    !pathText.includes('\\')
  )
}

/**
 * How the chat's markdown opens links and finds files: through the same file and web link
 * actions the native chat uses, for the workspace that owns `tabId`. Without a tab no file
 * resolves and no link opens, so nothing in a reply looks clickable that cannot be.
 */
export function useChatMarkdownWiring(tabId: string | undefined): Wiring {
  // an empty id owns no workspace, so the context is null
  const context = useNativeChatFileLinkContext(tabId ?? '')
  return useMemo(() => {
    if (!context) {
      return { assets: undefined, onOpenLink: () => {} }
    }
    const host: FileLinkHost = {
      cwd: context.pathBase ?? context.worktreePath,
      worktreeId: context.worktreeId,
      worktreePath: context.worktreePath,
      runtimeEnvironmentId: context.runtimeEnvironmentId
    }
    const pathExists = createTerminalPathExistenceBatch()
    const existsCache: TerminalPathExistsCache = new Map()
    // Verified canonical paths for bare names, so a click opens the file resolution proved, not
    // wherever the chat's working directory happens to point.
    const canonicalByFilename = new Map<string, string>()
    const openFile = (href: string): void => {
      const target = resolveNativeChatFileLink(href, context)
      if (!target) {
        showFileLinkUnresolvedToast(href)
        return
      }
      openDetectedFilePath(target.absolutePath, target.line, target.column, {
        ...nativeChatFileOpenDeps(target, context),
        openWithSystemDefault: false
      })
    }
    const assets: ChatMarkdownAssets = {
      async resolveFiles(candidates) {
        const found: Record<string, { line?: number } | null> = {}
        const outcomes = await Promise.all(
          candidates.map(async (candidate) => {
            const match = PATH_WITH_POSITION.exec(candidate)
            const pathText = match?.[1] ?? candidate
            const line = match?.[2] === undefined ? null : Number(match[2])
            const column = match?.[3] === undefined ? null : Number(match[3])
            const target = resolveFileLinkTarget(
              {
                pathText,
                line,
                column,
                startIndex: 0,
                endIndex: candidate.length,
                displayText: candidate
              },
              host
            )
            let exact: boolean | null
            try {
              exact =
                target !== null &&
                mayCheckFileLinkTargetUnprompted(target, host) &&
                (await fileLinkTargetExists(target, existsCache, pathExists))
            } catch {
              exact = null
            }
            return { candidate, pathText, line, column, target, exact }
          })
        )
        const bareMisses = new Set<string>()
        for (const outcome of outcomes) {
          // an unanswered check is left out, so the chip is asked about again
          if (outcome.exact === null) {
            continue
          }
          if (outcome.exact) {
            found[outcome.candidate] = outcome.line === null ? {} : { line: outcome.line }
            if (outcome.target && isBareFilename(outcome.pathText)) {
              canonicalByFilename.set(outcome.pathText, outcome.target.absolutePath)
            }
          } else if (isBareFilename(outcome.pathText)) {
            bareMisses.add(outcome.pathText)
          } else {
            found[outcome.candidate] = null
          }
        }
        if (bareMisses.size > 0) {
          const unique = await resolveUniqueBareWorkspaceFiles(context, [...bareMisses])
          const workspaceHost: FileLinkHost = { ...host, cwd: context.worktreePath }
          await Promise.all(
            outcomes
              .filter((outcome) => outcome.exact === false && isBareFilename(outcome.pathText))
              .map(async (outcome) => {
                // past the batch cap or unanswered: left out, so the chip is asked about again
                if (!unique.has(outcome.pathText)) {
                  return
                }
                const relativePath = unique.get(outcome.pathText) ?? null
                if (relativePath === null) {
                  found[outcome.candidate] = null
                  return
                }
                const canonical = resolveFileLinkTarget(
                  {
                    pathText: relativePath,
                    line: outcome.line,
                    column: outcome.column,
                    startIndex: 0,
                    endIndex: relativePath.length,
                    displayText: outcome.candidate
                  },
                  workspaceHost
                )
                let exists: boolean
                try {
                  exists =
                    canonical !== null &&
                    mayCheckFileLinkTargetUnprompted(canonical, workspaceHost) &&
                    (await fileLinkTargetExists(canonical, existsCache, pathExists))
                } catch {
                  return
                }
                if (exists && canonical) {
                  canonicalByFilename.set(outcome.pathText, canonical.absolutePath)
                  found[outcome.candidate] = outcome.line === null ? {} : { line: outcome.line }
                } else {
                  found[outcome.candidate] = null
                }
              })
          )
        }
        return found
      },
      resolveImages: async (srcs) => Object.fromEntries(srcs.map((src) => [src, null])),
      openFile: (path, line, column) => {
        const canonical = canonicalByFilename.get(path)
        // a bare name opens only the file its resolution verified, never a working-directory guess
        if (!canonical && isBareFilename(path)) {
          showFileLinkUnresolvedToast(path)
          return
        }
        const effectivePath = canonical ?? path
        openFile(
          line === undefined
            ? effectivePath
            : column === undefined
              ? `${effectivePath}:${line}`
              : `${effectivePath}:${line}:${column}`
        )
      },
      ...createNativeChatChipAssets(context)
    }
    const onOpenLink = (href: string): void => {
      const route = routeNativeChatHref(href)
      if (route.kind === 'file') {
        openFile(href)
        return
      }
      if (route.kind === 'web' && /^https?:/i.test(route.url)) {
        const routing = resolveNativeChatHttpLinkRouting(
          useAppStore.getState(),
          context.worktreeId,
          route.url
        )
        openNativeChatWebLink(
          route.url,
          { worktreeId: context.worktreeId, sourceOwner: routing.sourceOwner },
          undefined
        )
      }
    }
    return { assets, onOpenLink }
  }, [context])
}
