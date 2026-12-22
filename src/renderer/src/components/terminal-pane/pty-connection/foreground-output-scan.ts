import { isDocumentVisibilityProvenStale } from '../stale-document-visibility'
import {
  INACTIVE_FOREGROUND_IMMEDIATE_BUDGET_CHARS,
  consumeForegroundImmediateBudget,
  createForegroundImmediateBudget
} from './foreground-output-budgets'

export const TERMINAL_RENDERER_RISK_SCAN_TAIL_CHARS = 256
export const CURSOR_SHOW_SEQUENCE = '\x1b[?25h'
export const TERMINAL_FOCUS_IN_SEQUENCE = '\x1b[I'
export const FOCUS_REPORTING_DISABLE_SEQUENCE = '\x1b[?1004l'
export const REATTACH_IDLE_AGENT_CURSOR_RESET_DELAY_MS = 250

const inactiveForegroundImmediateBudget = createForegroundImmediateBudget()

export function shouldWritePtyOutputForeground(isPaneVisible: boolean): boolean {
  if (!isPaneVisible) {
    return false
  }
  if (typeof document === 'undefined') {
    return true
  }
  // Why: Electron can keep visible panes mounted while the whole app is
  // backgrounded. Treat hidden documents like background tabs so Chromium
  // timer throttling cannot pin terminal writes on the renderer foreground path.
  if (document.visibilityState === 'visible') {
    return true
  }
  // Why: macOS occlusion tracking can wedge visibilityState at 'hidden' after
  // display sleep; proven-stale means real user input contradicted it, so the
  // hidden-delivery gate must not keep dropping a watched pane's bytes.
  return isDocumentVisibilityProvenStale()
}

export function consumeInactiveForegroundImmediateBudget(dataLength: number): boolean {
  return consumeForegroundImmediateBudget(
    inactiveForegroundImmediateBudget,
    dataLength,
    INACTIVE_FOREGROUND_IMMEDIATE_BUDGET_CHARS
  )
}
