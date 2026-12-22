import {
  resolveTerminalShortcutAction,
  type MacOptionAsAlt,
  type TerminalShortcutAction
} from '@/components/terminal-pane/terminal-shortcut-policy'
import { getLayoutCharacterForCode } from '@/lib/keyboard-layout/layout-base-character'
import type { OptionKeyLocationState } from '@/lib/keyboard-layout/option-key-location-state'
import type { DashboardCardTerminalInput } from '../../../../shared/dashboard-snapshot'
import {
  normalizeTerminalShortcutPolicy,
  type KeybindingOverrides,
  type TerminalShortcutPolicy
} from '../../../../shared/keybindings'

export type PreviewShortcutContext = {
  clientPlatform: NodeJS.Platform
  macOptionAsAlt: MacOptionAsAlt
  /** Location of the physically held Option key (character keys report their own). */
  optionKeyLocations: OptionKeyLocationState
  keybindings: KeybindingOverrides | undefined
  /** Host-input facts relayed with the card; null falls back to client-OS routing. */
  terminalInput: DashboardCardTerminalInput | null
  /** Live kitty-protocol flags mirrored from this pty's output. */
  getKittyKeyboardFlags: () => number
  /** The user's policy for chords shared with shells and TUIs. */
  terminalShortcutPolicy: TerminalShortcutPolicy | null | undefined
}

/**
 * Runs the preview terminal's keys through the same policy a pane uses, so the
 * dashboard encodes word-kills, Option chords, and modified Enter identically.
 * Active pane commands come back for the caller to handle; deferred TUI
 * chords continue through xterm.
 */
export function resolvePreviewShortcutAction(
  event: KeyboardEvent,
  context: PreviewShortcutContext
): TerminalShortcutAction | null {
  const isMac = context.clientPlatform === 'darwin'
  return resolveTerminalShortcutAction(
    event,
    isMac,
    context.macOptionAsAlt,
    context.optionKeyLocations,
    context.keybindings,
    context.getKittyKeyboardFlags,
    getLayoutCharacterForCode,
    // Why: without it a terminal-first user's remapped tab.close chord — Ctrl+W
    // is a shell word-kill — reaches the shell in the pane but is swallowed here.
    normalizeTerminalShortcutPolicy(context.terminalShortcutPolicy)
  )
}
