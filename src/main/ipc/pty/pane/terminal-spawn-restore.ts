import type { PtySpawnResult } from '../../../providers/pty-provider-contract'
import type { QuirkyRuntimeService } from '../../../runtime/quirky-runtime'
import { pendingByPaneKey, rendererSerializerReadiness } from './serializer-state'
import { buildFreshShellViewportSequence } from '../../../../shared/terminal-fresh-shell-viewport'

export function seedHeadlessTerminalFromSpawnResult(
  runtime: QuirkyRuntimeService | undefined,
  result: PtySpawnResult,
  paneKey: string | null
): void {
  if (!runtime || (result.isReattach === true && rendererSerializerReadiness.has(result.id))) {
    return
  }
  // A mounted renderer owns richer history than the provider snapshot.
  const rendererOwnsHistory = Boolean(paneKey && pendingByPaneKey.has(paneKey))
  if (typeof result.snapshot === 'string' && result.snapshot.length > 0) {
    if (rendererOwnsHistory) {
      return
    }
    const size =
      typeof result.snapshotCols === 'number' && typeof result.snapshotRows === 'number'
        ? { cols: result.snapshotCols, rows: result.snapshotRows }
        : undefined
    runtime.seedHeadlessTerminal(result.id, result.snapshot, size, {
      ...(typeof result.snapshotKittyKeyboardFlags === 'number'
        ? { kittyKeyboardFlags: result.snapshotKittyKeyboardFlags }
        : {}),
      ...(result.snapshotTerminalOwner ? { terminalOwner: result.snapshotTerminalOwner } : {})
    })
  } else if (
    // seed even when the renderer owns history: its xterm holds only this same payload, and a pane
    // revealed after output arrived while hidden repaints from the host copy
    result.coldRestore &&
    typeof result.coldRestore.scrollback === 'string' &&
    result.coldRestore.scrollback.length > 0
  ) {
    const size =
      typeof result.coldRestore.cols === 'number' && typeof result.coldRestore.rows === 'number'
        ? { cols: result.coldRestore.cols, rows: result.coldRestore.rows }
        : undefined
    // A fresh shell follows the restored history: park the cursor below it, as the window does,
    // or a view painted from this copy (a paired host's desktop, a phone) joins the new prompt.
    const position =
      result.coldRestore.shellPositionAnsi ?? buildFreshShellViewportSequence(size?.rows ?? 24)
    const seed = result.coldRestore.scrollback + position
    runtime.seedHeadlessTerminal(result.id, seed, size, {
      cwd: result.coldRestore.cwd,
      oscLinks: result.coldRestore.oscLinks,
      preferProviderIfExisting: true
    })
  } else if (
    !rendererOwnsHistory &&
    typeof result.replay === 'string' &&
    result.replay.length > 0
  ) {
    runtime.seedHeadlessTerminal(result.id, result.replay)
  }
}
