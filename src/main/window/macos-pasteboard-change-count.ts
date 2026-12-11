import { app } from 'electron'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const requireNative = createRequire(import.meta.url)

export function readMacPasteboardChangeCount(): bigint | undefined {
  if (process.platform !== 'darwin') {
    return undefined
  }
  // Reuse the bundled AppKit addon; this export reads metadata, not clipboard representations.
  const addon: unknown = requireNative(
    join(
      app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'out/native'),
      'quirky_history_swipe.node'
    )
  )
  if (
    typeof addon !== 'object' ||
    addon === null ||
    !('pasteboardChangeCount' in addon) ||
    typeof addon.pasteboardChangeCount !== 'function'
  ) {
    throw new Error('Clipboard generation check is unavailable')
  }
  const count: unknown = addon.pasteboardChangeCount()
  if (typeof count !== 'bigint') {
    throw new Error('Clipboard generation check is unavailable')
  }
  return count
}
