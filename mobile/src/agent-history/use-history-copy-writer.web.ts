import type { ClipboardWriter } from '../platform/clipboard'

/** Web sibling: never the writer. The standalone agent-history page declares no
 *  `native.clipboard.write`, so reaching the seam here would ask the shell for a
 *  grant the route was not opened with. A session opened with the grant supplies
 *  its writer through `HistoryCopyContext` instead; with neither, Copy context
 *  falls back to selectable text the user copies explicitly. */
export function useHistoryCopyWriter(): ClipboardWriter['writeText'] | null {
  return null
}
