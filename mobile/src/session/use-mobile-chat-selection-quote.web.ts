import { useSyncExternalStore } from 'react'

function subscribe(listener: () => void): () => void {
  document.addEventListener('selectionchange', listener)
  return () => document.removeEventListener('selectionchange', listener)
}

function quoteSnapshot(): string | null {
  const selection = document.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) {
    return null
  }
  const range = selection.getRangeAt(0)
  const container = range.commonAncestorContainer
  const element = container instanceof Element ? container : container.parentElement
  if (!element?.closest('[data-chat-quotable]')) {
    return null
  }
  return selection.toString().trim() || null
}

const idleSubscription = () => () => {}
const noQuote = () => null

export function useMobileChatSelectionQuote(enabled: boolean): string | null {
  return useSyncExternalStore(
    enabled ? subscribe : idleSubscription,
    enabled ? quoteSnapshot : noQuote,
    noQuote
  )
}
