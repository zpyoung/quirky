import type { EditorView } from '@tiptap/pm/view'
import { useAppStore } from '@/store'
import { openSystemHttpLinkWithFeedback } from '@/lib/http-link-routing'
import { openMarkdownExternalUrl } from '@/components/editor/markdown-external-url-open'
import {
  createMarkdownLinkDomEventHandlers,
  getClickedLinkHref
} from '@/components/editor/rich-markdown-link-dom-events'
import { resolveNativeChatHttpLinkSourceOwner } from '@/components/native-chat/native-chat-http-link-source-owner'

function getComposerClickedHttpHref(view: EditorView, event: MouseEvent): string {
  const href = getClickedLinkHref(view, event)
  return /^https?:\/\//i.test(href) ? href : ''
}

function openComposerHttpLink(
  href: string,
  options: { destination?: 'system'; modifierHeld?: boolean } = {}
): void {
  const state = useAppStore.getState()
  const worktreeId = state.activeWorktreeId
  if (!worktreeId) {
    void openSystemHttpLinkWithFeedback(href)
    return
  }
  openMarkdownExternalUrl(href, {
    state,
    worktreeId,
    sourceOwner: resolveNativeChatHttpLinkSourceOwner(state, worktreeId),
    ...options
  })
}

export function createGitHubComposerLinkEventHandlers(onCloseLinkBubble: () => void) {
  const isMac = navigator.userAgent.includes('Mac')
  return createMarkdownLinkDomEventHandlers({
    isMac,
    isMiddleClickable: (view, event) => Boolean(getComposerClickedHttpHref(view, event)),
    handleClick: (view, _pos, event) => {
      const href = getComposerClickedHttpHref(view, event)
      if (!href) {
        return false
      }
      onCloseLinkBubble()
      const modKey = isMac ? event.metaKey : event.ctrlKey
      openComposerHttpLink(href, { modifierHeld: event.shiftKey && modKey })
      return true
    },
    handleAuxClick: (view, event) => {
      if (event.defaultPrevented || event.button !== 1) {
        return false
      }
      const href = getComposerClickedHttpHref(view, event)
      if (!href) {
        return false
      }
      event.preventDefault()
      onCloseLinkBubble()
      openComposerHttpLink(href, { destination: 'system' })
      return true
    }
  })
}
