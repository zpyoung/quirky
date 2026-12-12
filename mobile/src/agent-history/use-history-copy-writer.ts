import { useClipboardWriter, type ClipboardWriter } from '../platform/clipboard'

/** Native sibling: the supported clipboard writer, no shell grant involved. The web
 *  sibling answers null instead so the standalone agent-history route, which declares
 *  no `native.clipboard.write`, never reaches the web clipboard seam. */
export function useHistoryCopyWriter(): ClipboardWriter['writeText'] | null {
  return useClipboardWriter().writeText
}
