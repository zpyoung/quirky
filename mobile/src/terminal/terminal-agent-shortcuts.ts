import { hookRowAgentPhase } from '../../../src/shared/agent-transitions'
import { parseAskFromStatus } from '../../../src/shared/native-chat-ask'
import { resolveNativeChatTranscriptAgent } from '../../../src/shared/native-chat-agent-support'
import { parseApprovalFromStatus } from '../session/mobile-native-chat-permission'
import { resolveMobileTerminalTabOwnedAgentId } from '../session/mobile-terminal-tab-agent'
import type { MobileSessionTab } from '../session/mobile-session-route-types'

export type TerminalAgentShortcut = { label: string; writes: readonly string[] }
const ESC = '\x1b'
const LEFT = '\x1b[D'
const RIGHT = '\x1b[C'
const SHIFT_TAB = '\x1b[Z'
const SHIFT_LEFT = '\x1b[1;2D'
export const AGENT_SHORTCUT_WRITE_GAP_MS = 120

const WORKING: Record<string, readonly TerminalAgentShortcut[]> = {
  claude: [
    { label: 'Stop', writes: [ESC] },
    { label: 'Send now', writes: ['\x18\x13'] },
    { label: 'Background', writes: ['\x02'] },
    { label: 'Mode', writes: [SHIFT_TAB] }
  ],
  codex: [
    { label: 'Stop', writes: [ESC] },
    { label: 'Queue', writes: ['\t'] },
    { label: 'Edit', writes: [SHIFT_LEFT] }
  ],
  opencode: [{ label: 'Stop', writes: [ESC, ESC] }]
}
const APPROVAL: Record<string, readonly TerminalAgentShortcut[]> = {
  claude: [
    { label: 'Yes', writes: ['1'] },
    { label: 'Always', writes: ['2'] },
    { label: 'No', writes: [ESC] }
  ],
  codex: [
    { label: 'Yes', writes: ['y'] },
    { label: 'No', writes: ['n'] }
  ],
  opencode: [
    { label: '←', writes: [LEFT] },
    { label: '→', writes: [RIGHT] },
    { label: 'Confirm', writes: ['\r'] },
    { label: 'Reject', writes: [ESC] }
  ]
}
const CLAUDE_IDLE = [
  { label: 'Mode', writes: [SHIFT_TAB] },
  { label: 'History', writes: ['\x1b[A'] },
  { label: 'Rewind', writes: [ESC, ESC] }
]
const NO_KEYS: readonly TerminalAgentShortcut[] = []

export function terminalAgentShortcuts(
  tab: MobileSessionTab | null
): readonly TerminalAgentShortcut[] {
  if (tab?.type !== 'terminal' || !tab.agentStatus) {
    return NO_KEYS
  }
  const row = tab.agentStatus
  const agent = resolveNativeChatTranscriptAgent(resolveMobileTerminalTabOwnedAgentId(tab))
  if (agent !== 'claude' && agent !== 'codex' && agent !== 'opencode') {
    return NO_KEYS
  }
  const phase = hookRowAgentPhase(row)
  const question = parseAskFromStatus(row.interactivePrompt, row.toolName)
  if (question && agent === 'claude' && phase === 'needs-you') {
    const count = Math.min(9, Math.max(0, ...question.questions.map((item) => item.options.length)))
    const options = Array.from({ length: count }, (_, index) => ({
      label: String(index + 1),
      writes: [String(index + 1)]
    }))
    if (count > 0) {
      return [
        ...options,
        { label: '←', writes: [LEFT] },
        { label: '→', writes: [RIGHT] },
        { label: 'Cancel', writes: [ESC] }
      ]
    }
  }
  if (phase === 'working') {
    return WORKING[agent]
  }
  if (phase === 'needs-you') {
    return parseApprovalFromStatus(row.interactivePrompt, agent) ? APPROVAL[agent] : NO_KEYS
  }
  return agent === 'claude' ? CLAUDE_IDLE : NO_KEYS
}
